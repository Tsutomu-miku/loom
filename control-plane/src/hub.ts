import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { McpBridgeOptions } from "./kernel/types.js";
import type { McpBridgeConfig } from "./kernel/types.js";
import type { PluginRunAccess } from "./kernel/types.js";
import type { McpRelay } from "./nodes/buses.js";
import { remoteBuses } from "./nodes/remote-buses.js";
import { isDeepStrictEqual } from "node:util";
import type { Config } from "./config.js";
import {
  isObject,
  loadManifest,
  validateInvocation,
  validateResult,
  validateValue,
  validationErrors,
} from "./contracts.js";
import type {
  Action,
  Invocation,
  JsonObject,
  Manifest,
  Result,
} from "./contracts.js";
import { packageRevision, Registry } from "./registry.js";
import type { CatalogFilters } from "./registry.js";
import { logs, runCommand } from "./runner.js";
import type { LogSink } from "./runner.js";
import { Redactor, secretValues } from "./secrets.js";
import { Kernel } from "./kernel/kernel.js";
import { PackInstallError } from "./kernel/pack-installer.js";
import { runHost } from "./kernel/host-runner.js";
import type { Tool } from "./registry.js";
import { active, Store } from "./store.js";
import type { Identity, Run, Status } from "./store.js";
import { HubError } from "./errors.js";
import { localNode, NodeRegistry } from "./nodes/registry.js";
import type { NodeLink } from "./nodes/registry.js";
import type { EdgeAction, NodeContract, Snapshot } from "./nodes/protocol.js";
export { HubError } from "./errors.js";

type Target = {
  tool: Tool;
  action: Action;
  manifest: Manifest;
  node_id: string;
  node_name: string;
  link?: NodeLink;
  remote?: NodeContract;
};
const admin: Identity = { actor: "human:admin", role: "human_admin" };

export class Hub {
  readonly store: Store;
  readonly kernel: Kernel;
  readonly nodes: NodeRegistry;
  private changing = false;
  private routeCalls = 0;
  private readonly registry: Registry;
  private readonly shutdown = new AbortController();
  private readonly locks = new Map<string, Set<Promise<void>>>();
  private readonly running = new Set<Promise<void>>();
  private readonly secrets: string[];
  private readonly redact: Redactor;

  constructor(
    private readonly config: Config,
    private readonly loopbackUrl: () => string | undefined,
    services?: ReadonlyMap<string, unknown>,
  ) {
    this.secrets = [
      ...config.identities.map((entry) => entry.token),
      ...(config.githubToken ? [config.githubToken] : []),
      ...(config.nodeSecret ? [config.nodeSecret] : []),
    ];
    this.redact = new Redactor(this.secrets);
    this.registry = new Registry(this.redact);
    this.store = new Store(config.data, config.identities);
    this.kernel = new Kernel(
      config,
      this.store,
      (tools) => this.registry.replace(tools),
      this.redact,
      (id, options) => this.createMcpBridge(id, options),
      () => this.buses,
      (id) => this.pluginRunAccess(id),
      services,
    );
    this.nodes = new NodeRegistry(
      this.store.nodes,
      this.redact,
      (type, payload) => {
        void this.kernel.emitSystemEvent(type, payload);
      },
      () => this.registry.catalog(admin, { enabled: true }),
    );
    this.buses = remoteBuses(this.nodes, this.redact, (bridge) =>
      this.authorizeNodeMcp(bridge),
    );
  }

  private readonly buses: ReturnType<typeof remoteBuses>;

