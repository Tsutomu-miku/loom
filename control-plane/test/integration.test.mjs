import assert from "node:assert/strict";
import { execFile as exec } from "node:child_process";
import { once } from "node:events";
import { createServer as mockHttp } from "node:http";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "../dist/api.js";

const execFile = promisify(exec);
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const toolsRoot = fileURLToPath(new URL("../../tools/", import.meta.url));
const invPath = (fqn) => `/actions/${fqn}/invoke`;
const runPath = (run) => `/runs/${run.run_id}`;
const admin = "fixture_only_admin_123456789";
const agent = "fixture_only_agent_123456789";
const stranger = "fixture_only_stranger_123456789";
const configSecret = "fixture-config-credential";
const inputSecret = "fixture-input-credential";
const action = "docker-update-check.check_updates";
const identities = [
  { token: admin, identity: { actor: "human:admin", role: "human_admin" } },
  {
    token: agent,
    identity: { actor: "agent:fixture", role: "agent", tags: ["ops", "test"] },
  },
  {
    token: stranger,
    identity: { actor: "agent:other", role: "agent", tools: ["no-access"] },
  },
];

const fixtureScript = `
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
const { input, dry_run, actor, action_id } = JSON.parse(await text(process.stdin));
const state = process.env.NASHUB_DATA_DIR;
if (action_id === "hold_open") {
  console.log("first line");
  setTimeout(() => console.error("final line"), 1500);
} else if (action_id === "expiry") {
  spawn(process.execPath, ["-e", "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], 'leaked'), 1600)", state + "/timeout-child"], { stdio: "inherit" });
  setInterval(() => {}, 10000);
} else if (action_id === "nonzero") {
  console.log("ordinary stdout");
  console.error("ordinary stderr");
  process.exitCode = 9;
} else if (action_id === "plain") {
  console.log("ordinary stdout");
} else if (action_id === "hold_queue") {
  console.log(JSON.stringify({ ok: true, summary: "fallback result" }));
} else if (action_id === "bad_output") {
  await writeFile(process.env.NASHUB_RESULT_FILE, JSON.stringify({ ok: true, summary: "invalid", data: { count: "bad" } }));
} else {
  if (action_id === "guarded" && !dry_run) await writeFile(state + "/approved", actor);
  process.stdout.write(input.fixture.slice(0, 8));
  process.stdout.write(input.fixture.slice(8) + "\\n");
  console.error(process.env.NASHUB_CFG_PRIVATE + " Authorization: Bearer fixture-undeclared-token");
  console.error("Cookie: session=fixture-cookie; second=fixture-second");
  await writeFile(process.env.NASHUB_RESULT_FILE, JSON.stringify({
    ok: true, summary: input.fixture, data: { actor, dry_run, config: process.env.NASHUB_CFG_PRIVATE, inherited: process.env.NASHUB_ADMIN_TOKEN ?? null }
  }));
}
`;

