import type { Readable } from "node:stream";
import type { WebSocket } from "ws";
import type { Action, Invocation, JsonObject, Result } from "../contracts.js";
import type { Hub } from "../hub.js";
import type { CatalogFilters } from "../registry.js";
import type { Identity, Run } from "../store.js";
import type { ScopedKvStore } from "./kv.js";

export const slotNames = [
  "sidebar.nav",
  "page",
  "topbar.widget",
  "inspector.section",
  "result.renderer",
  "command",
] as const;
export interface UiSlot {
  layout?: "standard" | "full";
  slot: (typeof slotNames)[number];
  id: string;
  label: string;
  route?: string;
  icon?: string;
  group?: string;
  order?: number;
  export?: string;
}
export interface PluginManifest {
  api_version: "hub-plugin/v1";
  id: string;
  name: string;
  version: string;
  description: string;
  tags?: string[];
  requires?: { plugins?: string[]; services?: string[] };
  provides?: string[];
  skills?: string[];
  emits_events?: string[];
  config_schema?: JsonObject;
  host?: { entry: string };
  ui?: {
    mode: "none" | "module" | "link" | "embed";
    dir?: string;
    entry?: string;
    styles?: string[];
    url?: string;
    slots?: UiSlot[];
  };
  actions?: Action[];
}
export interface PackManifest {
  api_version: "hub-pack/v1";
  id: string;
  name: string;
  version: string;
  description: string;
  tags?: string[];
  ui_group?: { label: string; order?: number };
  plugins: { id: string; path: string; enabled_by_default?: boolean }[];
  default_config?: Record<string, JsonObject>;
  skills?: string[];
}
export interface Profile {
  api_version: "hub-profile/v1";
  name: string;
  title?: string;
  packs?: {
    id: string;
    source: string;
    source_type?: "local" | "git";
    ref?: string;
    subpath?: string;
    commit?: string;
    installed_at?: string;
    enabled?: boolean;
    plugin_overrides?: Record<
      string,
      { enabled?: boolean; config?: JsonObject }
    >;
  }[];
  plugins?: {
    id: string;
    source: string;
    source_type?: "local" | "git";
    ref?: string;
    subpath?: string;
    commit?: string;
    installed_at?: string;
    enabled?: boolean;
    config?: JsonObject;
  }[];
}

export interface HostExecution {
  signal: AbortSignal;
  log(message: string, stream?: "stdout" | "stderr"): void;
}
export type HostHandler = (
  invocation: Invocation,
  execution: HostExecution,
) => Result | Promise<Result>;
export interface RuntimeActionDefinition extends Omit<Action, "execution"> {
  handler: HostHandler;
}
export interface RouteRequest {
  actor: Identity | undefined;
  params: Record<string, string>;
  query: unknown;
  body: unknown;
  signal: AbortSignal;
  accessScope?: "public" | "lan";
  headers: Readonly<Record<string, string | string[] | undefined>>;
}
export const defaultPluginBodyBytes = 512 * 1024;
export const maxPluginBodyBytes = 12 * 1024 * 1024;
export const maxTokenWebhookBodyBytes = 128 * 1024;
export const pluginPathSegment = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)?$/;
export type RouteResult =
  | { body: unknown; status?: number }
  | {
      raw: Response | Readable | Buffer;
      contentType?: string;
      headers?: Record<string, string>;
      status?: number;
    };
