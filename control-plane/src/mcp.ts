import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { errorBody } from "./client.js";
import type { Client } from "./client.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { JsonObject } from "./contracts.js";
import { tools } from "./protocol.js";
import type { ToolName } from "./protocol.js";

export async function serveMcp(client: Client) {
  const server = new McpServer({ name: "nas-hub", version: "0.1.0" });
  for (const name of Object.keys(tools) as ToolName[]) {
    const { schema, description } = tools[name];
    server.registerTool(
      name,
      { description, inputSchema: schema },
      async (args: JsonObject): Promise<CallToolResult> => {
        try {
          const result = await client.call(name, args);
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
