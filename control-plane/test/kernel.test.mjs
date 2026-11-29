import assert from "node:assert/strict";
import { execFile as exec } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createServer } from "../dist/api.js";
import { parseKernelContract } from "../dist/contracts.js";
import { EventBus } from "../dist/kernel/events.js";
import { contained } from "../dist/kernel/files.js";
import { Store } from "../dist/store.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const admin = "fixture_kernel_admin_1234567890";
const agent = "fixture_kernel_agent_1234567890";

test("plugin, pack and profile contracts validate the canonical examples and reject broken contracts", async () => {
  const examples = {
    plugin: "plugin-subscriptions.plugin.yaml",
    pack: "pack-nas.pack.yaml",
    profile: "profile-personal.profile.yaml",
  };
  for (const [kind, file] of Object.entries(examples)) {
    const source = await readFile(join(root, "specs/examples", file), "utf8");
    assert.equal(
      parseKernelContract(kind, source).api_version,
      `hub-${kind}/v1`,
    );
    assert.throws(() => parseKernelContract(kind, source.replace("v1", "v2")));
  }
  const moduleExample = await readFile(
    join(root, "specs/examples", examples.plugin),
    "utf8",
  );
  assert.throws(() =>
    parseKernelContract(
      "plugin",
      moduleExample.replace('  entry: "entry.js"\n', ""),
    ),
  );
  const full = moduleExample.replace(
    '- slot: "page"',
    '- slot: "page"\n      layout: full',
  );
  const plugin = parseKernelContract("plugin", full);
  assert.equal(
    plugin.ui.slots.find((item) => item.slot === "page").layout,
    "full",
  );
  assert.throws(() =>
    parseKernelContract(
      "plugin",
      full.replace("layout: full", "layout: invalid"),
    ),
  );
  assert.throws(() =>
    parseKernelContract(
      "plugin",
      moduleExample.replace('id: "subscriptions"', 'id: "../invalid"'),
    ),
  );
});

test("install, fast-forward update, rollback and uninstall a real independent Git Pack", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "hub-installer-"));
  const repo = join(directory, "repository");
  const child = join(repo, "plugins/sample");
  const data = join(directory, "runtime");
  await mkdir(child, { recursive: true });
  const git = async (...args) => promisify(exec)("git", ["-C", repo, ...args]);
  await git("init", "-q", "-b", "main");
  const manifest = (version) =>
    JSON.stringify({
      api_version: "hub-pack/v1",
      id: "pack-sample",
      name: "Sample fixture",
      version,
      description: "Tiny independent Pack fixture",
      plugins: [{ id: "sample", path: "plugins/sample" }],
    });
  const commit = async (version, broken = false) => {
    await writeFile(join(repo, "pack.yaml"), manifest(version));
    await writeFile(
      join(child, "host.mjs"),
      broken
        ? "export function apply(){ throw new Error('fixture failure'); }"
        : `export function apply(ctx) {
        ctx.registerRoute({method:"GET",path:"/version",handler:()=>({body:{version:${JSON.stringify(version)}}})});
      }`,
    );
    await git("add", ".");
    await git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      version,
    );
    return (await git("rev-parse", "HEAD")).stdout.trim();
  };
  await writeFile(
    join(child, "plugin.yaml"),
    JSON.stringify({
      api_version: "hub-plugin/v1",
      id: "sample",
      name: "Sample",
      version: "1.0.0",
      description: "Tiny route fixture",
      host: { entry: "host.mjs" },
      ui: { mode: "module", dir: "ui", entry: "entry.js", slots: [] },
    }),
  );
  await mkdir(join(child, "ui"));
  await writeFile(join(child, "ui/entry.js"), "export function mount(){}");
  const v1 = await commit("1.0.0");
  const config = {
    data,
    tools: join(root, "tools"),
    profile: join(data, "profile.yaml"),
    defaultProfile: join(root, "profiles/default.profile.yaml"),
    mock: false,
    toolConfig: {},
    identities: [
      { token: admin, identity: { role: "human_admin", actor: "human:admin" } },
      { token: agent, identity: { role: "agent", actor: "agent:fixture" } },
    ],
  };
  let app = createServer(config);
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const request = (path, { method = "GET", payload, token = admin } = {}) =>
    app.inject({
      url: "/api/v1" + path,
      method,
      payload,
      headers: { authorization: "Bearer " + token },
    });
  const json = async (path, options, status = 200) => {
    const reply = await request(path, options);
    assert.equal(reply.statusCode, status, reply.body);
    return reply.json();
  };
  assert.deepEqual(await json("/packs"), []);
  const install = { method: "POST", payload: { source: repo, ref: "main" } };
  await json("/packs/install", { ...install, token: agent }, 403);
  assert.equal((await json("/packs/install", install, 201)).commit, v1);
  const [pack] = await json("/packs");
  assert.equal(pack.source, repo);
  assert.equal(pack.commit, v1);
  assert.equal((await json("/packs", { token: agent }))[0].source, undefined);
  assert.equal((await json("/p/sample/version")).version, "1.0.0");
  assert.match(
    (await request("/p/sample/ui/entry.js")).headers["content-type"],
    /javascript/,
  );
  assert.equal((await request("/p/sample/ui/%2e%2e/host.mjs")).statusCode, 404);
  const v2 = await commit("1.1.0");
  const update = { method: "POST", payload: {} };
  assert.equal((await json("/packs/pack-sample/update", update)).commit, v2);
  assert.equal((await json("/p/sample/version")).version, "1.1.0");
  assert.equal(
    (await json("/packs/pack-sample/update", update)).updated,
    false,
  );
  await commit("1.2.0", true);
  await json("/packs/pack-sample/update", update, 422);
  assert.equal((await json("/packs"))[0].commit, v2);
  assert.equal((await json("/p/sample/version")).version, "1.1.0");
  await app.close();
  app = createServer(config);
  assert.equal((await json("/p/sample/version")).version, "1.1.0");
  await json("/packs/pack-sample", { method: "DELETE" });
  assert.equal((await request("/p/sample/version")).statusCode, 404);
  assert.deepEqual(await json("/packs"), []);
  assert.ok(
    (await readFile(join(repo, "pack.yaml"), "utf8")).includes("1.2.0"),
  );
});