  private pluginRunAccess(id: string): PluginRunAccess {
    const identity: Identity = { role: "agent", actor: "agent:plugin:" + id };
    return {
      actions: {
        catalog: (filters = {}) => this.catalog(identity, filters),
        catalogCompact: (filters = {}) =>
          this.compactCatalog(identity, filters),
        describe: (fqn, nodeId) => this.describe(identity, fqn, nodeId),
        validate: (fqn, input, nodeId) => {
          const target = this.find(identity, fqn, nodeId);
          this.runnable(target.tool.status, target.action);
          const schema = target.action.input_schema;
          const redact = new Redactor([
            ...this.secrets,
            ...(target.tool.secrets ?? []),
            ...secretValues(schema, input),
          ]);
          this.validateInput(schema, structuredClone(input), redact);
        },
        invoke: ({
          fqn,
          node_id,
          input,
          dry_run = false,
          allowWrite,
          trigger,
          reason,
        }) =>
          this.invoke(
            { ...identity, allow_write: allowWrite === true },
            { fqn, node_id, input, dry_run, reason },
            trigger === "schedule" ? "schedule" : undefined,
          ),
      },
      runs: {
        get: (runId) => this.get(identity, runId),
        reject: (runId) => this.decide(identity, runId, false),
      },
      ...(id === "notification-center" && {
        getWeixinStatus: (runId: string) => this.store.get(runId)?.status,
        listPendingWeixin: () =>
          this.store
            .list({ status: "pending_approval", limit: 50, offset: 0 })
            .map(({ run_id, action, created_at }) => ({
              run_id,
              action,
              created_at,
            })),
        decideWeixin: (
          runId: string,
          approve: boolean,
          channelId: string,
          principal: string,
        ) => {
          const auditId = createHash("sha256")
            .update(JSON.stringify([channelId, principal]))
            .digest("hex")
            .slice(0, 20);
          return this.decide(
            { actor: "human:weixin:" + auditId, role: "human_admin" },
            runId,
            approve,
          );
        },
      }),
    };
  }

  private authorizeNodeMcp(bridge: McpBridgeConfig): McpRelay | undefined {
    const url = this.loopbackUrl();
    const token = bridge.env.LOOM_TOKEN;
    if (
      !url ||
      bridge.env.LOOM_API_URL !== url ||
      !token?.startsWith("loom_mcp_") ||
      this.store.authenticate(token, true)?.role !== "agent"
    )
      return;
    return async ({ method, path, body }, signal) => {
      const result = await fetch(url + path, {
        method,
        headers: {
          authorization: "Bearer " + token,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        redirect: "error",
      });
      return { status: result.status, data: await result.json() };
    };
  }

  private createMcpBridge(pluginId: string, options: McpBridgeOptions = {}) {
    const url = this.loopbackUrl();
    if (!url || this.shutdown.signal.aborted)
      throw new Error("Local MCP listener is unavailable");
    const requested = options.autoApproveActions ?? [];
    if (
      !Array.isArray(requested) ||
      requested.length > 100 ||
      !requested.every(
        (fqn) =>
          typeof fqn === "string" &&
          /^[a-z][a-z0-9-]{1,48}\.[a-z][a-z0-9_-]{1,48}$/.test(fqn),
      )
    )
      throw new Error("Invalid automatic approval action list");
    if (requested.length && pluginId !== "loom-bot")
      throw new Error("Automatic approval is scoped to Loom Bot bridges");
    const token = "loom_mcp_" + randomBytes(32).toString("hex");
    this.redact.add(token);
    this.store.registerEphemeralToken(token, {
      actor: "agent:plugin:" + pluginId,
      allow_write: options.allowWrite ?? true,
      tags: options.tags,
      tools: options.tools,
      auto_approve_actions: [...new Set(requested)],
    });
    return {
      command: process.execPath,
      args: [fileURLToPath(new URL("../dist/cli.js", import.meta.url)), "mcp"],
      env: { LOOM_API_URL: url, LOOM_TOKEN: token },
      dispose: () => {
        this.store.revokeEphemeralToken(token);
        this.redact.remove(token);
      },
    };
  }

  initialize() {
    return this.kernel.start();
  }

  stop() {
    this.shutdown.abort();
    this.nodes.close();
  }

  async close() {
    this.stop();
    await Promise.allSettled(this.running);
    await this.kernel.close();
    this.store.close();
  }

  catalog(identity: Identity, filters: CatalogFilters & { node_id?: string }) {
    const remote =
      filters.node_id === "local" ? [] : this.nodes.catalog(identity, filters);
    if (filters.node_id && filters.node_id !== "local") return remote;
    return [
      ...this.registry.catalog(identity, filters).map((row) => ({
        ...row,
        node_id: "local",
        node_name: localNode.name,
      })),
      ...remote,
    ];
  }

  compactCatalog(
    identity: Identity,
    filters: CatalogFilters & { node_id?: string },
  ) {
    return this.catalog(identity, filters).flatMap((tool) =>
      tool.actions.map((summary) => {
        const { action } = this.find(identity, summary.fqn, tool.node_id);
        const schema = action.input_schema;
        const required = Array.isArray(schema?.required)
          ? schema.required.filter(
              (key): key is string => typeof key === "string",
            )
          : [];
        const complex =
          schema &&
          [
            "oneOf",
            "anyOf",
            "allOf",
            "$ref",
            "if",
            "dependentRequired",
            "dependentSchemas",
          ].some((key) => Object.hasOwn(schema, key));
        return {
          fqn: summary.fqn,
          node_id: tool.node_id,
          risk: summary.risk,
          description: this.redact
            .text(summary.description)
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 140),
          required: required.slice(0, 16),
          ...(complex || required.length > 16 ? { complex: true } : {}),
        };
      }),
    );
  }

