import { Diagnostics } from "../diagnostics.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { EngineRegistry } from "./engines.js";
import { SummaryRegistry } from "./summaries.js";
import { ChannelRegistry, inboundEvent } from "./channels.js";
import { EventBus } from "./events.js";
import { checkAction } from "../contracts.js";
import type { JsonObject } from "../contracts.js";
import {
  defaultPluginBodyBytes,
  maxTokenWebhookBodyBytes,
  maxPluginBodyBytes,
  pluginPathSegment,
  slotNames,
} from "./types.js";
import type {
  McpBridgeFactory,
  PluginContext,
  PluginManifest,
  HostHandler,
  PluginRouteDefinition,
  PluginRunAccess,
  PluginWebSocket,
  UiSlot,
} from "./types.js";

const weixinBatchCommand =
  /^\/(approve|reject)(?:[ \t]+[1-9]\d{3})?(?:[ \t]+[1-9]\d?){0,24}$/i;
const weixinApprovalVerb = /^\/(?:approvals|approve|reject)(?=\s|$)/i;
const weixinRunId = /^run_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export interface PluginEntry {
  id: string;
  directory: string;
  pack_id?: string;
  name: string;
  enabled: boolean;
  status: "active" | "disabled" | "error";
  error?: string;
  manifest?: PluginManifest;
  translations?: { en: Record<string, string> };
  legacy?: { version?: string; actions: string[] };
  revision?: string;
  uiStyles?: { names: string[]; bundled: boolean };
  config: JsonObject;
}

export interface Contributions {
  id: string;
  services: Map<string, unknown>;
  actions: Map<string, HostHandler>;
  definitions: PluginManifest["actions"];
  routes: { route: PluginRouteDefinition; segments: string[] }[];
  webSockets: Map<string, { route: PluginWebSocket; signal: AbortSignal }>;
  slots: UiSlot[];
  secrets: string[];
  bridges: Set<() => void>;
  cleanup: (() => void | Promise<void>)[];
  activate: (() => void)[];
  active: boolean;
}

export class ContributionRegistry {
  readonly plugins = new Map<string, Contributions>();
  readonly events: EventBus;
  private readonly engines: EngineRegistry;
  private readonly summaries: SummaryRegistry;
  private readonly channels: ChannelRegistry;
  private readonly services = new Map<
    string,
    { owner: string; value: unknown }
  >();
  private readonly slots = new Map<string, string>();

  constructor(
    private readonly createBridge?: McpBridgeFactory,
    remote?: () =>
      | {
          engines: import("./types.js").Engines;
          summaries: import("./types.js").Summaries;
        }
      | undefined,
    private readonly runAccess?: (owner: string) => PluginRunAccess,
    builtins?: ReadonlyMap<string, unknown>,
    private readonly diagnostics = new Diagnostics(),
  ) {
    this.events = new EventBus(diagnostics);
    this.channels = new ChannelRegistry(this.events);
    for (const [name, value] of builtins ?? [])
      this.services.set(name, { owner: "core", value });
    this.engines = new EngineRegistry(() => remote?.()?.engines, diagnostics);
    this.summaries = new SummaryRegistry(() => remote?.()?.summaries);
  }

  localBuses() {
    const owner = { id: "core-node", active: true, secrets: [] };
    return {
      engines: this.engines.forOwner(owner, false),
      summaries: this.summaries.forOwner(owner, false),
    };
  }