async function setup(t, { mock = true, toolConfig = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), "nas-hub-test-"));
  const config = {
    data: join(root, "data"),
    tools: join(root, "tools"),
    identities,
    mock,
    toolConfig: { "test-runner": { private: configSecret }, ...toolConfig },
  };
  await cp(toolsRoot, config.tools, { recursive: true });
  const fixtureDir = join(config.tools, "test-runner");
  await mkdir(fixtureDir);
  await writeFile(join(fixtureDir, "fixture.mjs"), fixtureScript);
  const fixture = (id, extra = {}) => ({
    id,
    name: id,
    description: "Deterministic fixture action",
    risk: "read",
    execution: { type: "command", command: ["node", "./fixture.mjs"] },
    ...extra,
  });
  const loggedInput = {
    type: "object",
    additionalProperties: false,
    properties: {
      fixture: { type: "string", "x-secret": true, default: inputSecret },
    },
  };
  const lock = {
    concurrency_key: "test:{{input.target}}",
    input_schema: {
      type: "object",
      properties: { target: { type: "string", default: "same" } },
    },
  };
  await writeFile(
    join(fixtureDir, "manifest.yaml"),
    JSON.stringify({
      api_version: "nas-hub/v1",
      id: "test-runner",
      version: "0.1.0",
      kind: "script",
      name: "Runner fixtures",
      description: "Local fixture actions",
      tags: ["test"],
      config_schema: {
        type: "object",
        properties: { private: { type: "string", "x-secret": true } },
      },
      actions: [
        fixture("guarded", {
          risk: "confirm",
          supports_dry_run: true,
          input_schema: loggedInput,
        }),
        fixture("sensitive", { input_schema: loggedInput }),
        fixture("hold_open", { ...lock, concurrency_policy: "reject" }),
        fixture("hold_queue", lock),
        fixture("expiry", { timeout_seconds: 1 }),
        fixture("nonzero"),
        fixture("plain"),
        fixture("bad_output", {
          output_schema: {
            type: "object",
            required: ["count"],
            properties: { count: { type: "integer" } },
          },
        }),
        fixture("write_action", { risk: "write" }),
      ],
    }),
  );
  await mkdir(join(config.tools, "invalid-tool"));
  await writeFile(
    join(config.tools, "invalid-tool", "manifest.yaml"),
    "id: invalid-tool\n",
  );
  let app;
  let url;
  const start = async () => {
    app = createServer(config);
    url = await app.listen({ host: "127.0.0.1", port: 0 });
  };
  await start();
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const request = async (
    path,
    { token = agent, body, expected = 200 } = {},
  ) => {
    const response = await fetch(url + "/api/v1" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await response.json();
    assert.equal(response.status, expected, JSON.stringify(value));
    return value;
  };
  const cliCall = async (args, token = agent) => {
    const child = await execFile(process.execPath, [cli, ...args, "--json"], {
      env: { ...process.env, NASHUB_TOKEN: token, NASHUB_API_URL: url },
    });
    assert.equal(child.stderr, "");
    return JSON.parse(child.stdout);
  };
  const invoke = (fqn, body = {}) =>
    request(invPath(fqn), { body, expected: 202 });
  const wait = async (run) => {
    for (let remaining = 200; remaining > 0; remaining -= 1) {
      const current = await request(runPath(run) + "?logs=true");
      if (!["queued", "running", "pending_approval"].includes(current.status))
        return current;
      await delay(35);
    }
    assert.fail("run did not finish");
  };
  return {
    request,
    cliCall,
    invoke,
    wait,
    data: config.data,
    fixtureDir,
    get url() {
      return url;
    },
    async restart() {
      await app.close();
      await start();
    },
  };
}

test("CLI and stdio MCP use the same six API capabilities end to end", async (t) => {
  const hub = await setup(t);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, "mcp"],
    env: { NASHUB_TOKEN: agent, NASHUB_API_URL: hub.url },
    stderr: "pipe",
  });
  const mcp = new Client({ name: "test-client", version: "0.0.0" });
  await mcp.connect(transport);
  t.after(() => mcp.close());
  const definitions = await mcp.listTools();
  assert.deepEqual(
    definitions.tools.map((tool) => tool.name).sort(),
    [
      "catalog_list",
      "describe_action",
      "get_run",
      "invoke_action",
      "list_runs",
      "validate_draft",
    ].sort(),
  );
  const call = async (name, args) => {
    const result = await mcp.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result));
    return JSON.parse(result.content[0].text);
  };
  const catalog = await hub.cliCall(["catalog", "--tag", "docker"]);
  assert.deepEqual(await call("catalog_list", { tag: "docker" }), catalog);
  assert.equal(catalog[0].actions[0].fqn, action);
  assert.equal(catalog[0].actions[0].input_schema, undefined);
  assert.deepEqual(
    await call("describe_action", { fqn: action }),
    await hub.cliCall(["describe", action]),
  );
  const [cliRun, mcpRun] = await Promise.all([
    hub.cliCall(["run", action, "--dry-run", "--input", '{"stack":"media"}']),
    call("invoke_action", { fqn: action, input: { stack: "network" } }),
  ]);
  assert.equal((await hub.wait(cliRun)).result.data.updates_available, 1);
  assert.equal(
    (await hub.wait(mcpRun)).result.data.items[0].status,
    "protected",
  );
  assert.deepEqual(
    await call("get_run", { run_id: mcpRun.run_id, logs: true }),
    await hub.cliCall(["runs", "get", mcpRun.run_id, "--logs"]),
  );
  assert.deepEqual(
    await call("list_runs", {
      tool: "docker-update-check",
      status: "succeeded",
      limit: 1,
    }),
    await hub.cliCall([
      "runs",
      "list",
      "--tool",
      "docker-update-check",
      "--status",
      "succeeded",
      "--limit",
      "1",
    ]),
  );
  const manifestUrl = new URL(
    "../../tools/docker-update-check/manifest.yaml",
    import.meta.url,
  );
  assert.deepEqual(
    await call("validate_draft", {
      manifest: await readFile(manifestUrl, "utf8"),
    }),
    await hub.cliCall(["validate", fileURLToPath(manifestUrl)]),
  );
  assert.equal(
    (await call("validate_draft", { manifest: "invalid: true" })).valid,
    false,
  );
  await hub.request("/catalog", { token: "", expected: 401 });
  assert.deepEqual(await hub.request("/catalog", { token: stranger }), []);
  await hub.request(runPath(cliRun), { token: stranger, expected: 404 });
  const all = await hub.request("/catalog", { token: admin });
  assert.ok(
    all
      .find((entry) => entry.id === "invalid-tool")
      .errors.some((error) => error.includes("/actions")),
  );
});