  actionRisk(identity: Identity, fqn: string, nodeId?: string) {
    return this.find(identity, fqn, nodeId).action.risk;
  }

  describe(identity: Identity, fqn: string, nodeId?: string) {
    const target = this.find(identity, fqn, nodeId);
    return this.describeTarget(target, fqn);
  }

  private describeTarget(
    { action, manifest, tool, node_id, node_name, remote }: Target,
    fqn: string,
  ) {
    const { execution, ...contract } = action;
    const schemas = [contract.input_schema, contract.output_schema].map(
      publicSchema,
    );
    return {
      ...contract,
      input_schema: schemas[0],
      output_schema: schemas[1],
      examples: contract.examples?.map((example) => {
        const secrets = secretValues(
          contract.input_schema,
          isObject(example) ? example.input : undefined,
        );
        return new Redactor([...this.secrets, ...secrets]).value(example);
      }),
      fqn,
      tool_id: manifest.id,
      kind: manifest.kind,
      version: manifest.version,
      status: tool.status,
      execution_type: execution.type,
      node_id,
      node_name,
      skills: (remote?.skills ?? tool.skills)?.map(({ path, text }) => ({
        path,
        text: new Redactor([...this.secrets, ...(tool.secrets ?? [])]).text(
          text,
        ),
      })),
    };
  }

  nodeSnapshot(): Snapshot {
    const catalog = this.registry.catalog(admin, { enabled: true });
    const contracts: NodeContract[] = [];
    for (const tool of catalog) {
      tool.actions = tool.actions.filter(({ fqn }) => {
        const target = this.find(admin, fqn, "local");
        const { type } = target.action.execution;
        if (type === "http" || !target.tool.revision) return false;
        const { input_schema, output_schema, ...description } =
          this.describeTarget(target, fqn);
        contracts.push({
          ...description,
          input_schema: isObject(input_schema) ? input_schema : undefined,
          output_schema: isObject(output_schema) ? output_schema : undefined,
          execution_type: type,
          package_revision: target.tool.revision,
        });
        return true;
      });
    }
    const ui_manifest = this.kernel.uiManifest();
    ui_manifest.plugins = ui_manifest.plugins.filter(
      (plugin) => !plugin.builtin,
    );
    return {
      catalog,
      contracts,
      ui_manifest,
      engines: this.kernel.localBuses().engines.list(),
    };
  }

  validate(source: string) {
    const { manifest, errors } = loadManifest(source);
    return {
      valid: !!manifest,
      errors: errors.map((error) => this.redact.text(error)),
      ...(manifest && { id: manifest.id }),
    };
  }

  async reload() {
    return this.changePlugins(async () => {
      await this.kernel.reload();
      return { reloaded: true };
    });
  }

  async changePlugins<T>(change: () => Promise<T>) {
    if (this.changing || this.running.size || this.routeCalls)
      throw new HubError(409, "Wait for active work before changing plugins");
    this.changing = true;
    try {
      return await change();
    } catch (error) {
      if (error instanceof HubError) throw error;
      if (error instanceof PackInstallError)
        throw new HubError(422, error.message, [error.code]);
      throw new HubError(422, "Plugin profile could not be applied");
    } finally {
      this.changing = false;
    }
  }

  async pluginRoute<T>(handle: () => Promise<T>) {
    if (this.changing) throw new HubError(409, "Plugins are reloading");
    this.routeCalls += 1;
    try {
      return await handle();
    } finally {
      this.routeCalls -= 1;
    }
  }

