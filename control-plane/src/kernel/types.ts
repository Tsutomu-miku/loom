import type { Readable } from "node:stream";
import type { Action, Invocation, JsonObject, Result } from "../contracts.js";
import type { Identity } from "../store.js";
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
  actor: Identity;
  params: Record<string, string>;
  query: unknown;
  body: unknown;
  signal: AbortSignal;
  headers: Readonly<Record<string, string | string[] | undefined>>;
}
export const defaultPluginBodyBytes = 512 * 1024;
export const maxPluginBodyBytes = 12 * 1024 * 1024;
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
  handler: (request: RouteRequest) => RouteResult | Promise<RouteResult>;
}
export interface NotifyMessage {
  title: string;
  body: string;
  level?: "info" | "warn" | "error";
  topic?: string;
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
export interface KernelEvent {
  type: string;
  source: string;
  payload: JsonObject;
}
export type EventHandler = (event: KernelEvent) => void | Promise<void>;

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
  registerAction(action: RuntimeActionDefinition): void;
  registerRoute(route: PluginRouteDefinition): void;
  registerUiSlot(slot: UiSlot): void;
  registerSecret(value: string): void;
  onDispose(fn: () => void | Promise<void>): void;
}
