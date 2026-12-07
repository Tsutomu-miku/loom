import { z } from "zod";
import { checkAction, isObject } from "../contracts.js";
import type { Action, Invocation, JsonObject } from "../contracts.js";
import type { Kernel } from "../kernel/kernel.js";
import type { Registry } from "../registry.js";
import { enginesList } from "./buses.js";
import type { EngineDescriptor } from "../kernel/types.js";

export const connectPath = "/api/v1/nodes/connect";
export const nodeId = z.string().regex(/^[a-z][a-z0-9-]{1,48}$/);
export const nodeToken = /^loom_node_[0-9a-f]{64}$/;
export const bodyBytes = 12 * 1024 * 1024;
// 12 MiB in Base64 occupies 16 MiB, before the JSON envelope.
export const messageBytes = 16 * 1024 * 1024 + 32 * 1024;
export const pluginPath = /^(?:[\w.-]+\/)*[\w.-]+$/;
export const safePluginPath = (path: string) =>
  path.length <= 512 &&
  pluginPath.test(path) &&
  !path.split("/").some((part) => part === "." || part === "..");
export const requestHeaders = [
  "content-type",
  "accept",
  "accept-language",
  "if-none-match",
] as const;
export const responseHeaders = [
  "content-type",
  "cache-control",
  "etag",
] as const;
export const headersFor = (
  input: Record<string, unknown>,
  names: readonly string[],
) =>
  Object.fromEntries(
    names.flatMap((name) => {
      const value = input[name];
      return typeof value === "string" &&
        value.length <= 4096 &&
        !/[\r\n]/.test(value)
        ? [[name, value]]
        : [];
    }),
  );

export type CatalogItem = ReturnType<Registry["catalog"]>[number];
type UiManifest = ReturnType<Kernel["uiManifest"]>;
export type NodeContract = Omit<Action, "execution"> & {
  fqn: string;
  package_revision: string;
  execution_type: "command" | "host";
  skills?: { path: string; text: string }[];
};
export interface Snapshot {
  catalog: CatalogItem[];
  contracts: NodeContract[];
  ui_manifest: UiManifest;
  engines?: EngineDescriptor[];
}
export const metadata = z.object({
  hostname: z.string().min(1).max(200),
  os: z.string().min(1).max(32),
  arch: z.string().min(1).max(32),
  version: z.string().min(1).max(32),
  terminal: z.boolean().optional(),
  streams: z
    .array(z.string().regex(/^[a-z][a-z0-9.-]{1,63}$/))
    .max(32)
    .optional(),
});
const fqn = z.string().regex(/^[a-z][a-z0-9-]{1,48}\.[a-z][a-z0-9_-]{1,48}$/);
const revision = z.string().regex(/^[0-9a-f]{64}$/);
const risk = z.enum(["read", "write", "confirm"]);
const text = z.string().max(2000);
const actionSummary = z.object({
  id: z.string().max(49),
  fqn,
  risk,
  confirm_always: z.boolean().optional(),
  name: text,
  description: text,
});
const tool = z.object({
  id: nodeId,
  name: text,
  version: text.optional(),
  kind: z.enum(["script", "service", "adapter"]).optional(),
  description: text.optional(),
  tags: z.array(text).max(128),
  status: z.literal("loaded"),
  errors: z.array(text).max(32),
  health: text,
  skills: z.array(text).max(64).optional(),
  ui: z
    .object({
      mode: z.enum(["none", "link", "embed"]),
      url: text.optional(),
      label: text.optional(),
    })
    .optional(),
  actions: z.array(actionSummary).max(256),
});
const contract = z.object({
  id: z.string().max(49),
  name: text,
  description: text,
  risk,
  confirm_always: z.boolean().optional(),
  fqn,
  package_revision: revision,
  execution_type: z.enum(["command", "host"]),
  supports_dry_run: z.boolean().optional(),
  timeout_seconds: z.number().int().min(1).max(3600).optional(),
  concurrency_key: text.optional(),
  concurrency_policy: z.enum(["queue", "reject"]).optional(),
  input_schema: z.record(z.string(), z.unknown()).optional(),
  output_schema: z.record(z.string(), z.unknown()).optional(),
  examples: z.array(z.unknown()).max(64).optional(),
  skills: z
    .array(z.object({ path: text, text: z.string().max(128 * 1024) }))
    .max(64)
    .optional(),
});
const slot = z.looseObject({
  slot: z.enum([
    "sidebar.nav",
    "page",
    "command",
    "topbar.widget",
    "result.renderer",
    "inspector.section",
  ]),
  id: text,
  label: text,
  route: text.optional(),
  export: text.optional(),
});
const manifest = z.object({
  profile: z.object({ name: text, title: text }),
  revision: text,
  error: text.optional(),
  packs: z
    .array(
      z.looseObject({
        id: nodeId,
        name: text,
        enabled: z.boolean(),
        plugins: z.array(nodeId).max(128),
      }),
    )
    .max(128),
  plugins: z
    .array(
      z.looseObject({
        id: nodeId,
        name: text,
        builtin: z.boolean().optional(),
        ui: z.object({
          mode: z.enum(["module", "link", "embed", "none"]),
          slots: z.array(slot).max(128),
          entry_url: text.optional(),
          style_urls: z.array(text).max(16).optional(),
          style_target: z.literal("auto").optional(),
          url: text.optional(),
        }),
      }),
    )
    .max(256),
});
const snapshot = z.object({
  catalog: z.array(tool).max(256),
  contracts: z.array(contract).max(2048),
  ui_manifest: manifest,
  engines: enginesList.optional(),
});

