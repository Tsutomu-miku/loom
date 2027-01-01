export type Json = Record<string, unknown>;
export type Risk = "read" | "write" | "confirm";
export type RunStatus =
  | "queued"
  | "running"
  | "pending_approval"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "rejected";
export interface PluginRequest {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: Json;
}
export interface LogEntry {
  ts: string;
  stream: "stdout" | "stderr";
  message: string;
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
export type Locale = "zh-CN" | "en";
export type Feedback = {
  tone?: "success" | "info" | "warn" | "error";
  undo?: () => void;
};
export type Theme = "dark" | "light";

export interface SDK {
  readonly theme: Theme;
  onThemeChange(callback: (theme: Theme) => void): () => void;
  readonly locale: Locale;
  readonly mode: "mock" | "live";
  readonly embedded: boolean;
  readonly stylesManaged: boolean;
  onLocaleChange(callback: (locale: Locale) => void): () => void;
  apiResponse(
    path: string,
    options?: PluginRequest,
    signal?: AbortSignal,
  ): Promise<Response>;
  apiFetch<T = unknown>(path: string, options?: PluginRequest): Promise<T>;
  openProxyApp(slug: string): Promise<void>;
  invokeAction(
    fqn: string,
    input: Json,
    dryRun?: boolean,
    confirmed?: boolean,
  ): Promise<Run>;
  recentRuns(): Promise<Run[]>;
  getRun(runId: string): Promise<Run>;
  getRunLogs(runId: string): Promise<Run>;
  toast(message: string, options?: Feedback): void;
  setToolbar(element: HTMLElement): void;
  navigate(path: string): void;
  readonly signal: AbortSignal;
  payload?: unknown;
}
export type Mount = (
  node: HTMLElement,
  context: SDK,
) => void | (() => void) | Promise<void | (() => void)>;