  invoke(
    identity: Identity,
    request: {
      fqn: string;
      node_id?: string;
      input: JsonObject;
      dry_run: boolean;
      confirmed?: boolean;
      reason?: string;
    },
    trigger?: "schedule",
    readOnly = false,
  ) {
    if (this.shutdown.signal.aborted)
      throw new HubError(503, "Control plane is stopping");
    if (this.changing) throw new HubError(409, "Plugins are reloading");
    const target = this.find(identity, request.fqn, request.node_id);
    const { action, manifest, tool } = target;
    if (readOnly && action.risk !== "read")
      throw new HubError(422, "read_only_batch_required");
    this.runnable(tool.status, action);
    if (
      action.risk === "write" &&
      identity.role === "agent" &&
      !identity.allow_write &&
      !request.dry_run
    ) {
      throw new HubError(403, "Agent token lacks write scope");
    }
    if (request.dry_run && !action.supports_dry_run)
      throw new HubError(422, "Action does not support dry_run");
    const input = structuredClone(request.input);
    const config = target.link
      ? {}
      : this.settings(tool, action, manifest.id, manifest.config_schema);
    const secrets = [
      ...this.secrets,
      ...(tool.secrets ?? []),
      ...secretValues(manifest.config_schema, config),
      ...secretValues(action.input_schema, input),
    ];
    const redact = new Redactor(secrets);
    this.validateInput(action.input_schema, input, redact);
    secrets.push(...secretValues(action.input_schema, input));
    const publicRedactor = new Redactor(secrets);
    const invocation: Invocation = {
      run_id: `run_${randomUUID()}`,
      tool_id: manifest.id,
      action_id: action.id,
      actor: identity.actor,
      trigger: trigger ?? (identity.role === "agent" ? "agent" : "human"),
      input,
      dry_run: request.dry_run,
      reason: request.reason,
    };
    if (!validateInvocation(invocation)) {
      throw new HubError(
        422,
        "Invalid invocation",
        validationErrors(validateInvocation.errors).map((error) =>
          publicRedactor.text(error),
        ),
      );
    }
    const revision = this.targetRevision(target);
    const lock = this.lockKey(action, input, target.node_id);
    const needsConfirmation = action.risk === "confirm" && !request.dry_run;
    const autoApproved =
      needsConfirmation &&
      !action.confirm_always &&
      identity.role === "agent" &&
      identity.allow_write === true &&
      identity.auto_approve_actions?.includes(request.fqn) === true;
    const approver = autoApproved
      ? "policy:auto_approve"
      : needsConfirmation &&
          !action.confirm_always &&
          identity.role === "human_admin" &&
          request.confirmed === true
        ? identity.actor
        : null;
    const status =
      needsConfirmation && !approver ? "pending_approval" : "queued";
    if (status === "queued") this.ensureAvailable(action, lock);
    const run: Run = {
      package_revision: revision,
      node_id: target.node_id,
      node_name: target.node_name,
      run_id: invocation.run_id,
      action: request.fqn,
      tool_id: manifest.id,
      status,
      risk: action.risk,
      actor: identity.actor,
      trigger: invocation.trigger,
      dry_run: request.dry_run,
      created_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
      approved_by: approver,
      decided_by: approver,
      input: publicRedactor.value(input) as JsonObject,
      reason:
        request.reason === undefined
          ? undefined
          : publicRedactor.text(request.reason),
    };
    this.store.create(
      { invocation, revision, config, mock: this.config.mock },
      run,
    );
    this.publishRunEvent("core.run.updated", run);
    if (autoApproved) this.publishRunEvent("core.approval.decided", run);
    if (status === "queued")
      this.enqueue(target, revision, invocation, config, secrets, lock);
    else this.publishRunEvent("core.approval.requested", run);
    return run;
  }

  decide(identity: Identity, runId: string, approve: boolean) {
    const run = this.get(identity, runId);
    if (run.status !== "pending_approval")
      throw new HubError(409, "Run is not awaiting approval");
    if (!approve) {
      const rejected = this.store.decide(run, identity.actor, false);
      this.publishRunEvent("core.approval.decided", rejected);
      this.publishRunEvent("core.run.updated", rejected);
      return rejected;
    }
    if (this.shutdown.signal.aborted)
      throw new HubError(503, "Control plane is stopping");
    if (this.changing) throw new HubError(409, "Plugins are reloading");
    const target = this.find(identity, run.action, run.node_id ?? "local");
    const { tool, action, manifest } = target;
    this.runnable(tool.status, action);
    const { invocation, revision, config, mock } = this.store.job(runId);
    if (
      this.targetRevision(target) !== revision ||
      mock !== this.config.mock ||
      !isDeepStrictEqual(
        config,
        target.link
          ? {}
          : this.settings(tool, action, manifest.id, manifest.config_schema),
      )
    ) {
      throw new HubError(
        409,
        "Tool package or configuration changed. Reject this run and submit a new request",
      );
    }
    const lock = this.lockKey(action, invocation.input, target.node_id);
    this.ensureAvailable(action, lock);
    const updated = this.store.decide(run, identity.actor, true);
    this.publishRunEvent("core.approval.decided", updated);
    this.publishRunEvent("core.run.updated", updated);
    const secrets = [
      ...this.secrets,
      ...(tool.secrets ?? []),
      ...secretValues(manifest.config_schema, config),
      ...secretValues(action.input_schema, invocation.input),
    ];
    this.enqueue(target, revision, invocation, config, secrets, lock);
    return updated;
  }

