import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "../dist/api.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const token = "test_admin_efficient_tools_456789";
const envFor = (url) => ({ LOOM_API_URL: url, LOOM_TOKEN: token });
async function cliCall(url, args, input = "") {
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, ...envFor(url) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "",
    err = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (err += chunk));
  child.stdin.end(input);
  const [code] = await once(child, "close");
  assert.equal(code, 0, out + " " + err);
  return args.includes("--json") ? JSON.parse(out) : out;
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "loom-batch-"));
  const plugin = join(directory, "proof"),
    tools = join(directory, "tools"),
    profile = join(directory, "profile.yaml");
  await Promise.all([mkdir(plugin), mkdir(tools)]);
  const inputFile = join(directory, "input.json");
  await Promise.all([
    writeFile(inputFile, JSON.stringify({ value: 7 })),
    writeFile(
      profile,
      JSON.stringify({
        api_version: "hub-profile/v1",
        name: "batch",
        plugins: [{ id: "proof", source: plugin, enabled: true }],
      }),
    ),
    writeFile(
      join(plugin, "plugin.yaml"),
      JSON.stringify({
        api_version: "hub-plugin/v1",
        id: "proof",
        name: "Proof",
        version: "1.0.0",
        description: "Fixture",
        host: { entry: "host.mjs" },
      }),
    ),
    writeFile(
      join(plugin, "host.mjs"),
      [
        'import {setTimeout as delay} from "node:timers/promises";',
        "export function apply(ctx){",
        " const active = new Set();",
        ' for(const risk of ["read","write","confirm"]) ctx.registerAction({id:risk,name:risk,description:"Lookup "+risk,risk,timeout_seconds:5,',
        ' input_schema:{type:"object",required:["value"],properties:{value:{type:"integer"}},additionalProperties:false},',
        " async handler({input,run_id}){",
        " active.add(run_id); await delay(160); const parallel=active.size;active.delete(run_id);",
        ' return {ok:true,summary:"Found",data:{value:input.value,parallel}}; } });',
        "}",
      ].join("\n"),
    ),
  ]);
  const app = createServer({
    data: join(directory, "data"),
    tools,
    profile,
    mock: false,
    toolConfig: {},
    identities: [
      { token, identity: { actor: "human:batch", role: "human_admin" } },
    ],
  });
  t.after(async () => {
    await app.close();
    await rm(directory, { force: true, recursive: true });
  });
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  async function read(path) {
    const response = await fetch(url + "/api/v1" + path, {
      headers: { authorization: "Bearer " + token },
    });
    assert.ok(response.ok, path);
    return response.json();
  }
  return { url, read, inputFile };
}

test("MCP compact catalog and batch contracts preserve order and reject non-read batches before dispatch", async (t) => {
  const { url, read } = await fixture(t);
  const client = new Client({ name: "batch-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, "mcp"],
    env: envFor(url),
    stderr: "pipe",
  });
  await client.connect(transport);
  t.after(() => client.close());
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: args });
    return {
      error: result.isError === true,
      value: JSON.parse(result.content[0].text),
    };
  }
  const catalog = (
    await call("catalog_list", { compact: true, keyword: "proof.read" })
  ).value;
  assert.deepEqual(
    catalog.find((row) => row.fqn === "proof.read"),
    {
      fqn: "proof.read",
      node_id: "local",
      risk: "read",
      description: "Lookup read",
      required: ["value"],
    },
  );
  const described = (
    await call("describe_actions", {
      fqns: ["proof.read", "proof.missing", "proof.confirm"],
      node_id: "local",
    })
  ).value.results;
  assert.deepEqual(
    described.map((row) => row.ok),
    [true, false, true],
  );
  assert.deepEqual(described[0].contract.input_schema.required, ["value"]);
  assert.equal(described[2].contract.risk, "confirm");
  const before = (await read("/runs")).length;
  for (const fqn of ["proof.write", "proof.confirm"]) {
    const result = await call("batch_invoke", {
      calls: [
        { fqn: "proof.read", input: { value: 1 } },
        { fqn, input: { value: 2 } },
      ],
    });
    assert.deepEqual(result, {
      error: true,
      value: { error: "read_only_batch_required" },
    });
    assert.equal((await read("/runs")).length, before);
  }
  const batch = (
    await call("batch_invoke", {
      calls: [
        { id: "first", fqn: "proof.read", input: { value: 1 } },
        { id: "missing", fqn: "proof.missing" },
        { id: "last", fqn: "proof.read", input: { value: 2 } },
      ],
    })
  ).value.results;
  assert.deepEqual(
    batch.map((row) => row.id),
    ["first", "missing", "last"],
  );
  assert.deepEqual(
    batch.map((row) => row.status),
    ["succeeded", "error", "succeeded"],
  );
  assert.deepEqual([batch[0].data.value, batch[2].data.value], [1, 2]);
  assert.ok(batch[0].data.parallel > 1 || batch[2].data.parallel > 1);
  const queued = (
    await call("batch_invoke", {
      calls: [{ fqn: "proof.read", input: { value: 3 } }],
      wait_ms: 0,
    })
  ).value.results[0];
  assert.equal(queued.status, "queued");
  assert.match(queued.run_id, /^run_/);
});

test("loom CLI waits by default and accepts assignments, files, stdin, multi-describe and batch JSON", async (t) => {
  const { url, inputFile } = await fixture(t);
  const invoke = (args) =>
    cliCall(url, ["run", "proof.read", ...args, "--json"]);
  const read = await invoke(["value=6"]);
  assert.equal(read.status, "succeeded");
  assert.equal(read.result.data.value, 6);
  assert.equal(
    (await invoke(["--input-file", inputFile])).result.data.value,
    7,
  );
  assert.equal((await invoke(["value=8", "--no-wait"])).status, "queued");
  assert.equal((await invoke(["value=9", "--wait"])).result.data.value, 9);
  const stdin = await cliCall(
    url,
    ["run", "proof.read", "--input-stdin", "--json"],
    '{"value":12}',
  );
  assert.equal(stdin.result.data.value, 12);
  const compact = await cliCall(url, [
    "catalog",
    "--compact",
    "--query",
    "proof.read",
  ]);
  assert.match(compact, /proof\.read \[read\] \(value\) — Lookup read/);
  const described = await cliCall(url, [
    "describe",
    "proof.read",
    "proof.missing",
    "--json",
  ]);
  assert.deepEqual(
    described.results.map((row) => row.ok),
    [true, false],
  );
  const batched = await cliCall(
    url,
    ["batch", "--input-stdin", "--wait", "5000", "--json"],
    '[{"id":"fixture","fqn":"proof.read","input":{"value":13}}]',
  );
  assert.equal(batched.results[0].data.value, 13);
  const approval = await cliCall(url, ["run", "proof.confirm", "value=14"]);
  assert.match(approval, /Pending approval · run_/);
});
