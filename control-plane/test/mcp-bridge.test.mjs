import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
  '  ctx.events.on("core.run.updated", event => state.runs.push(event.payload));',
  '  ctx.events.on("core.approval.decided", event => state.decisions.push(event.payload));',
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
  const state = { approvals: [], runs: [], decisions: [] };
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
  const scoped = state.ctx.actions;
  assert.ok(
    scoped.catalog({ node_id: "local" }).some(({ id }) => id === fixture.id),
  );
  assert.equal(scoped.describe("bridge-proof.read").risk, "read");
  assert.doesNotThrow(() => scoped.validate("bridge-proof.read", {}));
  assert.throws(() => scoped.invoke({ fqn: "bridge-proof.write", input: {} }), {
    statusCode: 403,
  });
  const scheduled = scoped.invoke({
    fqn: "bridge-proof.read",
    input: {},
    trigger: "schedule",
  });
  const pending = scoped.invoke({
    fqn: "bridge-proof.confirm",
    input: {},
    trigger: "schedule",
    confirmed: true,
  });
  assert.equal(pending.status, "pending_approval");
  assert.equal(state.ctx.runs.reject(pending.run_id).status, "rejected");
  assert.equal(state.decisions.at(-1).status, "rejected");
  for (
    let attempts = 0;
    state.ctx.runs.get(scheduled.run_id).status !== "succeeded" &&
    attempts < 50;
    attempts++
  ) {
    await delay(10);
  }
  assert.equal(state.ctx.runs.get(scheduled.run_id).trigger, "schedule");
  assert.deepEqual(
    state.runs
      .filter((r) => r.run_id === scheduled.run_id)
      .map((r) => [r.status, r.actor, r.trigger]),
    [
      ["queued", "agent:plugin:bridge-proof", "schedule"],
      ["running", "agent:plugin:bridge-proof", "schedule"],
      ["succeeded", "agent:plugin:bridge-proof", "schedule"],
    ],
  );
  noWrite.dispose();
  assert.equal((await request("/catalog", noWrite.env.LOOM_TOKEN)).status, 401);
  assert.equal((await request("/catalog/reload", admin, {})).status, 200);
  assert.equal((await request("/catalog")).status, 401);
  assert.throws(() => scoped.catalog(), /unavailable/);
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

test("Loom Bot approval selections are temporary, exact, auditable and respect write scope", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "loom-policy-test-"));
  const plugin = join(directory, "loom-bot");
  await mkdir(plugin);
  const key = Symbol.for("loom.approval-policy.test");
  await writeFile(
    join(plugin, "plugin.yaml"),
    JSON.stringify({
      ...fixture,
      id: "loom-bot",
      provides: [],
      skills: [],
    }),
  );
  await writeFile(
    join(plugin, "host.mjs"),
    `
    export function apply(ctx) {
      globalThis[Symbol.for("loom.approval-policy.test")] = ctx;
      for(const id of ["allowed", "other", "locked"]) ctx.registerAction({
        id, name:id, description:id, risk:"confirm", supports_dry_run:true,
        ...(id === "locked" && { confirm_always: true }),
        input_schema:{type:"object"}, handler:()=>({ok:true,summary:"done"})
      });
    }
  `,
  );
  const profile = join(directory, "profile.yaml");
  await writeFile(
    profile,
    JSON.stringify({
      api_version: "hub-profile/v1",
      name: "policy-fixture",
      plugins: [{ id: "loom-bot", source: plugin }],
    }),
  );
  const external = "fixture_persistent_agent_token_123456";
  const app = createServer({
    data: join(directory, "data"),
    tools: join(root, "tools"),
    profile,
    mock: false,
    toolConfig: {},
    identities: [
      { token: admin, identity: { role: "human_admin", actor: "human:admin" } },
      {
        token: external,
        identity: {
          role: "agent",
          actor: "agent:plugin:loom-bot",
          allow_write: true,
          auto_approve_actions: ["loom-bot.allowed"],
        },
      },
    ],
  });
  t.after(async () => {
    await app.close();
    delete globalThis[key];
    await rm(directory, { recursive: true, force: true });
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const ctx = globalThis[key];
  assert.throws(
    () => ctx.createMcpBridge({ autoApproveActions: ["*"] }),
    /Invalid automatic/,
  );
  assert.throws(
    () =>
      ctx.createMcpBridge({
        autoApproveActions: Array(101).fill("loom-bot.allowed"),
      }),
    /Invalid automatic/,
  );
  const bridge = ctx.createMcpBridge({
    autoApproveActions: ["loom-bot.allowed", "loom-bot.locked"],
  });
  const noWrite = ctx.createMcpBridge({
    allowWrite: false,
    autoApproveActions: ["loom-bot.allowed"],
  });
  async function invoke(action, token, dry_run = false) {
    const response = await fetch(
      origin + "/api/v1/actions/loom-bot." + action + "/invoke",
      {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: JSON.stringify({ input: {}, dry_run, confirmed: true }),
      },
    );
    assert.equal(response.status, 202);
    return response.json();
  }
  const approved = await invoke("allowed", bridge.env.LOOM_TOKEN);
  assert.equal(approved.status, "queued");
  assert.equal(approved.actor, "agent:plugin:loom-bot");
  assert.equal(approved.approved_by, "policy:auto_approve");
  assert.equal(approved.decided_by, "policy:auto_approve");
  const locked = await invoke("locked", bridge.env.LOOM_TOKEN);
  assert.equal(locked.status, "pending_approval");
  assert.equal(locked.approved_by, null);
  assert.equal((await invoke("locked", admin)).status, "pending_approval");
  assert.equal(
    (await invoke("locked", bridge.env.LOOM_TOKEN, true)).status,
    "queued",
  );
  const catalog = await fetch(origin + "/api/v1/catalog", {
    headers: { authorization: "Bearer " + admin },
  }).then((response) => response.json());
  assert.equal(
    catalog
      .find((tool) => tool.id === "loom-bot")
      .actions.find((action) => action.id === "locked").confirm_always,
    true,
  );
  assert.equal(
    (await invoke("other", bridge.env.LOOM_TOKEN)).status,
    "pending_approval",
  );
  assert.equal((await invoke("allowed", external)).status, "pending_approval");
  assert.equal(
    (await invoke("allowed", noWrite.env.LOOM_TOKEN)).status,
    "pending_approval",
  );
  assert.equal(
    (await invoke("allowed", bridge.env.LOOM_TOKEN, true)).approved_by,
    null,
  );
  bridge.dispose();
  const unauthorized = await fetch(origin + "/api/v1/runs/" + approved.run_id, {
    headers: { authorization: "Bearer " + bridge.env.LOOM_TOKEN },
  });
  assert.equal(unauthorized.status, 401);
});