test("SQLite v1 migration preserves tables and scopes encrypted plugin values", async (t) => {
  const data = await mkdtemp(join(tmpdir(), "nas-hub-kv-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  new Store(data, []).close();
  const path = join(data, "db/runs.sqlite");
  const migration = new DatabaseSync(path);
  migration.exec("DROP TABLE plugin_kv; PRAGMA user_version = 1");
  migration.close();
  const store = new Store(data, []);
  try {
    const one = store.scopedKv("plugin-one");
    const two = store.scopedKv("plugin-two");
    one.set("match:one", { sample: "private-fixture-string" });
    two.set("match:one", 2);
    one.set("other", 1);
    assert.deepEqual(one.list("match:"), [
      { key: "match:one", value: { sample: "private-fixture-string" } },
    ]);
    assert.equal(two.get("match:one"), 2);
    assert.equal(two.delete("other"), false);
    const inspect = new DatabaseSync(path);
    try {
      assert.equal(
        inspect.prepare("PRAGMA user_version").get().user_version,
        3,
      );
      for (const row of inspect.prepare("SELECT value FROM plugin_kv").all()) {
        assert.doesNotMatch(row.value, /private-fixture-string/);
      }
    } finally {
      inspect.close();
    }
  } finally {
    store.close();
  }
});

test("asset containment rejects symlinks outside the module directory", async (t) => {
  const data = await mkdtemp(join(tmpdir(), "nas-hub-assets-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  await symlink(join(root, "package.json"), join(data, "escape.js"));
  assert.throws(() => contained(data, "escape.js", "file"), /escapes/);
});

test("event subscribers can be removed without affecting other plugin subscriptions", async () => {
  const bus = new EventBus();
  const seen = [];
  const remove = bus.on("sample.*", (event) => {
    seen.push(event.payload);
  });
  bus.on("sample.start", (event) => {
    seen.push(event.payload);
  });
  await bus.emit({
    type: "sample.start",
    source: "fixture",
    payload: { count: 1 },
  });
  remove();
  await bus.emit({
    type: "sample.next",
    source: "fixture",
    payload: { count: 2 },
  });
  assert.deepEqual(seen, [{ count: 1 }, { count: 1 }]);
});