export interface PluginRouteDefinition {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  auth?: "admin" | "any";
  maxBodyBytes?: number;
  signedWebhook?: (params: Record<string, string>) => string | undefined;
  /** A route-local token encoded as 64 lowercase hexadecimal characters. */
  webhookToken?: (params: Record<string, string>) => string | undefined;
  handler: (request: RouteRequest) => RouteResult | Promise<RouteResult>;
}
export interface PluginWebSocket {
  path: string;
  connect(
    socket: WebSocket,
    context: {
      actor: Identity;
      payload: JsonObject;
      signal: AbortSignal;
    },
  ): void | Promise<void>;
}
export interface ChannelCapabilities {
  send: boolean;
  receive: boolean;
  interactive?: boolean;
  typing?: boolean;
}
export interface ChannelTyping {
  conversationId: string;
  contextToken?: string;
  active: boolean;
}
export interface ChannelDescriptor {
  id: string;
  pluginId: string;
  platform: string;
  name: string;
  capabilities: ChannelCapabilities;
  status: "ready" | "unconfigured" | "connecting" | "error";
  statusDetail?: string;
  receiveEnabled?: boolean;
}
export interface ChannelOutboundMessage {
  title?: string;
  text: string;
  markdown?: string;
  conversationId?: string;
  replyTo?: string;
  contextToken?: string;
  url?: string;
}
export interface ChannelSendResult {
  deliveryId?: string;
  contextAgeSeconds?: number;
  ok: boolean;
  messageId?: string;
  error?: string;
  latencyMs: number;
}
export interface ChannelInboundMessage {
  channelId: string;
  platform: string;
  senderId: string;
  senderName?: string;
  conversationId: string;
  messageId?: string;
  text: string;
  contextToken?: string;
  timestamp: string;
  isDefaultConversation?: boolean;
}
export interface ChannelRegistration {
  id: string;
  platform: string;
  name: string;
  capabilities: ChannelCapabilities;
  getStatus(): Pick<
    ChannelDescriptor,
    "status" | "statusDetail" | "receiveEnabled"
  >;
  send(message: ChannelOutboundMessage): Promise<ChannelSendResult>;
  getDefaultPrivateRecipient?(): string | undefined;
  setTyping?(update: ChannelTyping): Promise<void>;
  /** Extra values to redact, scoped to this registration and its lifetime. */
  secrets?: readonly string[];
}
export interface Channels {
  list(): ChannelDescriptor[];
  get(id: string): ChannelDescriptor | undefined;
  send(id: string, message: ChannelOutboundMessage): Promise<ChannelSendResult>;
  setTyping(id: string, update: ChannelTyping): Promise<boolean>;
  emitInbound(message: ChannelInboundMessage): Promise<void>;
  defaultWeixinRecipient?(id: string): string | undefined;
}
export interface NotifyMessage {
  title: string;
  body: string;
  level?: "info" | "warn" | "error";
  topic?: string;
  category?: string;
  groupKey?: string;
  source?: string;
  channels?: string[];
  dedupKey?: string;
  url?: string;
}
export interface NotifyResult {
  ok: boolean;
  delivered: {
    channelId: string;
    type: string;
    ok: boolean;
    error?: string;
    latencyMs: number;
  }[];
}
export interface NotifyService {
  send(message: NotifyMessage): Promise<NotifyResult>;
}
export interface MemoryCoreDocs {
  user: string;
  memory: string;
  updatedAt: string;
}
export interface MemorySearchItem {
  id: string;
  kind: "core" | "daily" | "fact";
  title?: string;
  content: string;
  source?: string;
  tags?: string[];
  date?: string;
  score?: number;
  createdAt: string;
}
export interface MemoryWriteInput {
  content: string;
  kind?: "daily" | "fact";
  target?: "daily" | "memory" | "user";
  title?: string;
  source?: string;
  tags?: string[];
  dedupKey?: string;
}
export interface MemoryService {
  readCore(): Promise<MemoryCoreDocs>;
  search(
    query: string,
    options?: { limit?: number; tags?: string[]; source?: string },
  ): Promise<MemorySearchItem[]>;
  remember(
    input: MemoryWriteInput,
  ): Promise<{ id: string; deduplicated?: boolean }>;
  recentDaily(days?: number, limit?: number): Promise<MemorySearchItem[]>;
}
export interface McpBridgeOptions {
  allowWrite?: boolean;
  autoApproveActions?: string[];
  tags?: string[];
  tools?: string[];
}
export interface McpBridgeConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
  dispose(): void;
}
export type McpBridgeFactory = (
  pluginId: string,
  options?: McpBridgeOptions,
) => McpBridgeConfig;
export interface KernelEvent {
  type: string;
  source: string;
  payload: JsonObject;
}
export type EventHandler = (event: KernelEvent) => void | Promise<void>;

