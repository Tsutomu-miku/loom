import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "../dist/api.js";
import { invokeAndWait } from "../dist/mcp.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const admin = "fixture_bridge_admin_1234567890";
const fixture = {
  api_version: "hub-plugin/v1",
  id: "bridge-proof",
  name: "Bridge fixture",
  version: "1.0.0",
  description: "Test local plugin credentials",
  tags: ["fixture"],
  provides: ["memory"],
  config_schema: {
    type: "object",
    additionalProperties: false,
    properties: { injectMemoryContext: { type: "boolean" } },
  },
  host: { entry: "host.mjs" },
  skills: ["guide.md"],
};
const host = [
  "export function apply(ctx) {",
  '  const state = globalThis[Symbol.for("loom.bridge.test")];',
  "  state.ctx = ctx;",
  '  ctx.provideService("memory", { readCore: async () => ({user:"fixture", memory:"", updatedAt:""}) });',
  '  ctx.events.on("core.approval.requested", event => state.approvals.push(event.payload));',
  '  for (const risk of ["read", "write", "confirm"]) {',
  '    ctx.registerAction({id:risk,name:risk,description:risk,risk,input_schema:{type:"object",properties:{}},',
  "      handler(_invocation, {log}) {",
  "        const value = state.secret;",
  "        log(value);",
  '        return {ok:true,summary:"fixture result",data:{value}};',
  "      },",
  "    });",
  "  }",
  "}",
].join("\n");

test("local MCP agent observes scopes, approval, safe output and plugin disposal", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "loom-bridge-test-"));
  const plugin = join(directory, "bridge-proof");
  await mkdir(plugin);
  await writeFile(join(plugin, "plugin.yaml"), JSON.stringify(fixture));
  await writeFile(join(plugin, "host.mjs"), host);
  const guide = "# Fixture guide\n\nUse the read action to inspect its result.";
  await writeFile(join(plugin, "guide.md"), guide);
  const profile = join(directory, "profile.yaml");
  await writeFile(
    profile,
    JSON.stringify({
      api_version: "hub-profile/v1",
      name: "bridge-fixture",
      plugins: [
        {
          id: fixture.id,
          source: plugin,
          config: { injectMemoryContext: true },
        },
      ],
    }),
  );
  const key = Symbol.for("loom.bridge.test");
  const state = { approvals: [] };
  globalThis[key] = state;
  const app = createServer({
    data: join(directory, "data"),
    tools: join(root, "tools"),
    profile,
    mock: false,
    toolConfig: {},
    identities: [
      { token: admin, identity: { role: "human_admin", actor: "human:admin" } },
    ],
  });
  t.after(async () => {
    await app.close();
    delete globalThis[key];
    await rm(directory, { recursive: true, force: true });
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const bridge = state.ctx.createMcpBridge({
    tags: ["fixture"],
    tools: [fixture.id],
  });
  const noWrite = state.ctx.createMcpBridge({ allowWrite: false });
  state.secret = bridge.env.LOOM_TOKEN;
  assert.equal(
    bridge.env.LOOM_API_URL,
    "http://127.0.0.1:" + app.server.address().port,
  );
  assert.equal(
    (await state.ctx.getService("memory").readCore()).user,
    "fixture",
  );
  const request = (path, token = bridge.env.LOOM_TOKEN, body) =>
    fetch(bridge.env.LOOM_API_URL + "/api/v1" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  assert.equal(
    (
      await request(
        "/actions/bridge-proof.write/invoke",
        noWrite.env.LOOM_TOKEN,
        {},
      )
    ).status,
    403,
  );
  assert.equal(
    (await request("/actions/bridge-proof.read", noWrite.env.LOOM_TOKEN))
      .status,
    200,
  );
  assert.equal(
    (
      await request("/actions/bridge-proof.read/invoke", undefined, {
        wait_ms: 0,
      })
    ).status,
    422,
  );
  const tools = await (await request("/catalog")).json();
  assert.deepEqual(
    tools.map((item) => item.id),
    [fixture.id],
  );
  assert.deepEqual(tools[0].skills, ["guide.md"]);
  const describe = await request("/actions/bridge-proof.read");
  assert.deepEqual((await describe.json()).skills, [
    { path: "guide.md", text: guide },
  ]);

  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: bridge.command,
    args: bridge.args,
    env: bridge.env,
  });
  await client.connect(transport);
  const call = async (action, args = {}) => {
    const result = await client.callTool({
      name: "invoke_action",
      arguments: { fqn: fixture.id + "." + action, ...args },
    });
    assert.notEqual(result.isError, true);
    return JSON.parse(result.content[0].text);
  };
  try {
    const written = await call("write");
    assert.equal(written.status, "succeeded");
    assert.equal(written.actor, "agent:plugin:bridge-proof");
    assert.equal(written.result.data.value, "[REDACTED]");
    const logs = await (
      await request("/runs/" + written.run_id + "?logs=true")
    ).text();
    assert.equal(logs.includes(state.secret), false);
    const pending = await call("confirm", { confirmed: true });
    assert.equal(pending.status, "pending_approval");
    assert.equal(pending.approved_by, null);
    assert.equal(state.approvals[0].run_id, pending.run_id);
  } finally {
    await client.close();
  }
  noWrite.dispose();
  assert.equal((await request("/catalog", noWrite.env.LOOM_TOKEN)).status, 401);
  assert.equal((await request("/catalog/reload", admin, {})).status, 200);
  assert.equal((await request("/catalog")).status, 401);
});

test("MCP wait control stays local and never polls approval or zero-wait calls", async () => {
  const seen = [];
  const client = {
    call: async (tool, args) => {
      seen.push({ tool, args });
      return {
        run_id: "fixture",
        status: args.confirmed ? "pending_approval" : "queued",
      };
    },
  };
  assert.equal(
    (await invokeAndWait(client, { fqn: "fixture.confirm", confirmed: true }))
      .status,
    "pending_approval",
  );
  assert.equal(
    (await invokeAndWait(client, { fqn: "fixture.read", wait_ms: 0 })).status,
    "queued",
  );
  assert.deepEqual(seen, [
    {
      tool: "invoke_action",
      args: { fqn: "fixture.confirm", confirmed: true },
    },
    { tool: "invoke_action", args: { fqn: "fixture.read" } },
  ]);
});
