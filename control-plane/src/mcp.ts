import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { errorBody } from "./client.js";
import type { Client } from "./client.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { JsonObject } from "./contracts.js";
import { tools } from "./protocol.js";
import type { ToolName } from "./protocol.js";
import { setTimeout as delay } from "node:timers/promises";
import { isObject } from "./contracts.js";

export async function invokeAndWait(
  client: Pick<Client, "call">,
  args: JsonObject,
) {
  const { wait_ms, ...body } = args;
  const waitMs = typeof wait_ms === "number" ? Math.min(wait_ms, 10000) : 10000;
  let run = await client.call("invoke_action", body);
  const deadline = performance.now() + waitMs;
  const expiration = AbortSignal.timeout(waitMs);
  let interval = 80;
  while (
    isObject(run) &&
    (run.status === "queued" || run.status === "running") &&
    typeof run.run_id === "string" &&
    performance.now() < deadline
  ) {
    await delay(Math.max(0, Math.min(interval, deadline - performance.now())));
    if (performance.now() >= deadline) break;
    try {
      run = await client.call("get_run", { run_id: run.run_id }, expiration);
    } catch (error) {
      if (expiration.aborted) return run;
      throw error;
    }
    interval = Math.min(300, interval * 2);
  }
  return run;
}

export async function serveMcp(client: Client) {
  const server = new McpServer({ name: "loom", version: "0.1.0" });
  for (const name of Object.keys(tools) as ToolName[]) {
    const { schema, description } = tools[name];
    server.registerTool(
      name,
      { description, inputSchema: schema },
      async (args: JsonObject): Promise<CallToolResult> => {
        try {
          const result =
            name === "invoke_action"
              ? await invokeAndWait(client, args)
              : await client.call(name, args);
          return { content: [{ type: "text", text: JSON.stringify(result) }] };
        } catch (error) {
          return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(errorBody(error)) }],
          };
        }
      },
    );
  }
  await server.connect(new StdioServerTransport());
}