  get(identity: Identity, runId: string) {
    const run = this.store.get(runId);
    if (!run || (identity.role === "agent" && run.actor !== identity.actor))
      throw new HubError(404, "Run not found");
    return run;
  }

  list(
    identity: Identity,
    filters: {
      tool?: string;
      action?: string;
      status?: Status;
      node_id?: string;
      limit: number;
      offset: number;
    },
  ) {
    return this.store.list(
      filters,
      identity.role === "agent" ? identity.actor : undefined,
    );
  }

  readLogs(run: Run) {
    return logs(this.config.data, run.run_id);
  }

  isActive(runId: string) {
    const run = this.store.get(runId);
    return (
      run !== undefined && active(run.status) && !this.shutdown.signal.aborted
    );
  }

  private find(identity: Identity, fqn: string, nodeId?: string): Target {
    const local =
      !nodeId || nodeId === "local"
        ? this.registry.find(identity, fqn)
        : undefined;
    const remotes =
      nodeId === "local" ? [] : this.nodes.find(identity, fqn, nodeId);
    const candidates = [
      ...(local?.tool.status === "loaded" ? ["local"] : []),
      ...remotes.map(({ entry }) => entry.node_id),
    ];
    if (candidates.length > 1)
      throw new HubError(409, "node_selection_required", undefined, candidates);
    if (remotes[0]) {
      const { entry, contract, link } = remotes[0];
      const action = {
        ...contract,
        execution: { type: contract.execution_type },
      };
      return {
        action,
        link,
        remote: contract,
        node_id: entry.node_id,
        node_name: entry.node_name,
        tool: {
          directory: "",
          status: "loaded",
          errors: [],
          revision: contract.package_revision,
        },
        manifest: {
          id: entry.id,
          name: entry.name,
          version: entry.version ?? "0.0.0",
          kind: entry.kind ?? "service",
          description: entry.description ?? "",
          tags: entry.tags,
          actions: [action],
        },
      };
    }
    if (!local) throw new HubError(404, "Action not found");
    return { ...local, node_id: "local", node_name: localNode.name };
  }

  private targetRevision(target: Target) {
    if (target.remote) return target.remote.package_revision;
    return this.currentRevision(target.tool.directory, target.tool.revision);
  }

  private settings(
    tool: Tool,
    action: Action,
    id: string,
    schema: JsonObject | undefined,
  ): JsonObject {
    const config = structuredClone(
      tool.config ?? this.config.toolConfig[id] ?? {},
    );
    if (
      (action.execution.type !== "host" &&
        Object.keys(config).some((key) => !/^[a-z_][a-z0-9_]*$/.test(key))) ||
      validateValue(schema, config).length
    ) {
      throw new HubError(409, "Tool configuration is invalid");
    }
    return config;
  }

  private currentRevision(directory: string, expected?: string): string {
    try {
      const current = packageRevision(directory);
      if (current === expected) return current;
    } catch {
      // Report a uniform conflict for a missing or invalid package.
    }
    throw new HubError(
      409,
      "Tool package changed. Reload the catalog before invoking",
    );
  }

  private runnable(status: string, action: Action) {
    if (status !== "loaded") throw new HubError(409, "Tool is disabled");
    if (action.execution.type === "http")
      throw new HubError(
        501,
        "Only command and registered Host actions can run",
      );
  }

