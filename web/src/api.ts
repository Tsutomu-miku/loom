export type Json = Record<string, unknown>;
export type SlotName =
  | "sidebar.nav"
  | "page"
  | "topbar.widget"
  | "inspector.section"
  | "result.renderer"
  | "command";
export interface UiSlot {
  layout?: "standard" | "full";
  slot: SlotName;
  id: string;
  label: string;
  route?: string;
  icon?: string;
  group?: string;
  order?: number;
  export?: string;
}
export interface UiContribution {
  mode: "none" | "module" | "link" | "embed";
  entry_url?: string;
  style_urls?: string[];
  style_target?: "auto";
  url?: string;
  slots: UiSlot[];
}
export interface Plugin {
  id: string;
  name: string;
  version?: string;
  pack_id?: string;
  description?: string;
  source?: string;
  source_type?: "local" | "git";
  ref?: string;
  subpath?: string;
  commit?: string;
  installed_at?: string;
  translations?: { en: Record<string, string> };
  enabled: boolean;
  builtin: boolean;
  status: "active" | "disabled" | "error";
  error?: string;
  services: string[];
  actions: string[];
  ui?: UiContribution;
}
export interface Pack {
  id: string;
  name: string;
  version?: string;
  description?: string;
  enabled: boolean;
  error?: string;
  plugins: string[];
  source?: string;
  source_type?: "local" | "git";
  ref?: string;
  subpath?: string;
  commit?: string;
  installed_at?: string;
  ui_group?: { label: string; order?: number };
  translations?: { en: Record<string, string> };
}
export interface SourceItem {
  kind: "plugin" | "pack";
  id: string;
  name: string;
  version: string;
  description: string;
  translations?: { en: Record<string, string> };
  subpath: string;
  actions: { id: string; name: string }[];
  ui_slots: SlotName[];
  plugins: string[];
  already_installed: boolean;
  installed_commit?: string;
  pack_id?: string;
}
export interface SourcePreview {
  kind: "plugin" | "pack" | "collection";
  source: string;
  source_type: "git" | "local";
  ref?: string;
  resolved_commit?: string;
  items: SourceItem[];
}
export interface UiManifest {
  revision: string;
  profile: { name: string; title: string };
  packs: Pack[];
  plugins: (Plugin & { ui: UiContribution })[];
  error?: string;
}
export interface PluginRequest {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: Json;
}
export const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export type Risk = "read" | "write" | "confirm";
export type RunStatus =
  | "queued"
  | "running"
  | "pending_approval"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "rejected";
export type Kind = "script" | "service" | "adapter";
export interface ActionSummary {
  id: string;
  fqn: string;
  name: string;
  description: string;
  risk: Risk;
  confirm_always?: boolean;
}
export interface Tool {
  node_id?: string;
  node_name?: string;
  id: string;
  name: string;
  version?: string;
  kind?: Kind;
  description?: string;
  tags: string[];
  status: "loaded" | "invalid" | "disabled";
  errors: string[];
  actions: ActionSummary[];
  skills?: string[];
  ui?: { mode: string; url?: string; label?: string };
}
export interface Schema extends Json {
  type?: string | string[];
  title?: string;
  description?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  required?: string[];
  enum?: unknown[];
  default?: unknown;
  "x-secret"?: boolean;
}
export interface Contract extends ActionSummary {
  node_id?: string;
  node_name?: string;
  tool_id: string;
  version: string;
  status: Tool["status"];
  supports_dry_run?: boolean;
  timeout_seconds?: number;
  concurrency_policy?: "queue" | "reject";
  concurrency_key?: string;
  execution_type: "command" | "http" | "host";
  input_schema?: Schema;
  output_schema?: Schema;
  examples?: { title: string; input: Json }[];
  skills?: { path: string; text: string }[];
}
export interface LogEntry {
  ts: string;
  stream: "stdout" | "stderr";
  message: string;
}
export interface Diagnostic {
  ts: string;
  event: string;
  plugin?: string;
  operation?: string;
  status?: number;
  code?: string;
  runId?: string;
  deliveryId?: string;
  durationMs?: number;
  contextAgeSeconds?: number;
}
export interface Run {
  node_id?: string;
  node_name?: string;
  run_id: string;
  tool_id: string;
  action: string;
  actor: string;
  dry_run: boolean;
  risk: Risk;
  status: RunStatus;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  approved_by: string | null;
  decided_by: string | null;
  reason?: string;
  package_revision?: string;
  input: Json;
  result?: { ok: boolean; summary: string; data?: Json; warnings?: string[] };
  logs?: LogEntry[];
  log_total?: number;
}
export interface Session {
  token: string;
  mode: "mock" | "live";
}
export interface Device {
  id: string;
  name: string;
  kind: "local" | "remote";
  status: "online" | "offline";
  tags: string[];
  latencyMs: number | null;
  os: string | null;
  arch: string | null;
  hostname: string | null;
  version: string | null;
  pluginCount: number;
  actionCount: number;
  createdAt: string | null;
  lastSeenAt: string | null;
}
export type TerminalTarget = Pick<Device, "id" | "name" | "status"> & {
  available: boolean;
};
export type ProvisionedDevice = { node: Device; token: string };
export const isActive = (status: RunStatus) =>
  status === "queued" || status === "running" || status === "pending_approval";

