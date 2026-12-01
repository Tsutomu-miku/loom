import { reconcileRunRows } from "../../web/src/run-rows.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { createServer } from "../dist/api.js";

test("standard plugin pages have a responsive cap with a local override", async () => {
  const [layout, primitives] = await Promise.all([
    readFile(new URL("../../web/src/styles.css", import.meta.url), "utf8"),
    readFile(
      new URL("../../web/src/styles/primitives.css", import.meta.url),
      "utf8",
    ),
  ]);
  assert.match(
    layout,
    /\.stage > \.plugin-slot:not\(\.plugin-slot--full\)\s*{\s*--lm-page-layout-max-width: 1760px/,
  );
  assert.match(
    primitives,
    /\.lm-page\s*{\s*width: 100%;\s*max-width: var\(--lm-page-max-width, var\(--lm-page-layout-max-width, 1280px\)\)/,
  );
});

test("the unified sidebar distinguishes identical plugins across online devices", async (context) => {
  const web = new URL("../../web/", import.meta.url);
  const require = createRequire(new URL("./package.json", web));
  const { createServer: createViteServer } = await import(
    pathToFileURL(require.resolve("vite")).href
  );
  const vite = await createViteServer({
    root: fileURLToPath(web),
    configFile: false,
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  context.after(() => vite.close());
  const { unifiedNavigation } = await vite.ssrLoadModule(
    "/src/workspace-navigation.ts",
  );
  const manifest = {
    packs: [],
    plugins: [
      {
        id: "nas-dashboard",
        ui: {
          mode: "module",
          slots: [
            {
              slot: "page",
              id: "nas-dashboard.page",
              label: "NAS Dashboard",
              route: "/p/nas-dashboard",
              group: "NAS",
            },
          ],
        },
      },
    ],
  };
  const remotes = ["tencent", "office"].map((id) => ({
    node_id: id,
    node_name: id.toUpperCase(),
    ui_manifest: manifest,
  }));
  const items = unifiedNavigation(
    manifest,
    remotes,
    [],
    "en",
    (value) => value,
  ).installed.flatMap((group) => group.items);
  assert.deepEqual(
    items.map(({ id, href, nodeName }) => [id, href, nodeName]),
    [
      ["nas-dashboard", "/p/nas-dashboard", undefined],
      ["tencent:nas-dashboard", "/n/tencent/p/nas-dashboard", "TENCENT"],
      ["office:nas-dashboard", "/n/office/p/nas-dashboard", "OFFICE"],
    ],
  );
});

test("serves the SPA and assets from one origin, preserving API and health routes", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "nas-hub-web-test-"));
  const web = join(dir, "web");
  const tools = join(dir, "tools");
  await mkdir(join(web, "assets"), { recursive: true });
  await mkdir(tools);
  await writeFile(
    join(web, "index.html"),
    "<!doctype html><title>nas-hub console</title>",
  );
  await writeFile(join(web, "assets", "app.js"), "console.log('ready');");
  await writeFile(
    join(web, "terminal-frame.html"),
    "<!doctype html><title>Terminal</title>",
  );
  const admin = "fixture_web_admin_0123456789";
  const agent = "fixture_web_agent_0123456789";
  const app = createServer({
    data: join(dir, "state"),
    tools,
    mock: true,
    web,
    toolConfig: {},
    identities: [
      { token: admin, identity: { role: "human_admin", actor: "human:admin" } },
      { token: agent, identity: { role: "agent", actor: "agent:test" } },
    ],
  });
  context.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  for (const url of [
    "/",
    "/capabilities/docker-update-check",
    "/runs",
    "/runs/run_0123",
    "/approvals",
  ]) {
    const response = await app.inject(url);
    assert.equal(response.statusCode, 200, url);
    assert.match(response.headers["content-type"], /text\/html/);
    assert.match(
      response.headers["content-security-policy"],
      /frame-ancestors 'none'/,
    );
    const csp = response.headers["content-security-policy"];
    assert.ok(
      csp
        .split(";")
        .some((rule) => rule.trim() === "img-src 'self' data: blob: https:"),
    );
    assert.ok(
      csp.split(";").some((rule) => rule.trim() === "script-src 'self'"),
    );
    assert.ok(
      csp.split(";").some((rule) => rule.trim() === "style-src 'self'"),
    );
    assert.match(response.body, /nas-hub console/);
  }
  const frame = await app.inject("/terminal-frame.html");
  assert.match(frame.body, /Terminal/);
  assert.match(
    frame.headers["content-security-policy"],
    /style-src 'self' 'unsafe-inline'/,
  );
  assert.match(
    frame.headers["content-security-policy"],
    /frame-ancestors 'self'/,
  );
  assert.match((await app.inject("/assets/app.js")).body, /console.log/);
  for (const url of [
    "/api",
    "/api/v1/unknown",
    "/health/subpath",
    "/assets/not-a-file.js",
  ]) {
    const response = await app.inject(url);
    assert.equal(response.statusCode, 404);
    assert.deepEqual(response.json(), { error: "Route not found" });
  }
  assert.deepEqual((await app.inject("/health")).json(), { ok: true });
  assert.equal((await app.inject("/api/v1/catalog")).statusCode, 401);
  for (const [token, role] of [
    [admin, "human_admin"],
    [agent, "agent"],
  ]) {
    const response = await app.inject({
      url: "/api/v1/catalog",
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), []);
    assert.equal(response.headers["x-nashub-role"], role);
    assert.equal(response.headers["x-nashub-mode"], "mock");
    assert.equal(response.headers["cache-control"], "no-store");
  }
});

test("terminal detail snapshots immediately replace or remove the corresponding list row", () => {
  const rows = [
    { run_id: "run_a", status: "running" },
    { run_id: "run_b", status: "queued" },
  ];
  const result = { run_id: "run_a", status: "succeeded" };
  assert.deepEqual(reconcileRunRows(rows, result, ""), [result, rows[1]]);
  assert.deepEqual(reconcileRunRows(rows, result, "running"), [rows[1]]);
  assert.deepEqual(reconcileRunRows(rows, undefined, ""), rows);
});
