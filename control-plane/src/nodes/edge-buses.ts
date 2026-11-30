import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fastify from "fastify";
import type { z } from "zod";
import type { Hub } from "../hub.js";
import type { busCall, McpRelay } from "./buses.js";
import { mcpHttp, permittedMcpPath } from "./buses.js";
import { randomUUID } from "node:crypto";

async function startBridge(
  engineReqId: string,
  relay: McpRelay,
  signal: AbortSignal,
) {
  const token = randomBytes(32).toString("hex");
  const app = fastify({ bodyLimit: 256 * 1024, logger: false });
  app.all("/*", async (request, reply) => {
    const authorization = Buffer.from(request.headers.authorization ?? "");
    const expected = Buffer.from("Bearer " + token);
    if (
      signal.aborted ||
      authorization.length !== expected.length ||
      !timingSafeEqual(authorization, expected)
    )
      return reply.code(401).send({ error: "node_mcp_unauthorized" });
    if (!permittedMcpPath(request.method, request.url))
      return reply.code(403).send({ error: "node_mcp_path_denied" });
    const frame = mcpHttp.parse({
      req_id: randomUUID(),
      engine_req_id: engineReqId,
      path: request.url,
      method: request.method,
      body: request.body,
    });
    const response = await relay(frame, signal);
    return reply.code(response.status).send(response.data);
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const close = () => {
    app.server.closeAllConnections();
    void app.close();
  };
  signal.addEventListener("abort", close, { once: true });
  if (signal.aborted) close();
  return {
    command: process.execPath,
    args: [fileURLToPath(new URL("../cli.js", import.meta.url)), "mcp"],
    env: { LOOM_API_URL: origin, LOOM_TOKEN: token },
    dispose: () => {
      signal.removeEventListener("abort", close);
      close();
    },
  };
}

export async function executeBus(
  hub: Hub,
  command: z.infer<typeof busCall>,
  data: string,
  signal: AbortSignal,
  relay: McpRelay,
) {
  const { engines, summaries } = hub.kernel.localBuses();
  if (command.type === "engine.list_models")
    return engines.listModels(command.engine_id, {
      refresh: command.refresh,
      signal,
    });
  if (command.type === "summary.collect")
    return summaries.collect({
      locale: command.locale,
      timeoutMs: command.timeout_ms,
      signal,
    });
  const {
    engine_id,
    prompt,
    model,
    reasoningEffort,
    nativeSessionId,
    sandbox,
  } = command;
  const workdir = await mkdtemp(join(data, "remote-engine-"));
  let bridge: Awaited<ReturnType<typeof startBridge>> | undefined;
  try {
    signal.throwIfAborted();
    if (command.mcp) bridge = await startBridge(command.req_id, relay, signal);
    return await engines.run(engine_id, {
      prompt,
      workdir,
      model,
      reasoningEffort,
      nativeSessionId,
      sandbox,
      mcpBridge: bridge,
      signal,
    });
  } finally {
    bridge?.dispose();
    await rm(workdir, { recursive: true, force: true });
  }
}