type Query = Record<string, string | number | boolean | undefined>;
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details: string[] = [],
  ) {
    super(message);
  }
}
const pathId = encodeURIComponent;
async function responseError(response: Response) {
  const value: unknown = await response.json().catch(() => null);
  const message =
    isRecord(value) && typeof value.error === "string"
      ? value.error
      : `HTTP ${response.status}`;
  const details =
    isRecord(value) && Array.isArray(value.details)
      ? value.details.filter((entry) => typeof entry === "string")
      : [];
  return new ApiError(
    response.status,
    [message, ...details].join(" · "),
    details,
  );
}

export function createApi(
  token: string,
  onExpired?: () => void,
  managementNode?: string,
) {
  const management = (path: string) =>
    managementNode && managementNode !== "local"
      ? "/api/v1/nodes/" + pathId(managementNode) + path
      : "/api/v1" + path;
  async function request(
    path: string,
    options: {
      query?: Query;
      body?: Json;
      signal?: AbortSignal;
      cursor?: number;
      method?: string;
    } = {},
  ) {
    const url = new URL(path, window.location.origin);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== "")
        url.searchParams.set(key, String(value));
    }
    const headers = new Headers({ Authorization: `Bearer ${token}` });
    if (options.body !== undefined)
      headers.set("Content-Type", "application/json");
    if (options.cursor !== undefined) {
      headers.set("Accept", "text/event-stream");
      if (options.cursor > 0)
        headers.set("Last-Event-ID", String(options.cursor));
    }
    const response = await fetch(url, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers,
      signal: options.signal,
      cache: "no-store",
      redirect: "error",
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    if (!response.ok) {
      if (response.status === 401 && !options.signal?.aborted) onExpired?.();
      throw await responseError(response);
    }
    return response;
  }

  async function json<T>(
    path: string,
    options?: Parameters<typeof request>[1],
  ): Promise<T> {
    return (await request(path, options)).json() as Promise<T>;
  }

  async function pluginResponse(
    id: string,
    path: string,
    options?: PluginRequest,
    signal?: AbortSignal,
    nodeId?: string,
  ) {
    const base = `/api/v1/p/${pathId(id)}/`;
    const url = new URL(
      path.startsWith(base) ? path : base + path.replace(/^\//, ""),
      location.origin,
    );
    if (url.origin !== location.origin || !url.pathname.startsWith(base))
      throw new Error("插件请求超出自身路由");
    const pathPrefix =
      nodeId && nodeId !== "local"
        ? `/api/v1/nodes/${pathId(nodeId)}`
        : "/api/v1";
    return request(
      pathPrefix + url.pathname.slice("/api/v1".length) + url.search,
      { ...options, signal },
    );
  }

  return {
    proxyPortTicket: (slug: string, browserId: string, signal?: AbortSignal) =>
      json<{ entry: string; ticket: string }>("/api/v1/gateway/port-ticket", {
        body: { slug, browserId },
        signal,
      }),
    async session(signal?: AbortSignal): Promise<Session> {
      const response = await request("/api/v1/catalog", { signal });
      if (response.headers.get("X-NasHub-Role") !== "human_admin") {
        throw new ApiError(403, "请输入管理员 Token");
      }
      return {
        token,
        mode:
          response.headers.get("X-NasHub-Mode") === "mock" ? "mock" : "live",
      };
    },
    catalog: (query?: Query, signal?: AbortSignal) =>
      json<Tool[]>("/api/v1/catalog", { query, signal }),
    manifest: (signal?: AbortSignal) =>
      json<UiManifest>("/api/v1/ui/manifest", { signal }),
    nodes: (signal?: AbortSignal) =>
      json<Device[]>("/api/v1/nodes", { signal }),
    terminalTargets: (signal?: AbortSignal) =>
      json<TerminalTarget[]>("/api/v1/terminal/targets", { signal }),
    terminalTicket: (node_id: string, signal?: AbortSignal) =>
      json<{ ticket: string }>("/api/v1/terminal/ticket", {
        body: { node_id },
        signal,
      }),
    nodeManifests: (signal?: AbortSignal) =>
      json<DeviceManifest[]>("/api/v1/nodes/manifests", { signal }),
    nodeManifest: (id: string, signal?: AbortSignal) =>
      json<UiManifest>(`/api/v1/nodes/${pathId(id)}/ui/manifest`, { signal }),
    createNode: (body: { id: string; name: string; tags: string[] }) =>
      json<ProvisionedDevice>("/api/v1/nodes", { body }),
    rotateNode: (id: string) =>
      json<ProvisionedDevice>(`/api/v1/nodes/${pathId(id)}/rotate-token`, {
        body: {},
      }),
    removeNode: (id: string) =>
      json<{ removed: boolean }>(`/api/v1/nodes/${pathId(id)}`, {
        method: "DELETE",
      }),
    packs: (signal?: AbortSignal) =>
      json<Pack[]>(management("/packs"), { signal }),
    installPack: (source: string, ref: string, source_type: "git" | "local") =>
      json<{ id: string }>(management("/packs/install"), {
        body: { source, ...(ref && { ref }), source_type },
      }),
    inspectSource: (input: string) =>
      json<SourcePreview>(management("/sources/inspect"), { body: { input } }),
    installSource: (
      input: string,
      selected_subpaths: string[],
      expected_commit?: string,
      replace_packs?: string[],
    ) =>
      json<{ installed: SourceItem[] }>(management("/sources/install"), {
        body: { input, selected_subpaths, expected_commit, replace_packs },
      }),
    updatePlugin: (id: string) =>
      json<{ updated: boolean }>(management(`/plugins/${pathId(id)}/update`), {
        body: {},
      }),
    uninstallPlugin: (id: string) =>
      json<{ removed: boolean }>(management(`/plugins/${pathId(id)}`), {
        method: "DELETE",
      }),
    updatePack: (id: string) =>
      json<{ updated: boolean }>(management(`/packs/${pathId(id)}/update`), {
        body: {},
      }),
    uninstallPack: (id: string) =>
      json<{ removed: boolean }>(management(`/packs/${pathId(id)}`), {
        method: "DELETE",
      }),
    plugins: (signal?: AbortSignal) =>
      json<Plugin[]>(management("/plugins"), { signal }),
    toggle: (kind: "packs" | "plugins", id: string, enabled: boolean) =>
      json<UiManifest>(management(`/${kind}/${pathId(id)}/toggle`), {
        body: { enabled },
      }),
    reloadPlugins: () =>
      json<{ reloaded: boolean }>(management("/plugins/reload"), { body: {} }),
    pluginResponse,
    async pluginFetch(
      id: string,
      path: string,
      options?: PluginRequest,
      signal?: AbortSignal,
      nodeId?: string,
    ) {
      const response = await pluginResponse(id, path, options, signal, nodeId);
      return response.status === 204
        ? undefined
        : (response.json() as Promise<unknown>);
    },
    contract: (fqn: string, signal?: AbortSignal, node_id?: string) =>
      json<Contract>(`/api/v1/actions/${pathId(fqn)}`, {
        signal,
        query: { node_id },
      }),
    invoke: (
      fqn: string,
      input: Json,
      dry_run: boolean,
      reason?: string,
      confirmed?: boolean,
      node_id?: string,
    ) =>
      json<Run>(`/api/v1/actions/${pathId(fqn)}/invoke`, {
        body: {
          input,
          dry_run,
          ...(reason && { reason }),
          ...(confirmed && { confirmed }),
          ...(node_id && { node_id }),
        },
      }),
    diagnostics: (signal?: AbortSignal) =>
      json<{ failures: Diagnostic[] }>("/api/v1/diagnostics", { signal }),
    runs: (query?: Query, signal?: AbortSignal) =>
      json<Run[]>("/api/v1/runs", { query, signal }),
    run: (id: string, logs: boolean, signal?: AbortSignal) =>
      json<Run>(`/api/v1/runs/${pathId(id)}`, {
        query: { logs, log_limit: 200 },
        signal,
      }),
    decide: (id: string, decision: "approve" | "reject") =>
      json<Run>(`/api/v1/approvals/${pathId(id)}/${decision}`, { body: {} }),
    reload: () =>
      json<{ reloaded: boolean }>("/api/v1/catalog/reload", { body: {} }),
    async stream(
      id: string,
      cursor: number,
      signal: AbortSignal,
      onLog: (id: number, entry: LogEntry) => void,
      onStatus: (status: RunStatus) => void,
    ) {
      const response = await request(`/api/v1/runs/${pathId(id)}/logs`, {
        signal,
        cursor,
      });
      if (
        !response.body ||
        !response.headers.get("Content-Type")?.includes("text/event-stream")
      ) {
        throw new Error("无法读取日志流");
      }
      const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      let pending = "";
      try {
        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done) return;
          pending += value;
          let end: RegExpExecArray | null;
          while ((end = /\r?\n\r?\n/.exec(pending))) {
            const block = pending.slice(0, end.index);
            pending = pending.slice(end.index + end[0].length);
            const event = /^event: ?(.+)$/m.exec(block)?.[1];
            const data = /^data: ?(.+)$/m.exec(block)?.[1];
            if (!data) continue;
            if (event === "log") {
              const sequence = Number(/^id: ?(\d+)$/m.exec(block)?.[1]);
              if (sequence > cursor) {
                onLog(sequence, JSON.parse(data) as LogEntry);
                cursor = sequence;
              }
            } else if (event === "status") {
              onStatus((JSON.parse(data) as { status: RunStatus }).status);
              return;
            }
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    },
  };
}
export type Api = ReturnType<typeof createApi>;
export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "请求失败";

export interface DeviceManifest {
  node_id: string;
  node_name: string;
  ui_manifest: UiManifest;
}