test("human approval survives restart and binds to the reviewed package", async (t) => {
  const hub = await setup(t);
  const guarded = "test-runner.guarded";
  const output = join(hub.data, "tools-state", "test-runner", "approved");
  const preview = await hub.wait(await hub.invoke(guarded, { dry_run: true }));
  assert.equal(preview.result.data.dry_run, true);
  await assert.rejects(readFile(output), { code: "ENOENT" });
  const run = await hub.invoke(guarded, { reason: "approve a fixture run" });
  assert.equal(run.status, "pending_approval");
  const route = `/approvals/${run.run_id}/approve`;
  await hub.request(route, { body: {}, expected: 403 });
  await assert.rejects(readFile(output), { code: "ENOENT" });
  await hub.restart();
  assert.equal((await hub.request(runPath(run))).status, "pending_approval");
  assert.equal(
    (await hub.cliCall(["approve", run.run_id], admin)).approved_by,
    "human:admin",
  );
  await hub.request(route, { token: admin, body: {}, expected: 409 });
  assert.equal((await hub.wait(run)).status, "succeeded");
  assert.equal(await readFile(output, "utf8"), "agent:fixture");
  await hub.request(invPath("test-runner.write_action"), {
    body: {},
    expected: 403,
  });
  const pending = await hub.invoke(guarded);
  await writeFile(
    join(hub.fixtureDir, "extra-helper.mjs"),
    "// changed package",
  );
  await hub.cliCall(["reload"], admin);
  await hub.request(`/approvals/${pending.run_id}/approve`, {
    token: admin,
    body: {},
    expected: 409,
  });
  assert.equal(
    (await hub.cliCall(["reject", pending.run_id], admin)).status,
    "rejected",
  );
});