  private lockKey(action: Action, input: JsonObject, node: string) {
    const key = action.concurrency_key?.replace(
      /\{\{input\.([\w-]+)\}\}/g,
      (_, key: string) => {
        if (!Object.hasOwn(input, key))
          throw new HubError(422, "Missing input for concurrency key");
        const value = input[key];
        if (
          typeof value !== "string" &&
          typeof value !== "number" &&
          typeof value !== "boolean"
        ) {
          throw new HubError(422, "Concurrency key requires scalar input");
        }
        return String(value);
      },
    );
    return key === undefined
      ? undefined
      : createHash("sha256")
          .update(node + "\0" + key)
          .digest("hex");
  }

  private ensureAvailable(action: Action, lock?: string) {
    if (
      lock !== undefined &&
      action.concurrency_policy === "reject" &&
      this.locks.get(lock)?.size
    ) {
      throw new HubError(
        409,
        "An action with the same concurrency key is already queued or running",
      );
    }
  }

  private validateInput(
    schema: JsonObject | undefined,
    input: JsonObject,
    redact: Redactor,
  ) {
    const errors = validateValue(schema, input);
    if (errors.length)
      throw new HubError(
        422,
        "Invalid action input",
        errors.map((error) => redact.text(error)),
      );
  }

  private publishRunEvent(type: string, run: Run) {
    void this.kernel
      .emitSystemEvent(type, {
        run_id: run.run_id,
        action: run.action,
        status: run.status,
        actor: run.actor,
        ...(run.trigger && { trigger: run.trigger }),
      })
      .catch(() =>
        this.kernel.diagnostics.inRun(run.run_id, () =>
          this.kernel.diagnostics.failure("run.broadcast_failed", {
            operation: type,
          }),
        ),
      );
  }

  private executeLocal(
    target: Target,
    invocation: Invocation,
    config: JsonObject,
    secrets: string[],
    signal: AbortSignal,
    onLog?: LogSink,
  ) {
    const { tool, action } = target;
    const handler = tool.handlers?.get(action.id);
    if (action.execution.type === "host" && !handler)
      throw Error("Missing Host action");
    return handler
      ? runHost(
          handler,
          action,
          invocation,
          this.config.data,
          secrets,
          signal,
          onLog,
        )
      : runCommand({
          data: this.config.data,
          directory: tool.directory,
          action,
          invocation,
          config,
          secrets,
          mock: this.config.mock,
          shutdown: signal,
          onLog,
        });
  }

  async executeFromHub(
    request: EdgeAction,
    signal: AbortSignal,
    onLog: LogSink,
  ) {
    if (this.changing) throw new HubError(409, "edge_reloading");
    const target = this.find(admin, request.fqn, "local");
    const { action, tool, manifest } = target;
    this.runnable(tool.status, action);
    if (this.targetRevision(target) !== request.package_revision)
      throw new HubError(409, "node_package_changed");
    if (request.dry_run && !action.supports_dry_run)
      throw new HubError(422, "invalid_input");
    const invocation: Invocation = {
      run_id: request.run_id,
      tool_id: manifest.id,
      action_id: action.id,
      input: request.input,
      actor: request.actor,
      trigger: request.trigger,
      dry_run: request.dry_run,
      reason: request.reason,
    };
    if (
      !validateInvocation(invocation) ||
      validateValue(action.input_schema, invocation.input).length
    )
      throw new HubError(422, "invalid_input");
    const config = this.settings(
      tool,
      action,
      manifest.id,
      manifest.config_schema,
    );
    const secrets = [
      ...this.secrets,
      ...(tool.secrets ?? []),
      ...secretValues(manifest.config_schema, config),
      ...secretValues(action.input_schema, invocation.input),
    ];
    return this.pluginRoute(() =>
      this.executeLocal(
        target,
        invocation,
        config,
        secrets,
        AbortSignal.any([signal, this.shutdown.signal]),
        onLog,
      ),
    );
  }

