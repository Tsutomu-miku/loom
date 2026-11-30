import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { WebSocket } from "ws";
import { createServer } from "../dist/api.js";
import { Store } from "../dist/store.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const tools = fileURLToPath(new URL("./fixtures/tools", import.meta.url));
const admin = "phase-1-fixture-admin-bearer";
const agent = "phase-1-fixture-restricted-agent";
const identities = [
  { token: admin, identity: { actor: "human:admin", role: "human_admin" } },
  {
    token: agent,
    identity: {
      actor: "agent:test",
      role: "agent",
      allow_write: false,
      tags: ["fixture"],
    },
  },
];

async function profile(directory, include) {
  await mkdir(directory, { recursive: true });
  const sources = [];
  for (const id of include) {
    const path = join(directory, id);
    await mkdir(join(path, "ui"), { recursive: true });
    await writeFile(
      join(path, "plugin.yaml"),
      JSON.stringify({
        api_version: "hub-plugin/v1",
        id,
        name: id,
        version: "1.0.0",
        description: "Device integration fixture",
        tags: [id === "private-plugin" ? "private" : "fixture"],
        host: { entry: "./host.mjs" },
        ui: {
          mode: "module",
          dir: "ui",
          entry: "entry.js",
          slots: [
            {
              slot: "page",
              id: id + ".page",
              label: "Fixture",
              route: "/p/" + id,
            },
          ],
        },
      }),
    );
    await writeFile(
      join(path, "ui", "entry.js"),
      "export function mount(node) { node.textContent = 'edge fixture'; }",
    );
    await writeFile(
      join(path, "host.mjs"),
      `
    import { setTimeout as delay } from "node:timers/promises";
    export function apply(ctx) {
      ctx.registerEngine({
        id: ctx.pluginId + "-engine", name: "Fixture engine",
        getStatus: () => ({ status: "ready" }),
        listModels: async () => [{ id: "fixture-model", name: "Fixture model" }],
        async run(request) {
          if (request.prompt === "cancel") await delay(3000, undefined, { signal: request.signal });
          if (!request.mcpBridge) return { ok: true, text: "remote reply" };
          const { LOOM_API_URL, LOOM_TOKEN } = request.mcpBridge.env;
          const options = { headers: { authorization: "Bearer " + LOOM_TOKEN } };
          const allowed = await fetch(LOOM_API_URL + "/api/v1/catalog", options);
          const denied = await fetch(LOOM_API_URL + "/api/v1/nodes", options);
          return { ok: true, text: [allowed.status, denied.status, /^[a-f0-9]{64}$/.test(LOOM_TOKEN)].join(":") };
        },
      });
      ctx.registerSummary({
        id: "fixture-summary",
        collect: () => ({ title: ctx.pluginId, route: "/p/" + ctx.pluginId, status: "ok", metrics: [], updatedAt: new Date().toISOString() }),
      });
      ctx.registerRoute({ method: "GET", path: "/buses", async handler({ query }) {
        const bridge = query.mcp ? ctx.createMcpBridge({ allowWrite: false, tools: ["local-demo"] }) : undefined;
        const signal = AbortSignal.timeout(query.cancel ? 300 : 8000);
        try {
          return { body: {
            engines: ctx.engines.list(),
            summaries: await ctx.summaries.collect(),
            models: query.engine ? await ctx.engines.listModels(query.engine) : [],
            result: query.engine ? await ctx.engines.run(query.engine, {
              prompt: query.cancel ? "cancel" : "ping", workdir: ctx.dataDir, signal, mcpBridge: bridge,
            }) : undefined,
          } };
        } finally { bridge?.dispose(); }
      } });
      for (const risk of ["read", "write", "confirm"]) ctx.registerAction({
        id: risk + "_demo", name: risk, description: risk, risk, timeout_seconds: 14,
        input_schema: { type: "object", properties: { hold: { type: "integer", minimum: 0 }, secret: { type: "string", "x-secret": true } }, additionalProperties: false },
        async handler({ input }, { log, signal }) {
          log("started" + (input.secret ? ": " + input.secret : ""));
          await delay(input.hold || 5, undefined, { signal });
          log("finished");
          return { ok: true, summary: "fixture complete", data: { endpoint: ctx.config.marker || "fixture" } };
        },
      });
      ctx.registerRoute({ method: "POST", path: "/echo", handler({ headers, query, body }) {
        return { body: { authPresent: !!headers.authorization, cookiesPresent: !!headers.cookie,
          forwarded: !!headers["x-forwarded-for"], accept: headers.accept, query, body } };
      } });
      ctx.registerRoute({ method: "GET", path: "/file", handler() {
        return { raw: Buffer.from([0, 1, 255]), contentType: "application/octet-stream", headers: { "Set-Cookie": "injected=1" } };
      } });
      ctx.registerRoute({ method: "GET", path: "/events", handler() {
        return { body: ctx.kv.get("seen") || [] };
      } });
      for (const topic of ["core.node.online", "core.node.offline"]) ctx.events.on(topic, event =>
        ctx.kv.set("seen", [...(ctx.kv.get("seen") || []), event]));
    }
    `,
    );
    sources.push({ id, source: path, enabled: true });
  }
  const file = join(directory, "profile.yaml");
  await writeFile(
    file,
    JSON.stringify({
      api_version: "hub-profile/v1",
      name: "fixture",
      plugins: sources,
    }),
  );
  return file;
}

