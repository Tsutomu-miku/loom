import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { McpBridgeOptions } from "./kernel/types.js";
import { isDeepStrictEqual } from "node:util";
import type { Config } from "./config.js";
import {
  isObject,
  loadManifest,
  validateInvocation,
  validateValue,
  validationErrors,
} from "./contracts.js";
import type { Action, Invocation, JsonObject } from "./contracts.js";
import { packageRevision, Registry } from "./registry.js";
import type { CatalogFilters } from "./registry.js";
import { logs, runCommand } from "./runner.js";
import { Redactor, secretValues } from "./secrets.js";
import { Kernel } from "./kernel/kernel.js";
import { PackInstallError } from "./kernel/pack-installer.js";
import { runHost } from "./kernel/host-runner.js";
import type { Tool } from "./registry.js";
import { active, Store } from "./store.js";
import type { Identity, Run, Status } from "./store.js";

export class HubError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly details?: string[],
  ) {
    super(message);
  }
}

export class Hub {
  readonly store: Store;
  readonly kernel: Kernel;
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
  ) {
    this.secrets = [
      ...config.identities.map((entry) => entry.token),
      ...(config.githubToken ? [config.githubToken] : []),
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
    );
  }

  private createMcpBridge(pluginId: string, options: McpBridgeOptions = {}) {
    const url = this.loopbackUrl();
    if (!url || this.shutdown.signal.aborted)
      throw new Error("Local MCP listener is unavailable");
    const token = "loom_mcp_" + randomBytes(32).toString("hex");
    this.redact.add(token);
    this.store.registerEphemeralToken(token, {
      actor: "agent:plugin:" + pluginId,
      allow_write: options.allowWrite ?? true,
      tags: options.tags,
      tools: options.tools,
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
  }

  async close() {
    this.stop();
    await Promise.allSettled(this.running);
    await this.kernel.close();
    this.store.close();
  }

  catalog(identity: Identity, filters: CatalogFilters) {
    return this.registry.catalog(identity, filters);
  }

  describe(identity: Identity, fqn: string) {
    const { action, manifest, tool } = this.find(identity, fqn);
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
      skills: tool.skills?.map(({ path, text }) => ({
        path,
        text: new Redactor([...this.secrets, ...(tool.secrets ?? [])]).text(
          text,
        ),
      })),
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
      input: JsonObject;
      dry_run: boolean;
      confirmed?: boolean;
      reason?: string;
    },
  ) {
    if (this.shutdown.signal.aborted)
      throw new HubError(503, "Control plane is stopping");
    if (this.changing) throw new HubError(409, "Plugins are reloading");
    const { action, manifest, tool } = this.find(identity, request.fqn);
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
      ...secretValues(action.input_schema, input),
    ];
    const redact = new Redactor(secrets);
    const errors = validateValue(action.input_schema, input);
    if (errors.length)
      throw new HubError(
        422,
        "Invalid action input",
        errors.map((error) => redact.text(error)),
      );
    secrets.push(...secretValues(action.input_schema, input));
    const publicRedactor = new Redactor(secrets);
    const invocation: Invocation = {
      run_id: `run_${randomUUID()}`,
      tool_id: manifest.id,
      action_id: action.id,
      actor: identity.actor,
      trigger: identity.role === "agent" ? "agent" : "human",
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
    const revision = this.currentRevision(tool.directory, tool.revision);
    const lock = this.lockKey(action, input);
    const needsConfirmation = action.risk === "confirm" && !request.dry_run;
    const confirmed =
      needsConfirmation &&
      identity.role === "human_admin" &&
      request.confirmed === true;
    const status =
      needsConfirmation && !confirmed ? "pending_approval" : "queued";
    if (status === "queued") this.ensureAvailable(action, lock);
    const run: Run = {
      package_revision: revision,
      run_id: invocation.run_id,
      action: request.fqn,
      tool_id: manifest.id,
      status,
      risk: action.risk,
      actor: identity.actor,
      dry_run: request.dry_run,
      created_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
      approved_by: confirmed ? identity.actor : null,
      decided_by: confirmed ? identity.actor : null,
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
    if (status === "queued")
      this.enqueue(tool, revision, action, invocation, config, secrets, lock);
    else this.publishRunEvent("core.approval.requested", invocation, status);
    return run;
  }

  decide(identity: Identity, runId: string, approve: boolean) {
    const run = this.get(identity, runId);
    if (run.status !== "pending_approval")
      throw new HubError(409, "Run is not awaiting approval");
    if (!approve) return this.store.decide(run, identity.actor, false);
    if (this.shutdown.signal.aborted)
      throw new HubError(503, "Control plane is stopping");
    if (this.changing) throw new HubError(409, "Plugins are reloading");
    const { tool, action, manifest } = this.find(identity, run.action);
    this.runnable(tool.status, action);
    const { invocation, revision, config, mock } = this.store.job(runId);
    if (
      this.currentRevision(tool.directory, tool.revision) !== revision ||
      mock !== this.config.mock ||
      !isDeepStrictEqual(
        config,
        this.settings(tool, action, manifest.id, manifest.config_schema),
      )
    ) {
      throw new HubError(
        409,
        "Tool package or configuration changed. Reject this run and submit a new request",
      );
    }
    const lock = this.lockKey(action, invocation.input);
    this.ensureAvailable(action, lock);
    const updated = this.store.decide(run, identity.actor, true);
    const secrets = [
      ...this.secrets,
      ...(tool.secrets ?? []),
      ...secretValues(manifest.config_schema, config),
      ...secretValues(action.input_schema, invocation.input),
    ];
    this.enqueue(tool, revision, action, invocation, config, secrets, lock);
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

  private find(identity: Identity, fqn: string) {
    const entry = this.registry.find(identity, fqn);
    if (!entry) throw new HubError(404, "Action not found");
    return entry;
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

  private lockKey(action: Action, input: JsonObject) {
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
      : createHash("sha256").update(key).digest("hex");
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

  private publishRunEvent(
    type: string,
    invocation: Invocation,
    status: string,
  ) {
    void this.kernel
      .emitSystemEvent(type, {
        run_id: invocation.run_id,
        action: invocation.tool_id + "." + invocation.action_id,
        status,
      })
      .catch(() => console.warn("Unable to broadcast run event", type));
  }

  private enqueue(
    tool: Tool,
    revision: string,
    action: Action,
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
    const job = Promise.allSettled(queue ?? []).then(async () => {
      try {
        this.currentRevision(tool.directory, revision);
        this.store.start(invocation.run_id);
        const handler = tool.handlers?.get(action.id);
        if (action.execution.type === "host" && !handler)
          throw new Error("Missing Host action");
        const { status, result } = handler
          ? await runHost(
              handler,
              action,
              invocation,
              this.config.data,
              secrets,
              this.shutdown.signal,
            )
          : await runCommand({
              data: this.config.data,
              directory: tool.directory,
              action,
              invocation,
              config,
              secrets,
              mock: this.config.mock,
              shutdown: this.shutdown.signal,
            });
        this.store.finish(invocation.run_id, status, result);
        if (status !== "succeeded")
          this.publishRunEvent("core.run.failed", invocation, status);
      } catch {
        this.store.finish(invocation.run_id, "failed", {
          ok: false,
          summary: "execution_failed",
        });
        this.publishRunEvent("core.run.failed", invocation, "failed");
      }
    });
    queue?.add(job);
    this.running.add(job);
    const release = () => {
      this.running.delete(job);
      queue?.delete(job);
      if (lock !== undefined && queue?.size === 0) this.locks.delete(lock);
    };
    void job.then(release, () => {
      release();
      console.error("Failed to persist final run status");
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
