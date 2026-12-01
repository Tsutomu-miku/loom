import { z } from "zod";
const nodeId = z.string().regex(/^[a-z][a-z0-9-]{1,48}$/);

const engineId = z.string().regex(/^[a-z][a-z0-9._-]{1,31}$/);
const label = z.string().max(400);
const tone = z.enum(["ok", "warn", "danger", "info", "neutral"]);
export const enginesList = z
  .array(
    z.object({
      id: engineId,
      pluginId: nodeId,
      name: label,
      description: z.string().max(2000).optional(),
      status: z.enum(["ready", "unconfigured", "unavailable", "error"]),
      statusDetail: label.optional(),
      defaultModel: label.optional(),
      supportsResume: z.boolean().optional(),
      supportsMcp: z.boolean().optional(),
    }),
  )
  .max(256);
export const modelList = z
  .array(
    z.object({
      id: label,
      name: label,
      provider: label.optional(),
      isDefault: z.boolean().optional(),
      efforts: z
        .array(z.object({ id: label, name: label }))
        .max(24)
        .optional(),
    }),
  )
  .max(1000);
export const engineResult = z.object({
  ok: z.boolean(),
  text: z.string().max(2_000_000),
  model: label.optional(),
  nativeSessionId: label.nullable().optional(),
  errorCode: label.optional(),
  errorMessage: label.optional(),
  tools: z
    .array(
      z.object({
        tool: label,
        action: label.optional(),
        status: label.optional(),
        runId: label.optional(),
      }),
    )
    .max(2000)
    .optional(),
});
export const busCall = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("engine.list_models"),
    req_id: z.uuid(),
    engine_id: engineId,
    refresh: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("engine.run"),
    req_id: z.uuid(),
    engine_id: engineId,
    prompt: z.string().max(2_000_000),
    model: label.optional(),
    reasoningEffort: label.optional(),
    nativeSessionId: label.nullable().optional(),
    sandbox: z.enum(["read-only", "workspace-write"]).optional(),
    mcp: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("summary.collect"),
    req_id: z.uuid(),
    locale: z.enum(["zh", "en"]),
    timeout_ms: z.number().int().min(1).max(8000),
  }),
]);
export const busResult = z.object({
  type: z.enum([
    "engine.list_models.result",
    "engine.run.result",
    "summary.collect.result",
  ]),
  req_id: z.uuid(),
  data: z.unknown().optional(),
  error: z.string().max(400).optional(),
});
export const cardsList = z
  .array(
    z.object({
      id: label,
      pluginId: nodeId,
      title: label,
      subtitle: label.optional(),
      route: label.optional(),
      status: tone,
      order: z.number().int().optional(),
      updatedAt: z.iso.datetime(),
      metrics: z
        .array(z.object({ label, value: label, tone: tone.optional() }))
        .max(6),
      items: z
        .array(
          z.object({
            label,
            detail: label.optional(),
            tone: tone.optional(),
            route: label.optional(),
          }),
        )
        .max(5)
        .optional(),
    }),
  )
  .max(256);

export const mcpHttp = z.object({
  req_id: z.uuid(),
  engine_req_id: z.uuid(),
  method: z.enum(["GET", "POST"]),
  path: z.string().max(2048),
  body: z.record(z.string(), z.unknown()).optional(),
});
export type McpHttpRequest = z.infer<typeof mcpHttp>;
export type McpRelay = (
  request: McpHttpRequest,
  signal: AbortSignal,
) => Promise<{ status: number; data: unknown }>;
export const mcpHttpResult = z.object({
  req_id: z.uuid(),
  status: z.number().int().min(200).max(599),
  data: z.unknown(),
});

export function permittedMcpPath(method: string, path: string) {
  if (!path.startsWith("/api/v1/")) return false;
  const pathname = path.split("?", 1)[0];
  if (method === "GET")
    return /^\/api\/v1\/(?:catalog|actions\/[a-z0-9-]+\.[a-z0-9_-]+|runs(?:\/run_[a-f0-9-]+)?)$/.test(
      pathname ?? "",
    );
  return (
    method === "POST" &&
    /^\/api\/v1\/actions\/[a-z0-9-]+\.[a-z0-9_-]+\/invoke$/.test(pathname ?? "")
  );
}