async function until(probe, message, timeout = 10000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const result = await probe();
    if (result) return result;
    await delay(80);
  }
  assert.fail(message);
}

function upgrade(origin, token, suffix = "") {
  return new Promise((resolve, reject) => {
    const url =
      origin.replace(/^http/, "ws") + "/api/v1/nodes/connect" + suffix;
    const socket = new WebSocket(url, {
      headers: { authorization: "Bearer " + token },
    });
    socket.on("error", reject);
    socket.on("unexpected-response", (_request, response) => {
      response.resume();
      socket.removeListener("error", reject);
      socket.on("error", () => {});
      socket.terminate();
      resolve(response.statusCode);
    });
    socket.on("open", () => {
      socket.terminate();
      resolve(101);
    });
  });
}

test("SQLite v2 migrates to v3 without replacing run history or plugin state", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "loom-node-migration-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = new Store(dir, identities);
  const run = {
    run_id: "run_00000000-0000-4000-8000-000000000000",
    action: "fixture.read_demo",
    tool_id: "fixture",
    status: "succeeded",
    actor: "human:admin",
    risk: "read",
    dry_run: false,
    created_at: new Date().toISOString(),
    started_at: null,
    finished_at: null,
    approved_by: null,
    decided_by: null,
    input: {},
  };
  first.create({}, run);
  first.scopedKv("fixture").set("key", { intact: true });
  first.close();
  const db = new DatabaseSync(join(dir, "db", "runs.sqlite"));
  db.exec("DROP TABLE nodes; PRAGMA user_version = 2");
  db.close();
  const upgraded = new Store(dir, identities);
  try {
    assert.deepEqual(upgraded.get(run.run_id), run);
    assert.deepEqual(upgraded.scopedKv("fixture").get("key"), { intact: true });
    assert.deepEqual(upgraded.nodes.list(), []);
    const checked = new DatabaseSync(join(dir, "db", "runs.sqlite"), {
      readOnly: true,
    });
    try {
      assert.equal(
        checked.prepare("PRAGMA user_version").get().user_version,
        3,
      );
    } finally {
      checked.close();
    }
  } finally {
    upgraded.close();
  }
});

