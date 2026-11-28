import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "../dist/api.js";
import { resolveSource, SourceGit } from "../dist/kernel/source-resolver.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const url = "https://github.com/Owner/repo";
const remoteRefs = async () => ["main", "feat", "feat/a", "feat/a/b"];
test("GitHub source formats validate refs and paths before fetching", async () => {
  const resolve = (input, ref) => resolveSource(input, ref, remoteRefs);
  assert.deepEqual(await resolve(url + "/?tab=readme#readme"), {
    source: url + ".git",
    source_type: "git",
    ref: undefined,
  });
  for (const input of [
    url + "/tree/main/plugins/example",
    url + "/blob/main/plugins/example/plugin.yaml",
    "github:Owner/repo/plugins/example#main",
  ]) {
    const result = await resolve(input);
    assert.equal(result.ref, "main");
    assert.equal(result.subpath, "plugins/example");
  }
  assert.equal(
    (await resolve(url + "/tree/feat/a/b/plugins/example")).ref,
    "feat/a/b",
  );
  const commit = "a".repeat(40);
  assert.equal(
    (await resolve(url + "/tree/" + commit + "/plugins/example")).ref,
    commit,
  );
  assert.equal(
    (await resolve(url + "/tree/main/plugins/example", "other")).ref,
    "other",
  );
  assert.equal(
    (await resolve("git+https://github.com/Owner/repo.git#feat/a")).ref,
    "feat/a",
  );
  assert.equal(
    (await resolve("git@github.com:Owner/repo.git")).source,
    "ssh://git@github.com/Owner/repo.git",
  );
  assert.equal(
    (await resolve("ssh://git@github.com/Owner/repo.git")).source,
    "ssh://git@github.com/Owner/repo.git",
  );
  for (const input of ["/srv/example", "file:///srv/example"])
    assert.equal((await resolve(input)).source_type, "local");
  for (const input of [
    "https://login:password@github.com/Owner/repo",
    "https://login@github.com/Owner/repo",
    url + "/tree/main/plugins/%2e%2e/example",
    "github:Owner/repo/plugins/../example#main",
    url + "/tree/main/plugins/a%2Fb",
  ])
    await assert.rejects(() => resolve(input), { code: "invalid_source" });
  await assert.rejects(() => resolve(url + "/tree/missing/example"), {
    code: "path_not_found",
  });
});

test("GitHub token uses temporary askpass, is host scoped, and never leaks in errors", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "source-auth-"));
  const oldPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = oldPath;
    await rm(directory, { recursive: true, force: true });
  });
  const git = join(directory, "git");
  const marker = join(directory, "askpass-path");
  await writeFile(
    git,
    `#!${process.execPath}
  const fs=require("node:fs"), exec=require("node:child_process").execFileSync;
  const token=process.env.HUB_SOURCE_TOKEN;
  if(process.argv.at(-1).includes("github.com")){
    const path=process.env.GIT_ASKPASS;
    if(!token || process.argv.some(arg=>arg.includes(token))) process.exit(2);
    if(exec(path, ["Username for GitHub"],{encoding:"utf8"}).trim()!=="x-access-token")process.exit(3);
    if(exec(path, ["Password for GitHub"],{encoding:"utf8"}).trim()!==token)process.exit(4);
    fs.writeFileSync(${JSON.stringify(marker)},path);
    process.stderr.write("Authentication failed: "+token);
    process.exit(128);
  }
  if(token || process.env.GIT_ASKPASS)process.exit(5);
  process.stdout.write("anonymous");
  `,
    { mode: 0o700 },
  );
  process.env.PATH = directory + ":" + oldPath;
  const secret = "fixture-token-that-must-never-be-returned";
  const commands = new SourceGit(directory, { githubToken: secret });
  await assert.rejects(
    () => commands.refs(url + ".git"),
    (error) => {
      assert.equal(error.code, "auth_required");
      assert.ok(!error.message.includes(secret));
      return true;
    },
  );
  await assert.rejects(access(await readFile(marker, "utf8")));
  const other = "https://example.invalid/source.git";
  assert.equal(
    (await commands.run(["ls-remote", "--", other], other)).stdout,
    "anonymous",
  );
});