export interface EngineReasoningOption {
  id: string;
  name: string;
}

export interface EngineModelDescriptor {
  id: string; // 如 "gpt-5.4"、"deepseek-official/deepseek-flash"
  name: string; // 人类可读展示名
  provider?: string; // 可选分组/Provider，如 "openai"、"deepseek-official"
  isDefault?: boolean;
  efforts?: EngineReasoningOption[];
}

export interface EngineCapabilities {
  workspaceWrite?: boolean;
  fullAccess?: boolean;
  streaming?: boolean;
  images?: boolean;
  customMcp?: boolean;
}

export interface EngineDescriptor {
  nodeId?: string;
  nodeName?: string;
  id: string; // 全局唯一引擎 ID，如 "codex"、"dsh"
  pluginId: string; // 所属插件 ID（内核自动填充）
  name: string; // 如 "Codex"、"DSH"
  description?: string;
  status: "ready" | "unconfigured" | "unavailable" | "error";
  statusDetail?: string;
  defaultModel?: string;
  supportsResume?: boolean;
  supportsMcp?: boolean;
  capabilities?: EngineCapabilities;
}

export interface EngineToolCallSummary {
  tool: string;
  action?: string;
  status?: string;
  runId?: string;
}

export interface EngineMcpServer {
  command: string;
  args: string[];
  env?: Record<string, string>;
  required?: boolean;
  approveTools?: string[];
}

export interface EngineRunRequest {
  prompt: string;
  workdir: string;
  model?: string;
  reasoningEffort?: string;
  nativeSessionId?: string | null;
  mcpBridge?: McpBridgeConfig; // 由调用方通过 ctx.createMcpBridge() 传入
  sandbox?: "read-only" | "workspace-write" | "danger-full-access";
  mcpServers?: Record<string, EngineMcpServer>;
  attachments?: {
    path: string;
    inline?: boolean;
    mime?: string;
    name?: string;
  }[];
  /** One live local command. Only an explicit true authorizes this request. */
  onCommandApproval?(
    request: { command: string; cwd: string },
    signal: AbortSignal,
  ): boolean | Promise<boolean>;
  onSession?(id: string): void;
  onPreview?(text: string): void;
  onEvent?(kind: string, detail: string | JsonObject): void;
  onUsage?(tokens: number, scope: "run" | "session"): void;
  onProgress?(event: JsonObject): void;
  signal: AbortSignal;
}

export interface EngineRunResult {
  ok: boolean;
  text: string;
  nativeSessionId?: string | null;
  model?: string;
  tools?: EngineToolCallSummary[];
  errorCode?: string;
  errorMessage?: string;
}

export interface EngineRegistration {
  id: string; // /^[a-z][a-z0-9._-]{1,31}$/
  name: string;
  description?: string;
  supportsResume?: boolean;
  supportsMcp?: boolean;
  capabilities?: EngineCapabilities;
  getStatus(): Pick<
    EngineDescriptor,
    "status" | "statusDetail" | "defaultModel"
  >;
  listModels(options?: {
    refresh?: boolean;
    signal?: AbortSignal;
  }): Promise<EngineModelDescriptor[]>;
  run(request: EngineRunRequest): Promise<EngineRunResult>;
  secrets?: readonly string[];
}