test("runtime persists and serves redacted stdout, stderr and results", async (t) => {
  const hub = await setup(t);
  const fqn = "test-runner.sensitive";
  const description = await hub.cliCall(["describe", fqn]);
  assert.equal(description.input_schema.properties.fixture.default, undefined);
  const run = await hub.wait(
    await hub.invoke(fqn, { reason: `Run with ${inputSecret}` }),
  );
  const logText = await readFile(
    join(hub.data, "logs", `${run.run_id}.ndjson`),
    "utf8",
  );
  const response = await fetch(hub.url + "/api/v1" + runPath(run) + "/logs", {
    headers: { Authorization: `Bearer ${agent}` },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const streamed = await response.text();
  assert.match(streamed, /event: log/);
  assert.match(streamed, /event: status/);
  for (const secret of [
    inputSecret,
    configSecret,
    "fixture-undeclared-token",
    "fixture-cookie",
    "fixture-second",
  ]) {
    for (const visible of [JSON.stringify(run), logText, streamed]) {
      assert.ok(!visible.includes(secret), "credential was exposed");
    }
  }
  assert.equal(run.input.fixture, "[REDACTED]");
  assert.equal(run.result.data.inherited, null);
  assert.deepEqual(
    [...new Set(run.logs.map((entry) => entry.stream))],
    ["stdout", "stderr"],
  );
  const resumed = await fetch(hub.url + "/api/v1" + runPath(run) + "/logs", {
    headers: { Authorization: `Bearer ${agent}`, "Last-Event-ID": "1" },
  });
  assert.match(await resumed.text(), /id: 2/);
});

test("runner enforces queue and reject locks, timeout and exit status", async (t) => {
  const hub = await setup(t);
  const hold = await hub.invoke("test-runner.hold_open");
  const sse = await fetch(hub.url + "/api/v1" + runPath(hold) + "/logs", {
    headers: { Authorization: `Bearer ${agent}` },
  });
  const reader = sse.body.getReader();
  let output = "";
  while (!output.includes("first line")) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    output += new TextDecoder().decode(chunk.value);
  }
  assert.equal((await hub.request(runPath(hold))).status, "running");
  await reader.cancel();
  await hub.request(invPath("test-runner.hold_open"), {
    body: {},
    expected: 409,
  });
  const queued = await hub.invoke("test-runner.hold_queue");
  assert.equal((await hub.request(runPath(queued))).status, "queued");
  const expiry = await hub.invoke("test-runner.expiry");
  assert.equal((await hub.wait(expiry)).status, "timed_out");
  const completed = await hub.wait(hold);
  const after = await hub.wait(queued);
  assert.ok(after.started_at >= completed.finished_at);
  assert.equal(after.result.summary, "fallback result");
  await delay(300);
  await assert.rejects(
    readFile(join(hub.data, "tools-state", "test-runner", "timeout-child")),
    { code: "ENOENT" },
  );
  const failed = await hub.wait(await hub.invoke("test-runner.nonzero"));
  assert.equal(failed.status, "failed");
  assert.match(failed.result.summary, /command_exit_9/);
  assert.ok(failed.logs.some((entry) => entry.message === "ordinary stderr"));
  assert.equal(
    (await hub.wait(await hub.invoke("test-runner.plain"))).status,
    "succeeded",
  );
  assert.equal(
    (await hub.wait(await hub.invoke("test-runner.bad_output"))).result.summary,
    "invalid_result",
  );
  await hub.request(invPath(action), {
    body: { input: { stack: 2 } },
    expected: 422,
  });
});

test("Docker inspection uses GET only, filters stacks and compares platform digests", async (t) => {
  const paths = [];
  const local = "sha256:" + "a".repeat(64);
  const remote = "sha256:" + "b".repeat(64);
  const platform = "sha256:" + "c".repeat(64);
  const inventory = [
    ["media", "jellyfin", "example/jellyfin:latest"],
    ["media", "mihomo", "example/mihomo:latest"],
    ["outside", "unmanaged", "example/unmanaged:latest"],
    ["media", "pinned", `example/pinned@${local}`],
  ].map(([stack, service, image]) => ({
    Labels: {
      "com.docker.compose.project": stack,
      "com.docker.compose.service": service,
    },
    Image: image,
    ImageID: local,
  }));
  const docker = mockHttp((request, response) => {
    paths.push([request.method, request.url]);
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/containers/json?all=1")
      response.end(JSON.stringify(inventory));
    else if (request.url === `/images/${local}/json`)
      response.end('{"Os":"linux","Architecture":"amd64"}');
    else {
      response.statusCode = 500;
      response.end("{}");
    }
  });
  const listening = once(docker, "listening");
  docker.listen(0, "127.0.0.1");
  await listening;
  t.after(() => new Promise((resolve) => docker.close(resolve)));
  const dir = await mkdtemp(join(tmpdir(), "nas-hub-docker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fakeDocker = join(dir, "docker-fixture");
  await writeFile(
    fakeDocker,
    `#!${process.execPath}
const ref = process.argv[6];
if (process.argv.slice(2, 6).join(" ") !== "buildx imagetools inspect --raw") process.exit(3);
if (ref === "example/jellyfin:latest") console.log(JSON.stringify({ manifests: [{ platform: { os: "linux", architecture: "amd64" }, digest: "${platform}" }] }));
else if (ref === "example/jellyfin@${platform}") console.log(JSON.stringify({ config: { digest: "${remote}" } }));
else process.exit(3);`,
    { mode: 0o700 },
  );
  const hub = await setup(t, {
    mock: false,
    toolConfig: {
      "docker-update-check": {
        docker_bin: fakeDocker,
        docker_read_url: `http://127.0.0.1:${docker.address().port}`,
        allowed_stacks: ["media"],
      },
    },
  });
  const result = await hub.wait(await hub.invoke(action));
  assert.equal(result.status, "succeeded");
  assert.equal(result.result.data.checked_count, 1);
  assert.deepEqual(
    result.result.data.items.map(({ status }) => status),
    ["update_available", "protected", "pinned"],
  );
  assert.equal(result.result.data.items[0].remote_config_digest, remote);
  assert.deepEqual(paths, [
    ["GET", "/containers/json?all=1"],
    ["GET", `/images/${local}/json`],
  ]);
  assert.equal(
    (await hub.wait(await hub.invoke(action, { input: { stack: "outside" } })))
      .status,
    "failed",
  );
  assert.equal(paths.length, 2);
});