export function readSnapshot(frame: JsonObject): Snapshot {
  const parsed = snapshot.parse(frame);
  const contracts = new Map<string, NodeContract>();
  for (const item of parsed.contracts) {
    const { fqn, package_revision, execution_type, skills, ...definition } =
      item;
    if (contracts.has(fqn)) throw Error("Duplicate node action");
    checkAction({ ...definition, execution: { type: "host" } });
    contracts.set(fqn, {
      ...definition,
      fqn,
      package_revision,
      execution_type,
      skills,
    });
  }
  const ids = new Set<string>();
  const seen = new Set<string>();
  for (const entry of parsed.catalog) {
    if (ids.has(entry.id)) throw Error("Duplicate node tool");
    ids.add(entry.id);
    for (const action of entry.actions) {
      const registered = contracts.get(action.fqn);
      if (
        action.fqn !== entry.id + "." + action.id ||
        seen.has(action.fqn) ||
        registered?.id !== action.id ||
        registered.risk !== action.risk ||
        Boolean(registered.confirm_always) !== Boolean(action.confirm_always)
      )
        throw Error("Node catalog does not match action contracts");
      seen.add(action.fqn);
    }
  }
  if (seen.size !== contracts.size)
    throw Error("Unlisted node action contract");
  return {
    contracts: [...contracts.values()],
    catalog: parsed.catalog.map((row) => ({
      ...row,
      version: row.version,
      kind: row.kind,
      description: row.description,
      skills: row.skills,
      ui: row.ui,
    })),
    ui_manifest: parsed.ui_manifest as unknown as UiManifest,
    engines: parsed.engines,
  };
}

export function parseFrame(raw: string): JsonObject {
  const frame: unknown = JSON.parse(raw);
  if (!isObject(frame) || typeof frame.type !== "string")
    throw Error("Invalid node frame");
  return frame;
}

export const requestId = z.string().uuid();
export const runId = z.string().regex(/^run_[a-f0-9-]{36}$/);
export const actionResult = z.object({
  type: z.literal("action.result"),
  req_id: requestId,
  run_id: runId,
  status: z.enum(["succeeded", "failed", "timed_out"]),
  result: z.unknown(),
});
export const actionLog = z.object({
  run_id: runId,
  stream: z.enum(["stdout", "stderr"]),
  message: z.string().max(32768),
});
export const httpResponse = z.object({
  type: z.literal("http.response"),
  req_id: requestId,
  status: z.number().int().min(200).max(599),
  headers: z.record(z.string(), z.string()),
  body_base64: z.string().max(Math.ceil(bodyBytes / 3) * 4),
});
export const httpRequestFields = z.object({
  kind: z.enum(["ui", "api"]),
  plugin_id: nodeId,
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]),
  path: z.string().refine(safePluginPath),
  query: z.string().max(8192),
  headers: z.record(z.string(), z.string()),
  body_base64: z
    .string()
    .max(Math.ceil(bodyBytes / 3) * 4)
    .optional(),
});
export const httpRequest = httpRequestFields.extend({
  type: z.literal("http.proxy"),
  req_id: requestId,
});
export type HttpRequest = z.infer<typeof httpRequest>;
export type EdgeAction = {
  type: "action.invoke";
  req_id: string;
  fqn: string;
  package_revision: string;
} & Pick<
  Invocation,
  "run_id" | "dry_run" | "actor" | "trigger" | "reason" | "input"
>;
export const actionRequest = z.object({
  type: z.literal("action.invoke"),
  req_id: requestId,
  fqn,
  package_revision: revision,
  run_id: runId,
  dry_run: z.boolean(),
  actor: z.string().max(100),
  trigger: z.enum(["human", "agent"]),
  reason: z.string().max(500).optional(),
  input: z.record(z.string(), z.unknown()),
});