export interface Engines {
  list(): EngineDescriptor[];
  get(id: string): EngineDescriptor | undefined;
  listModels(
    id: string,
    options?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<EngineModelDescriptor[]>;
  run(id: string, request: EngineRunRequest): Promise<EngineRunResult>;
}

export interface PluginActionRequest {
  fqn: string;
  node_id?: string;
  input: JsonObject;
  dry_run?: boolean;
  allowWrite?: boolean;
  trigger?: "agent" | "schedule";
  reason?: string;
}

export interface PluginActions {
  catalog(
    filters?: CatalogFilters & { node_id?: string },
  ): ReturnType<Hub["catalog"]>;
  catalogCompact?(
    filters?: CatalogFilters & { node_id?: string },
  ): ReturnType<Hub["compactCatalog"]>;
  describe(fqn: string, nodeId?: string): ReturnType<Hub["describe"]>;
  validate(fqn: string, input: JsonObject, nodeId?: string): void;
  invoke(request: PluginActionRequest): Run;
}

export type PendingApprovalSummary = Pick<
  Run,
  "run_id" | "action" | "created_at"
>;

export interface PluginRuns {
  get(id: string): Run;
  reject(id: string): Run;
  listPending?(): PendingApprovalSummary[];
  getWeixinStatus?(id: string): Run["status"] | undefined;
  decideWeixinBatch?(
    ids: string[],
    approve: boolean,
  ): {
    id: string;
    status?: Run["status"];
    error?: "not_pending" | "decision_failed";
  }[];
}

export type PluginRunAccess = Pick<PluginContext, "actions"> & {
  runs: Omit<
    PluginRuns,
    "listPending" | "decideWeixinBatch" | "getWeixinStatus"
  >;
  listPendingWeixin?(): PendingApprovalSummary[];
  getWeixinStatus?(id: string): Run["status"] | undefined;
  decideWeixin?(
    id: string,
    approve: boolean,
    channelId: string,
    principal: string,
  ): Run;
};

export interface PluginContext {
  readonly pluginId: string;
  readonly packId?: string;
  readonly pluginDir: string;
  readonly dataDir: string;
  readonly config: Readonly<JsonObject>;
  readonly kv: ScopedKvStore;
  readonly events: {
    emit(type: string, payload: JsonObject): Promise<void>;
    on(pattern: string, handler: EventHandler): void;
  };
  provideService<T>(name: string, impl: T): void;
  getService<T>(name: string): T | undefined;
  requireService<T>(name: string): T;
  createMcpBridge(options?: McpBridgeOptions): McpBridgeConfig;
  readonly actions: PluginActions;
  readonly runs: PluginRuns;
  readonly engines: Engines;
  registerEngine(registration: EngineRegistration): () => void;
  readonly channels: Channels;
  registerChannel(registration: ChannelRegistration): () => void;
  readonly summaries: Summaries;
  registerSummary(registration: SummaryRegistration): () => void;
  registerAction(action: RuntimeActionDefinition): void;
  registerRoute(route: PluginRouteDefinition): void;
  registerWebSocket(route: PluginWebSocket): void;
  registerUiSlot(slot: UiSlot): void;
  registerSecret(value: string): () => void;
  /** Start background work only once this contribution graph is live. */
  onActivate(fn: () => void): void;
  onDispose(fn: () => void | Promise<void>): void;
}

export type SummaryTone = "ok" | "warn" | "danger" | "info" | "neutral";

export interface SummaryMetric {
  label: string;
  value: string;
  tone?: SummaryTone;
}

export interface SummaryItem {
  label: string;
  detail?: string;
  tone?: SummaryTone;
  route?: string;
}

export interface SummaryCard {
  nodeId?: string;
  nodeName?: string;
  id: string;
  pluginId: string;
  title: string;
  subtitle?: string;
  route?: string;
  status: SummaryTone;
  order?: number;
  metrics: SummaryMetric[];
  items?: SummaryItem[];
  updatedAt: string;
}

export interface SummaryRegistration {
  id: string;
  order?: number;
  collect(options: {
    locale: "zh" | "en";
    signal: AbortSignal;
  }):
    | Omit<SummaryCard, "id" | "pluginId" | "order">
    | null
    | Promise<Omit<SummaryCard, "id" | "pluginId" | "order"> | null>;
}

export interface Summaries {
  collect(options?: {
    locale?: "zh" | "en";
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<SummaryCard[]>;
}
