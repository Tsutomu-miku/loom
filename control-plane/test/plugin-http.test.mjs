import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "../dist/api.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const token = "loom_fixture_admin_1234567890";

test("plugin responses preserve bytes and SSE, enforce route-specific limits, and broadcast sanitized run events", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "loom-routes-"));
  const plugin = join(dir, "sample");
  await mkdir(plugin);
  const profile = join(dir, "profile.yaml");
  await writeFile(
    profile,
    JSON.stringify({
      api_version: "hub-profile/v1",
      name: "test",
      plugins: [{ id: "sample", source: plugin, enabled: true }],
    }),
  );
  await writeFile(
    join(plugin, "plugin.yaml"),
    JSON.stringify({
      api_version: "hub-plugin/v1",
      id: "sample",
      name: "Fixture",
      version: "1.0.0",
      description: "Loom HTTP fixture",
      host: { entry: "host.mjs" },
    }),
  );
  await writeFile(
    join(plugin, "host.mjs"),
    `
    export function apply(ctx) {
      ctx.registerRoute({ method: "GET", path: "/deep/files/:filename", handler: ({params}) => ({
        raw: Buffer.from([0,1,255]), headers: {"Content-Disposition": "attachment", "Set-Cookie": "forbidden=yes"},
        contentType: "application/octet-stream", status: params.filename === "file.png" ? 200 : 404
      }) });
      ctx.registerRoute({ method: "GET", path: "/events", handler: () => ({ raw: new Response(
        new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("data: ready\\n\\n")); c.close(); } }),
        {headers: {"Content-Type": "text/event-stream", "Cache-Control": "no-store"}}
      ) }) });
      ctx.registerRoute({ method: "POST", path: "/incoming/:id",
        signedWebhook: ({id}) => id === "one" ? "signed_fixture_key" : undefined,
        handler: ({actor,body}) => ({body:{hook:!actor,text:body.text}}),
      });
      for (const path of ["/hook/:id", "/hook/:id/:secret"]) {
        ctx.registerRoute({ method: "POST", path,
          webhookToken: ({id}) => id === "one" ? "a".repeat(64) : undefined,
          handler: ({actor,body,params,accessScope}) => ({body:{hook:!actor, text:body.text, params, accessScope}}),
        });
      }
      ctx.registerRoute({ method: "GET", path: "/received", handler: () => ({ body: ctx.kv.get("events") ?? [] }) });
      for (const type of ["core.run.failed", "core.approval.requested"]) {
        ctx.events.on(type, event => ctx.kv.set("events", [...(ctx.kv.get("events") ?? []), event]));
      }
      for (const [path, maxBodyBytes] of [["/standard", undefined], ["/upload", 1024 * 1024]]) {
        ctx.registerRoute({ method: "POST", path, maxBodyBytes, handler: ({body}) => ({body: {size: body.blob.length}}) });
      }
      for (const [id, risk] of [["failure", "read"], ["approval", "confirm"]]) {
        ctx.registerAction({ id, name: id, description: id, risk, timeout_seconds: 3,
          input_schema: {type: "object"}, handler: () => ({ok: false, summary: "contains-sensitive-result"}) });
      }
    }
  `,
  );
  const app = createServer({
    data: dir,
    tools: join(root, "tools"),
    profile,
    mock: true,
    toolConfig: {},
    identities: [
      { token, identity: { role: "human_admin", actor: "human:admin" } },
    ],
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const send = (path, options = {}) =>
    app.inject({
      url: "/api/v1" + path,
      ...options,
      headers: { authorization: "Bearer " + token, ...options.headers },
    });
  const file = await send("/p/sample/deep/files/file.png");
  assert.equal(file.statusCode, 200, file.body);
  assert.deepEqual(file.rawPayload, Buffer.from([0, 1, 255]));
  assert.equal(file.headers["content-disposition"], "attachment");
  assert.equal(file.headers["set-cookie"], undefined);
  assert.equal((await send("/p/sample/deep/files/file..png")).statusCode, 404);
  assert.equal((await send("/p/sample/deep/files/file%2epng")).statusCode, 404);
  assert.equal(
    (await send("/p/sample/events", { headers: { authorization: "" } }))
      .statusCode,
    401,
  );
  const inbound = '{ "text": "signed", "order": [3, 2, 1] }';
  const signature =
    "sha1=" +
    createHmac("sha1", "signed_fixture_key").update(inbound).digest("hex");
  const webhook = (payload, headers = {}, target = "one") =>
    send("/p/sample/incoming/" + target, {
      method: "POST",
      payload,
      headers: {
        authorization: "",
        "content-type": "application/json",
        ...headers,
      },
    });
  assert.equal((await webhook(inbound)).statusCode, 401);
  assert.equal(
    (await webhook(inbound, { "x-signature": signature }, "other")).statusCode,
    401,
  );
  assert.equal(
    (
      await webhook(JSON.stringify(JSON.parse(inbound)), {
        "x-signature": signature,
      })
    ).statusCode,
    401,
  );
  assert.deepEqual(
    (await webhook(inbound, { "x-signature": signature })).json(),
    { hook: true, text: "signed" },
  );
  const stream = await send("/p/sample/events");
  assert.match(stream.headers["content-type"], /^text\/event-stream/);
  assert.equal(stream.body, "data: ready\n\n");

  const secret = "a".repeat(64);
  const endpoint = "/p/sample/hook/one";
  const post = (path, headers, payload = { text: "hello" }) =>
    send(path, {
      method: "POST",
      payload,
      headers: { authorization: "", ...headers },
    });
  const byHeader = await post(endpoint, { "x-webhook-token": secret });
  assert.equal(byHeader.statusCode, 200, byHeader.body);
  assert.deepEqual(byHeader.json(), {
    hook: true,
    text: "hello",
    params: { id: "one" },
    accessScope: "lan",
  });
  const byPath = await app.inject({
    method: "POST",
    url: "/api/v1" + endpoint + "/" + secret,
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-proto": "https",
    },
    payload: "text=Hello+World",
  });
  assert.deepEqual(byPath.json(), {
    hook: true,
    text: "Hello World",
    params: { id: "one" },
    accessScope: "public",
  });
  assert.equal(byPath.headers["cache-control"], "no-store");
  assert.equal(
    (await post(endpoint, { authorization: "Bearer " + secret })).statusCode,
    200,
  );
  assert.equal((await post(endpoint + "?secret=" + secret)).statusCode, 401);
  assert.equal(
    (await post(endpoint, { authorization: "Bearer " + token })).statusCode,
    401,
  );
  assert.equal(
    (await post(endpoint, { "x-webhook-token": "b".repeat(64) })).statusCode,
    401,
  );
  assert.equal(
    (await post("/p/sample/hook/other", { "x-webhook-token": secret }))
      .statusCode,
    401,
  );
  assert.equal(
    (
      await post(
        endpoint,
        { "x-webhook-token": secret },
        { text: "x".repeat(128 * 1024) },
      )
    ).statusCode,
    413,
  );
  assert.equal(
    (await send("/plugins", { headers: { authorization: "Bearer " + secret } }))
      .statusCode,
    401,
  );
  assert.equal(
    (
      await send("/p/sample/received", {
        headers: { authorization: "Bearer " + secret },
      })
    ).statusCode,
    401,
  );

  const payload = { blob: "a".repeat(550000) };
  assert.equal(
    (await send("/p/sample/standard", { method: "POST", payload })).statusCode,
    413,
  );
  assert.equal(
    (await send("/p/sample/upload", { method: "POST", payload })).json().size,
    550000,
  );
  assert.equal(
    (
      await send("/p/sample/upload", {
        method: "POST",
        payload: { blob: "a".repeat(1100000) },
      })
    ).statusCode,
    413,
  );
  for (const id of ["approval", "failure"]) {
    const run = await send("/actions/sample." + id + "/invoke", {
      method: "POST",
      payload: { input: { ignored: "contains-sensitive-result" } },
    });
    assert.ok(run.statusCode < 300, run.body);
  }
  let events;
  for (let attempt = 0; attempt < 30; attempt++) {
    events = (await send("/p/sample/received")).json();
    if (events.length === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.deepEqual(
    events.map((event) => event.type),
    ["core.approval.requested", "core.run.failed"],
  );
  assert.ok(events.every((event) => event.source === "core"));
  assert.doesNotMatch(JSON.stringify(events), /contains-sensitive-result/);
});