  begin(entry: PluginEntry, info: Pick<PluginContext, "kv" | "dataDir">) {
    const id = entry.id;
    const record: Contributions = {
      id,
      services: new Map(),
      actions: new Map(),
      definitions: [],
      routes: [],
      webSockets: new Map(),
      slots: [],
      secrets: [],
      bridges: new Set(),
      cleanup: [],
      activate: [],
      active: true,
    };
    this.plugins.set(id, record);
    let registering = true;
    const register = () => {
      if (!registering || !record.active)
        throw new Error("Contributions must be registered during apply");
    };
    const getRunAccess = () => {
      if (!record.active || !this.runAccess)
        throw new Error("Plugin action access is unavailable");
      return this.runAccess(id);
    };
    const weixinApproval =
      id === "notification-center"
        ? new AsyncLocalStorage<{
            channelId: string;
            principal: string;
            approve: boolean | undefined;
            active: boolean;
            decided: Set<string>;
          }>()
        : undefined;
    const ctx: PluginContext = {
      ...info,
      pluginId: id,
      packId: entry.pack_id,
      pluginDir: entry.directory,
      config: Object.freeze(structuredClone(entry.config)),
      actions: {
        catalog: (filters) => getRunAccess().actions.catalog(filters),
        catalogCompact: (filters) =>
          getRunAccess().actions.catalogCompact?.(filters) ?? [],
        describe: (...args) => getRunAccess().actions.describe(...args),
        validate: (...args) => getRunAccess().actions.validate(...args),
        invoke: (request) => getRunAccess().actions.invoke(request),
      },
      runs: {
        get: (runId) => getRunAccess().runs.get(runId),
        reject: (runId) => getRunAccess().runs.reject(runId),
        ...(weixinApproval && {
          listPending() {
            const evidence = weixinApproval.getStore();
            if (!evidence?.active || evidence.approve !== undefined)
              throw new Error(
                "A current authenticated Weixin queue request is required",
              );
            evidence.active = false;
            const list = getRunAccess().listPendingWeixin;
            if (!list) throw new Error("Weixin approval access is unavailable");
            return list();
          },
          getWeixinStatus(runId) {
            if (!weixinApproval.getStore()?.decided.has(runId))
              throw new Error(
                "A current authenticated Weixin decision is required",
              );
            return getRunAccess().getWeixinStatus?.(runId);
          },
          decideWeixinBatch(ids, approve) {
            const evidence = weixinApproval.getStore();
            if (!evidence?.active || evidence.approve !== approve)
              throw new Error(
                "A current authenticated Weixin decision is required",
              );
            if (
              !Array.isArray(ids) ||
              !ids.length ||
              ids.length > 24 ||
              new Set(ids).size !== ids.length ||
              !ids.every(
                (runId) => typeof runId === "string" && weixinRunId.test(runId),
              )
            )
              throw new Error("Invalid Weixin approval batch");
            evidence.active = false;
            const decide = getRunAccess().decideWeixin;
            if (!decide)
              throw new Error("Weixin approval access is unavailable");
            return ids.map((id) => {
              try {
                const status = decide(
                  id,
                  approve,
                  evidence.channelId,
                  evidence.principal,
                ).status;
                evidence.decided.add(id);
                return { id, status };
              } catch (error) {
                return {
                  id,
                  error:
                    error instanceof Error &&
                    error.message === "Run is not awaiting approval"
                      ? "not_pending"
                      : "decision_failed",
                };
              }
            });
          },
        }),
      },
      createMcpBridge: (options) => {
        if (!record.active || !this.createBridge)
          throw new Error("MCP bridge is unavailable");
        const bridge = this.createBridge(id, options);
        const dispose = () => {
          if (record.bridges.delete(dispose)) bridge.dispose();
        };
        record.bridges.add(dispose);
        return { ...bridge, dispose };
      },
      provideService: (name, value) => {
        register();
        if (
          !entry.manifest?.provides?.includes(name) ||
          this.services.has(name) ||
          value === undefined
        )
          throw new Error(`Service unavailable for registration: ${name}`);
        record.services.set(name, value);
        this.services.set(name, { owner: id, value });
      },
      getService: <T>(name: string) =>
        this.services.get(name)?.value as T | undefined,
      requireService: <T>(name: string) => {
        const service = this.services.get(name);
        if (!service) throw new Error(`Missing service: ${name}`);
        return service.value as T;
      },
      channels: this.channels.forOwner(record),
      engines: this.engines.forOwner(record),
      registerEngine: (engine) => this.engines.register(record, engine),
      registerChannel: (channel) => this.channels.register(record, channel),
      summaries: this.summaries.forOwner(record),
      registerSummary: (summary) => this.summaries.register(record, summary),
      registerAction: ({ handler, ...definition }) => {
        register();
        if (
          typeof handler !== "function" ||
          record.definitions?.some((action) => action.id === definition.id)
        )
          throw new Error(`Invalid or duplicate action: ${definition.id}`);
        const action = { ...definition, execution: { type: "host" as const } };
        checkAction(action);
        record.definitions?.push(action);
        record.actions.set(action.id, handler);
      },
      registerRoute: (route) => {
        register();
        const parts = route.path.split("/").slice(1);
        const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"];
        if (
          !route.path.startsWith("/") ||
          parts[0] === "ui" ||
          !parts.length ||
          parts.some((part) =>
            part.startsWith(":")
              ? !/^:[a-zA-Z0-9_-]+$/.test(part)
              : !pluginPathSegment.test(part),
          ) ||
          !methods.includes(route.method) ||
          (route.maxBodyBytes !== undefined &&
            (!Number.isSafeInteger(route.maxBodyBytes) ||
              route.maxBodyBytes < 1 ||
              route.maxBodyBytes >
                (route.webhookToken
                  ? maxTokenWebhookBodyBytes
                  : maxPluginBodyBytes))) ||
          (route.signedWebhook !== undefined &&
            (typeof route.signedWebhook !== "function" ||
              route.auth !== undefined ||
              route.method !== "POST" ||
              (route.maxBodyBytes ?? defaultPluginBodyBytes) !==
                defaultPluginBodyBytes)) ||
          (route.webhookToken !== undefined &&
            (typeof route.webhookToken !== "function" ||
              route.auth !== undefined ||
              route.signedWebhook !== undefined ||
              route.method !== "POST")) ||
          typeof route.handler !== "function" ||
          (route.auth !== undefined &&
            route.auth !== "admin" &&
            route.auth !== "any")
        )
          throw new Error("Invalid plugin route");
        const shape = (parts: string[]) =>
          parts.map((part) => (part.startsWith(":") ? ":" : part)).join("/");
        if (
          record.routes.some(
            (item) =>
              item.route.method === route.method &&
              shape(item.segments) === shape(parts),
          )
        )
          throw new Error("Duplicate plugin route");
        record.routes.push({ route, segments: parts });
      },
      registerWebSocket: (route) => {
        register();
        if (
          !/^\/[a-zA-Z0-9_-]{1,64}$/.test(route.path) ||
          typeof route.connect !== "function" ||
          record.webSockets.has(route.path)
        )
          throw new Error("Invalid or duplicate plugin WebSocket");
        const lifecycle = new AbortController();
        record.webSockets.set(route.path, { route, signal: lifecycle.signal });
        record.cleanup.push(() => lifecycle.abort());
      },
      registerUiSlot: (slot) => {
        register();
        if (
          !slotNames.includes(slot.slot) ||
          (slot.layout !== undefined &&
            !["standard", "full"].includes(slot.layout)) ||
          !/^[a-z][a-z0-9._-]{1,64}$/.test(slot.id) ||
          !slot.label?.trim() ||
          (slot.route && !/^\/(?!\/)[a-z0-9/_-]*$/.test(slot.route))
        )
          throw new Error("Invalid UI slot");
        const key = slot.slot + ":" + slot.id;
        const previous = this.slots.get(key);
        if (previous && previous !== id)
          throw new Error(`Duplicate UI slot: ${slot.id}`);
        const index = record.slots.findIndex(
          (item) => item.slot === slot.slot && item.id === slot.id,
        );
        if (index >= 0) record.slots[index] = slot;
        else record.slots.push(slot);
        this.slots.set(key, id);
      },
      registerSecret: (value) => {
        if (!record.active) throw new Error("Plugin is inactive");
        let registered = typeof value === "string" && Boolean(value);
        if (registered) record.secrets.push(value);
        return () => {
          if (!registered) return;
          registered = false;
          const index = record.secrets.indexOf(value);
          if (index >= 0) record.secrets.splice(index, 1);
        };
      },
      events: {
        on: (pattern, handler) => {
          register();
          const secured: typeof handler = async (event) => {
            const p = event.payload;
            if (
              event.type !== inboundEvent ||
              p.platform !== "weixin" ||
              typeof p.text !== "string"
            )
              return handler(event);
            const text = p.text.trim();
            if (!weixinApprovalVerb.test(text)) return handler(event);
            if (!weixinApproval || pattern !== inboundEvent) return;
            const batch =
              text.length <= 100 ? weixinBatchCommand.exec(text) : null;
            if (!batch && !/^\/approvals$/i.test(text)) return handler(event);
            const channel =
              typeof p.channelId === "string" && ctx.channels.get(p.channelId);
            const age = Date.now() - Date.parse(String(p.timestamp));
            if (
              event.source !== "channels" ||
              !channel ||
              channel.pluginId !== "channels" ||
              channel.platform !== "weixin" ||
              channel.status !== "ready" ||
              !channel.capabilities.receive ||
              channel.receiveEnabled === false ||
              p.isDefaultConversation !== true ||
              typeof p.senderId !== "string" ||
              p.conversationId !== p.senderId ||
              ctx.channels.defaultWeixinRecipient?.(channel.id) !==
                p.senderId ||
              typeof p.messageId !== "string" ||
              !p.messageId ||
              !Number.isFinite(age) ||
              age < -60000 ||
              age > 10 * 60_000
            )
              return handler(event);
            const service = this.services.get("weixin-approvals");
            const value = service?.value as
              { canAuthorize?: (payload: JsonObject) => boolean } | undefined;
            if (service?.owner !== id || value?.canAuthorize?.(p) !== true)
              return handler(event);
            const proof = {
              channelId: channel.id,
              principal: p.senderId,
              approve: batch
                ? batch[1]!.toLowerCase() === "approve"
                : undefined,
              active: true,
              decided: new Set<string>(),
            };
            try {
              return await weixinApproval.run(proof, () => handler(event));
            } finally {
              proof.active = false;
              proof.decided.clear();
            }
          };
          record.cleanup.push(this.events.on(pattern, secured, id));
        },
        emit: (type, payload) =>
          record.active && !type.startsWith("core.") && type !== inboundEvent
            ? this.events.emit({ type, payload, source: id })
            : Promise.resolve(),
      },
      onActivate: (fn) => {
        register();
        record.activate.push(fn);
      },
      onDispose: (fn) => {
        register();
        record.cleanup.push(fn);
      },
    };
    return {
      ctx,
      record,
      seal: () => {
        registering = false;
      },
    };
  }

  activate() {
    for (const record of this.plugins.values()) {
      for (const start of record.activate.splice(0)) {
        try {
          start();
        } catch {
          this.diagnostics.failure("plugin.activate_failed", {
            plugin: record.id,
          });
        }
      }
    }
  }

  async dispose(id: string) {
    const record = this.plugins.get(id);
    if (!record) return;
    record.active = false;
    for (const dispose of record.bridges) dispose();
    this.engines.remove(record);
    this.channels.remove(record);
    this.summaries.remove(record);
    this.plugins.delete(id);
    for (const [name, service] of this.services)
      if (service.owner === id) this.services.delete(name);
    for (const [key, owner] of this.slots)
      if (owner === id) this.slots.delete(key);
    for (const cleanup of record.cleanup.reverse()) {
      try {
        await cleanup();
      } catch {
        this.diagnostics.failure("plugin.cleanup_failed", { plugin: id });
      }
    }
  }

  async close() {
    for (const id of [...this.plugins.keys()].reverse()) await this.dispose(id);
  }
}