  private async executeRemote(
    target: Target & { link: NodeLink },
    revision: string,
    invocation: Invocation,
    secrets: string[],
  ): Promise<{ status: "succeeded" | "failed" | "timed_out"; result: Result }> {
    const dir = join(this.config.data, "logs");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, invocation.run_id + ".ndjson");
    const redact = new Redactor(secrets);
    let bytes = 0;
    const reply = await target.link.invoke(
      invocation.tool_id + "." + invocation.action_id,
      revision,
      // Nodes on the original protocol accept only the human and agent triggers.
      invocation.trigger === "schedule"
        ? { ...invocation, trigger: "agent" }
        : invocation,
      target.action,
      this.shutdown.signal,
      (stream, message) => {
        if (bytes >= 1024 * 1024) return;
        const line =
          JSON.stringify({
            ts: new Date().toISOString(),
            stream,
            message: this.redact.text(redact.text(message)).slice(0, 32768),
          }) + "\n";
        bytes += Buffer.byteLength(line);
        if (bytes <= 1024 * 1024) appendFileSync(path, line, { mode: 0o600 });
      },
    );
    const value = reply.result;
    const status = reply.status;
    if (
      (status !== "succeeded" &&
        status !== "failed" &&
        status !== "timed_out") ||
      !validateResult(value) ||
      value.ok !== (status === "succeeded") ||
      Buffer.byteLength(JSON.stringify(value)) > 256 * 1024 ||
      (value.ok &&
        validateValue(target.action.output_schema, value.data ?? {}, false)
          .length)
    )
      return {
        status: "failed" as const,
        result: { ok: false, summary: "invalid_result" },
      };
    const output = new Redactor([
      ...secrets,
      ...secretValues(target.action.output_schema, value.data),
    ]);
    return {
      status,
      result: {
        ...value,
        ...(output.value(value) as JsonObject),
        ok: value.ok,
        summary: this.redact.text(output.text(value.summary)),
      },
    };
  }

  private enqueue(
    target: Target,
    revision: string,
    invocation: Invocation,
    config: JsonObject,
    secrets: string[],
    lock?: string,
  ) {
    const queue =
      lock === undefined
        ? undefined
        : (this.locks.get(lock) ?? new Set<Promise<void>>());
    if (lock !== undefined && queue) this.locks.set(lock, queue);
    const { link } = target;
    const started = performance.now();
    const diagnostics = this.kernel.diagnostics;
    const report = (
      event: "run.failed" | "run.timed_out" | "run.persist_failed",
      code?: string,
    ) =>
      diagnostics.inRun(invocation.run_id, () =>
        diagnostics.failure(event, {
          plugin: invocation.tool_id,
          operation: invocation.action_id,
          durationMs: performance.now() - started,
          code,
        }),
      );
    let settled = false;
    const finish = (
      status: "succeeded" | "failed" | "timed_out",
      result: { ok: boolean; summary: string },
    ) => {
      if (settled) return;
      settled = true;
      if (status !== "succeeded")
        report(
          status === "failed" ? "run.failed" : "run.timed_out",
          result.summary,
        );
      let run: Run;
      try {
        run = this.store.finish(invocation.run_id, status, result);
      } catch {
        report("run.persist_failed");
        return;
      }
      this.publishRunEvent("core.run.updated", run);
      if (status !== "succeeded") this.publishRunEvent("core.run.failed", run);
    };
    const lost = () =>
      finish("failed", { ok: false, summary: "node_disconnected" });
    link?.closed.signal.addEventListener("abort", lost, { once: true });
    if (link?.closed.signal.aborted) lost();
    const job = Promise.allSettled(queue ?? []).then(() =>
      diagnostics.inRun(invocation.run_id, async () => {
        try {
          if (settled) return;
          if (this.targetRevision(target) !== revision)
            throw Error("Tool package changed");
          this.publishRunEvent(
            "core.run.updated",
            this.store.start(invocation.run_id),
          );
          const { status, result } = link
            ? await this.executeRemote(
                { ...target, link },
                revision,
                invocation,
                secrets,
              )
            : await this.executeLocal(
                target,
                invocation,
                config,
                secrets,
                this.shutdown.signal,
              );
          finish(status, result);
        } catch (error) {
          const summary =
            link && error instanceof HubError
              ? error.message
              : "execution_failed";
          finish(summary === "node_timeout" ? "timed_out" : "failed", {
            ok: false,
            summary,
          });
        }
      }),
    );
    queue?.add(job);
    this.running.add(job);
    const release = () => {
      link?.closed.signal.removeEventListener("abort", lost);
      this.running.delete(job);
      queue?.delete(job);
      if (lock !== undefined && queue?.size === 0) this.locks.delete(lock);
    };
    void job.then(release, () => {
      release();
      report("run.persist_failed");
    });
  }
}

function publicSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(publicSchema);
  if (!isObject(schema)) return schema;
  const secret = schema["x-secret"] === true;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(
        ([key]) =>
          !secret || !["default", "examples", "const", "enum"].includes(key),
      )
      .map(([key, value]) => [key, publicSchema(value)]),
  );
}