test("hub and loom node share routing, approvals, log audit and bounded plugin paths", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "loom-nodes-"));
  const centerData = join(dir, "hub-data");
  const edgeData = join(dir, "edge-data");
  const centerProfile = await profile(join(dir, "hub-profile"), [
    "local-demo",
    "shared-demo",
  ]);
  const edgeProfile = await profile(join(dir, "edge-profile"), [
    "edge-demo",
    "shared-demo",
    "private-plugin",
  ]);
  const app = createServer({
    data: centerData,
    tools,
    profile: centerProfile,
    identities,
    toolConfig: {},
    host: "127.0.0.1",
    port: 0,
    mock: true,
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const send = (path, { method, token = admin, body, headers } = {}) =>
    fetch(origin + "/api/v1" + path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        ...(token && { authorization: "Bearer " + token }),
        ...(body !== undefined && { "content-type": "application/json" }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
  const api = async (path, params) => {
    const response = await send(path, params);
    assert.ok(
      response.ok,
      path +
        " HTTP " +
        response.status +
        " " +
        (response.ok ? "" : await response.text()),
    );
    return response.json();
  };
  let child;
  async function stop() {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await exited;
  }
  t.after(async () => {
    await stop();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  assert.deepEqual(
    (await api("/nodes")).map(({ id }) => id),
    ["local"],
  );
  assert.equal((await send("/nodes", { token: agent })).status, 403);
  assert.equal(
    (await send("/nodes", { body: { id: "local", name: "Reserved" } })).status,
    422,
  );
  const node = await api("/nodes", {
    body: { id: "edge-one", name: "Edge 1", tags: ["test"] },
  });
  assert.match(node.token, /^loom_node_[a-f0-9]{64}$/);
  assert.doesNotMatch(
    JSON.stringify(await api("/nodes")),
    /loom_node_|token_hash/,
  );
  const records = new DatabaseSync(join(centerData, "db", "runs.sqlite"), {
    readOnly: true,
  });
  try {
    const saved = records.prepare("SELECT token_hash FROM nodes").get();
    assert.equal(
      saved.token_hash,
      createHash("sha256").update(node.token).digest("hex"),
    );
  } finally {
    records.close();
  }
  assert.equal(await upgrade(origin, "loom_node_" + "a".repeat(64)), 401);
  assert.equal(await upgrade(origin, node.token, "?test=1"), 401);
  assert.equal((await send("/catalog?node_id=edge-one")).status, 503);
  assert.equal(
    (await send("/actions/edge-demo.read_demo?node_id=edge-one")).status,
    503,
  );

  const tokenFile = join(dir, "node.token");
  await writeFile(tokenFile, node.token, { mode: 0o600 });
  let stderr = "";
  child = spawn(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      cli,
      "node",
      "--hub",
      origin,
      "--token-file",
      tokenFile,
      "--data-dir",
      edgeData,
      "--profile",
      edgeProfile,
      "--tools-dir",
      tools,
    ],
    {
      env: { ...process.env, LOOM_MOCK: "1" },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const online = () =>
    until(
      async () =>
        (await api("/nodes")).find(
          (row) => row.id === "edge-one" && row.status === "online",
        ),
      "loom node did not come online",
    );
  await online();
  assert.equal((await send("/nodes/manifests", { token: agent })).status, 403);
  assert.deepEqual(
    (await api("/nodes/manifests")).map((node) => node.node_id),
    ["edge-one"],
  );
  const secureTicket = await send("/nodes/manifests", {
    headers: { "x-forwarded-proto": "https" },
  });
  assert.match(secureTicket.headers.get("set-cookie"), /; Secure/);
  assert.doesNotMatch(
    (await send("/nodes/manifests")).headers.get("set-cookie"),
    /; Secure/,
  );
  const temporaryToken = "loom_mcp_" + "b".repeat(64);
  app.hub.store.registerEphemeralToken(temporaryToken, {
    actor: "agent:test:mcp",
  });
  assert.equal((await send("/catalog", { token: temporaryToken })).status, 200);
  for (const name of ["x-forwarded-for", "forwarded"]) {
    assert.equal(
      (
        await send("/catalog", {
          token: temporaryToken,
          headers: { [name]: "127.0.0.1" },
        })
      ).status,
      401,
    );
  }
  const bus = await api(
    "/p/local-demo/buses?engine=edge-one:edge-demo-engine&mcp=1",
  );
  assert.ok(
    bus.engines.some((engine) => engine.id === "edge-one:edge-demo-engine"),
  );
  assert.equal(bus.models[0].id, "fixture-model");
  assert.equal(bus.result.text, "200:403:true");
  assert.ok(
    bus.summaries.some(
      (card) =>
        card.nodeId === "edge-one" && card.route === "/n/edge-one/p/edge-demo",
    ),
  );
  const cancelled = await api(
    "/p/local-demo/buses?engine=edge-one:edge-demo-engine&cancel=1",
  );
  assert.equal(cancelled.result.errorCode, "engine_cancelled");

  const managed = join(dir, "managed-repo");
  await profile(managed, ["managed-demo"]);
  const managedSource = join(managed, "managed-demo");
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-C",
        managedSource,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        ...args,
      ],
      { stdio: "ignore" },
    );
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "-m", "Add management fixture");
  const manage = "/nodes/edge-one";
  assert.equal((await send(manage + "/plugins", { token: agent })).status, 403);
  assert.equal(
    (await api(manage + "/sources/inspect", { body: { input: managedSource } }))
      .items[0].id,
    "managed-demo",
  );
  await api(manage + "/sources/install", { body: { input: managedSource } });
  const showManaged = async () =>
    (await api("/catalog?node_id=edge-one")).some(
      (tool) => tool.id === "managed-demo",
    );
  assert.ok(
    await showManaged(),
    "Install refreshes the remote catalog before responding",
  );
  await api(manage + "/plugins/managed-demo/toggle", {
    body: { enabled: false },
  });
  assert.equal(await showManaged(), false);
  await api(manage + "/plugins/managed-demo/toggle", {
    body: { enabled: true },
  });
  assert.ok(await showManaged());
  const rejectedUpdate = await send(manage + "/plugins/managed-demo/update", {
    body: {},
  });
  assert.equal(rejectedUpdate.status, 422);
  assert.deepEqual((await rejectedUpdate.json()).details, ["invalid_source"]);
  await api(manage + "/plugins/reload", { body: {} });
  await api(manage + "/plugins/managed-demo", { method: "DELETE" });
  assert.equal(await showManaged(), false);
  const renamed = await api("/nodes/edge-one", {
    method: "PATCH",
    body: { name: "Edge 1 renamed" },
  });
  assert.equal(renamed.name, "Edge 1 renamed");
  assert.equal(renamed.status, "online");
  assert.deepEqual(renamed.tags, ["test"]);
  const remoteIds = (await api("/catalog?node_id=edge-one")).map(
    (row) => row.id,
  );
  for (const name of ["edge-demo", "shared-demo", "private-plugin"])
    assert.ok(remoteIds.includes(name), remoteIds.join(", "));
  assert.ok((await api("/catalog")).some((row) => row.node_id === "local"));
  assert.ok(
    !(await api("/catalog", { token: agent })).some(
      (row) => row.id === "private-plugin",
    ),
  );
  assert.equal((await api("/actions/edge-demo.read_demo")).node_id, "edge-one");
  assert.equal(
    (await send("/actions/private-plugin.read_demo", { token: agent })).status,
    404,
  );
  const ambiguous = await send("/actions/shared-demo.read_demo?node_id=");
  assert.equal(ambiguous.status, 422);
  const conflict = await send("/actions/shared-demo.read_demo");
  assert.equal(conflict.status, 409);
  assert.deepEqual((await conflict.json()).nodes, ["local", "edge-one"]);
  const invoke = (fqn, extras = {}, token = admin) =>
    api("/actions/" + fqn + "/invoke", { body: extras, token });
  const waitRun = (id, status) =>
    until(async () => {
      const run = await api("/runs/" + id + "?logs=true");
      return run.status === status && run;
    }, "Run did not reach " + status);
  const explicit = await invoke("shared-demo.read_demo", {
    node_id: "edge-one",
  });
  assert.equal(
    (await waitRun(explicit.run_id, "succeeded")).node_id,
    "edge-one",
  );
  assert.equal(
    (
      await send("/actions/edge-demo.write_demo/invoke", {
        token: agent,
        body: {},
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await send("/actions/edge-demo.read_demo/invoke", {
        body: { input: { hold: "bad" } },
      })
    ).status,
    422,
  );

  const confirmation = await invoke(
    "edge-demo.confirm_demo",
    { confirmed: true, input: { hold: 1600, secret: node.token } },
    agent,
  );
  assert.equal(confirmation.status, "pending_approval");
  assert.equal(
    (await api("/runs/" + confirmation.run_id + "?logs=true")).logs.length,
    0,
  );
  await api("/approvals/" + confirmation.run_id + "/approve", { body: {} });
  const stream = await send("/runs/" + confirmation.run_id + "/logs");
  const reader = stream.body.getReader();
  const collect = async () => {
    let text = "";
    while (!text.includes("started")) {
      const part = await reader.read();
      assert.equal(part.done, false);
      text += new TextDecoder().decode(part.value);
    }
    return text;
  };
  const firstLog = await collect();
  assert.match(firstLog, /event: log/);
  assert.doesNotMatch(firstLog, /loom_node_/);
  await reader.cancel();
  assert.equal(
    (await waitRun(confirmation.run_id, "succeeded")).approved_by,
    "human:admin",
  );

  const manifestResponse = await send("/nodes/edge-one/ui/manifest");
  assert.equal(manifestResponse.status, 200);
  const ticket = manifestResponse.headers.get("set-cookie").split(";")[0];
  const manifest = await manifestResponse.json();
  assert.ok(manifest.plugins.some((row) => row.id === "edge-demo"));
  const asset = "/nodes/edge-one/p/edge-demo/ui/entry.js";
  assert.equal((await send(asset, { token: "" })).status, 401);
  assert.match(
    await (
      await send(asset, { token: "", headers: { cookie: ticket } })
    ).text(),
    /edge fixture/,
  );
  const echo = await api("/nodes/edge-one/p/edge-demo/echo?k=v", {
    body: { hello: "world" },
    headers: {
      cookie: ticket,
      "x-forwarded-for": "example",
      accept: "application/json",
    },
  });
  assert.deepEqual(echo, {
    authPresent: false,
    cookiesPresent: false,
    forwarded: false,
    accept: "application/json",
    query: { k: "v" },
    body: { hello: "world" },
  });
  assert.equal(
    (
      await send("/nodes/edge-one/p/edge-demo/echo", {
        token: "",
        body: {},
        headers: { cookie: ticket },
      })
    ).status,
    401,
  );
  assert.equal(
    (await send("/nodes/edge-one/p/edge-demo/ui/%252e%252e/secret")).status,
    404,
  );
  const bytes = await send("/nodes/edge-one/p/edge-demo/file");
  assert.deepEqual(
    Buffer.from(await bytes.arrayBuffer()),
    Buffer.from([0, 1, 255]),
  );
  assert.equal(bytes.headers.get("set-cookie"), null);
  assert.equal(bytes.headers.get("x-content-type-options"), "nosniff");
  assert.ok(Array.isArray(await api("/nodes/local/p/local-demo/events")));

  const mcp = new Client({ name: "device-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, "mcp"],
    env: { ...process.env, LOOM_API_URL: origin, LOOM_TOKEN: agent },
  });
  await mcp.connect(transport);
  try {
    const reply = await mcp.callTool({
      name: "invoke_action",
      arguments: { fqn: "edge-demo.read_demo", node_id: "edge-one" },
    });
    const run = JSON.parse(reply.content[0].text);
    assert.equal(run.status, "succeeded");
    assert.equal(run.node_id, "edge-one");
  } finally {
    await mcp.close();
  }

  const blocked = await invoke("edge-demo.read_demo", {
    input: { hold: 11000 },
  });
  await waitRun(blocked.run_id, "running");
  app.hub.nodes.connected("edge-one").link.close();
  assert.equal(
    (await waitRun(blocked.run_id, "failed")).result.summary,
    "node_disconnected",
  );
  await online();
  const interrupted = await invoke("edge-demo.read_demo", {
    input: { hold: 11000 },
  });
  await waitRun(interrupted.run_id, "running");
  await stop();
  assert.equal(
    (await waitRun(interrupted.run_id, "failed")).result.summary,
    "node_disconnected",
  );
  const events = await until(async () => {
    const rows = await api("/p/local-demo/events");
    return rows.some((row) => row.type === "core.node.offline") && rows;
  }, "The offline event was not delivered");
  assert.ok(
    events.filter((row) => row.type === "core.node.online").length >= 2,
  );
  assert.doesNotMatch(stderr, /loom_node_/);
  assert.equal((await send("/nodes/edge-one/ui/manifest")).status, 503);
  const rotated = await api("/nodes/edge-one/rotate-token", { body: {} });
  assert.notEqual(rotated.token, node.token);
  assert.equal(await upgrade(origin, node.token), 401);
  await api("/nodes/edge-one", { method: "DELETE" });
  assert.equal(await upgrade(origin, rotated.token), 401);
  assert.deepEqual(
    (await api("/nodes")).map(({ id }) => id),
    ["local"],
  );
});