test("one Git collection previews, migrates current Pack state, updates atomically and uninstalls without data loss", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "source-collection-"));
  const repo = join(base, "repo");
  const data = join(base, "data");
  await mkdir(repo);
  const git = (...args) =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-q", "-b", "main");
  const host = (version, broken) =>
    broken
      ? 'export function apply(){throw Error("fixture");}'
      : `
    export function apply(ctx){
      ctx.registerRoute({method:"GET",path:"/state",handler:()=>({body:{version:${JSON.stringify(version)},count:ctx.kv.get("saved"),config:ctx.config}})});
      ctx.registerRoute({method:"POST",path:"/save",handler:()=>{ctx.kv.set("saved",42);return {body:{ok:true}};}});
    }`;
  async function plugin(directory, id, version = "1.0.0", broken = false) {
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "plugin.yaml"),
      JSON.stringify({
        api_version: "hub-plugin/v1",
        id,
        name: id,
        description: "Source installer fixture",
        version,
        host: { entry: "host.mjs" },
      }),
    );
    await writeFile(join(directory, "host.mjs"), host(version, broken));
    await mkdir(join(directory, "locales"), { recursive: true });
    await writeFile(
      join(directory, "locales/en.json"),
      JSON.stringify({ [id]: "English " + id }),
    );
  }
  function commit(message) {
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      message,
    );
    return git("rev-parse", "HEAD");
  }
  await plugin(join(repo, "plugins/sample"), "sample");
  await plugin(join(repo, "plugins/second"), "second");
  await plugin(join(repo, "packs/bundled/plugins/sample"), "sample");
  await writeFile(
    join(repo, "packs/bundled/pack.yaml"),
    JSON.stringify({
      api_version: "hub-pack/v1",
      id: "pack-sample",
      name: "Fixture Pack",
      description: "Existing fixture Pack",
      version: "1.0.0",
      plugins: [{ id: "sample", path: "plugins/sample" }],
      default_config: { sample: { value: "pack-default", persisted: true } },
    }),
  );
  const previous = commit("first");
  const profile = join(data, "profile.yaml");
  await mkdir(data);
  await writeFile(
    profile,
    JSON.stringify({
      api_version: "hub-profile/v1",
      name: "fixture",
      packs: [
        {
          id: "pack-sample",
          source: join(repo, "packs/bundled"),
          plugin_overrides: { sample: { config: { choice: "kept" } } },
        },
      ],
    }),
  );
  const admin = "fixture_source_admin_1234567890";
  const agent = "fixture_source_agent_1234567890";
  const app = createServer({
    data,
    tools: join(root, "tools"),
    profile,
    mock: false,
    toolConfig: { sample: { value: "runtime-config" } },
    identities: [
      { token: admin, identity: { role: "human_admin", actor: "human:admin" } },
      { token: agent, identity: { role: "agent", actor: "agent:fixture" } },
    ],
  });
  t.after(async () => {
    await app.close();
    await rm(base, { recursive: true, force: true });
  });
  async function api(
    path,
    method = "GET",
    payload,
    status = 200,
    token = admin,
  ) {
    const result = await app.inject({
      url: "/api/v1" + path,
      method,
      payload,
      headers: { authorization: "Bearer " + token },
    });
    assert.equal(result.statusCode, status, result.body);
    return result.json();
  }
  const input = { input: repo, ref: "main" };
  await api("/p/sample/save", "POST", {});
  await api("/sources/inspect", "POST", input, 403, agent);
  const preview = await api("/sources/inspect", "POST", input);
  assert.equal(preview.kind, "collection");
  assert.equal(preview.resolved_commit, previous);
  assert.deepEqual(preview.items.map(({ subpath }) => subpath).sort(), [
    "packs/bundled",
    "plugins/sample",
    "plugins/second",
  ]);
  assert.equal(
    (
      await api("/sources/inspect", "POST", {
        input: join(repo, "plugins/sample"),
      })
    ).kind,
    "plugin",
  );
  assert.equal(
    (
      await api("/sources/inspect", "POST", {
        input: join(repo, "packs/bundled"),
      })
    ).kind,
    "pack",
  );
  await api(
    "/sources/install",
    "POST",
    { ...input, selected_subpaths: ["plugins/sample"] },
    422,
  );
  await api(
    "/sources/install",
    "POST",
    {
      ...input,
      selected_subpaths: ["plugins/sample"],
      replace_packs: ["pack-sample"],
      expected_commit: "a".repeat(40),
    },
    422,
  );
  assert.equal((await api("/packs")).length, 1);
  await api(
    "/sources/install",
    "POST",
    {
      ...input,
      selected_subpaths: ["plugins/sample", "plugins/second"],
      replace_packs: ["pack-sample"],
      expected_commit: previous,
    },
    201,
  );
  assert.deepEqual(await api("/packs"), []);
  const sample = (await api("/plugins")).find((row) => row.id === "sample");
  assert.equal(sample.commit, previous);
  assert.equal(sample.subpath, "plugins/sample");
  assert.equal(sample.translations.en.sample, "English sample");
  assert.equal(
    (await api("/plugins", "GET", undefined, 200, agent)).find(
      (row) => row.id === "sample",
    ).source,
    undefined,
  );
  const saved = {
    version: "1.0.0",
    count: 42,
    config: { value: "runtime-config", persisted: true, choice: "kept" },
  };
  assert.deepEqual(await api("/p/sample/state"), saved);
  await plugin(join(repo, "plugins/sample"), "sample", "1.1.0");
  const updated = commit("second");
  assert.equal(
    (await api("/plugins/sample/update", "POST", {})).commit,
    updated,
  );
  assert.deepEqual(await api("/p/sample/state"), {
    ...saved,
    version: "1.1.0",
  });
  await plugin(join(repo, "plugins/sample"), "sample", "1.2.0", true);
  commit("invalid");
  await api("/plugins/sample/update", "POST", {}, 422);
  assert.deepEqual(await api("/p/sample/state"), {
    ...saved,
    version: "1.1.0",
  });
  await api("/plugins/sample", "DELETE");
  await api("/p/sample/state", "GET", undefined, 404);
  await api(
    "/sources/install",
    "POST",
    { input: join(repo, "packs/bundled") },
    201,
  );
  assert.equal((await api("/p/sample/state")).count, 42);
  await api("/packs/pack-sample", "DELETE");
  await api("/plugins/second", "DELETE");
});
