import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import test from "node:test";
import { WebSocket, WebSocketServer } from "../node_modules/ws/wrapper.mjs";
import { createServer } from "../dist/api.js";
import {
  accessScope,
  billingPeriod,
  TrafficMeter,
} from "../dist/gateway/traffic.js";
import { Gateway } from "../dist/gateway/service.js";
import {
  permittedAddress,
  resolveTarget,
  targetUrl,
} from "../dist/gateway/targets.js";

const admin = "fixture-loom-gateway-admin-token";
const runner = "fixture-loom-agent-without-admin";
const browserId = "a".repeat(32);
const forwarded = {
  "x-forwarded-for": "203.0.113.42",
  "x-forwarded-proto": "https",
};
async function fixture(t) {
  const data = await mkdtemp(join(tmpdir(), "loom-gateway-"));
  const ip = Object.values(networkInterfaces())
    .flat()
    .find(
      (row) =>
        row &&
        row.family === "IPv4" &&
        !row.internal &&
        permittedAddress(row.address),
    )?.address;
  const records = [];
  const upstream = createHttpServer(async (req, res) => {
    let received = 0;
    for await (const part of req) received += part.length;
    records.push({
      path: req.url,
      cookies: req.headers.cookie,
      auth: req.headers.authorization,
    });
    if (req.url === "/base/redirect") {
      res.writeHead(302, {
        location: "/base/next?x=1",
        "set-cookie": [
          "my_login=abc; Domain=example.test; Path=/",
          "loom_proxy_session=overflow; Path=/",
          "nashub_modules=overflow; path=/",
        ],
        "service-worker-allowed": "/",
        "clear-site-data": '"cookies"',
      });
      res.end();
      return;
    }
    const body =
      req.url === "/base/large"
        ? Buffer.alloc(received + 777, 0x41)
        : Buffer.from("OK");
    res.writeHead(200, { "content-type": "application/octet-stream" });
    for (let point = 0; point < body.length; point += 32_768)
      res.write(body.subarray(point, point + 32_768));
    res.end();
  });
  const ws = new WebSocketServer({ noServer: true });
  upstream.on("upgrade", (req, socket, head) =>
    ws.handleUpgrade(req, socket, head, (peer) => {
      records.push({ path: req.url, cookies: req.headers.cookie });
      peer.on("message", (data) => peer.send(data.toString()));
    }),
  );
  upstream.listen(0, "0.0.0.0");
  await once(upstream, "listening");
  const body = join(data, "tools");
  await mkdir(body);
  const app = createServer({
    data,
    tools: body,
    mock: true,
    toolConfig: {},
    identities: [
      {
        token: admin,
        identity: { actor: "human:fixture", role: "human_admin" },
      },
      { token: runner, identity: { actor: "agent:fixture", role: "agent" } },
    ],
  });
  t.after(async () => {
    for (const peer of ws.clients) peer.terminate();
    await app.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
    await rm(data, { recursive: true, force: true });
  });
  const own = await app.listen({ host: "127.0.0.1", port: 0 });
  const send = (path, init) => fetch(own + path, init);
  async function session({
    token = admin,
    secure = false,
    method = "POST",
    id = browserId,
  } = {}) {
    return send("/api/v1/gateway/session", {
      method,
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
        ...(secure && forwarded),
      },
      body: JSON.stringify({ browserId: id }),
    });
  }
  return { app, own, ip, upstream, records, send, session };
}

test("proxy cookie is scoped and unauthenticated path responses are uniform", async (t) => {
  const { send, session } = await fixture(t);
  const one = await send("/proxy/nonexistent/"),
    two = await send("/proxy/");
  assert.equal(one.status, 401);
  assert.equal(two.status, 401);
  assert.equal(await one.text(), await two.text());
  assert.equal(one.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(one.headers.get("cache-control"), "no-store");
  assert.equal((await session({ token: runner })).status, 403);
  const response = await session({ secure: true });
  assert.ok(response.ok);
  const value = response.headers.get("set-cookie");
  assert.match(
    value,
    /^loom_proxy_session=[a-f0-9]{64}; HttpOnly; SameSite=Lax; Path=\/proxy\/; Max-Age=7200; Secure$/,
  );
  const signed = value.split(";")[0];
  assert.equal(
    (await send("/api/v1/catalog", { headers: { cookie: signed } })).status,
    401,
  );
  assert.equal(
    (await send("/proxy/nonexistent/", { headers: { cookie: signed } })).status,
    404,
  );
  assert.equal(
    (await session({ method: "DELETE", secure: true })).headers
      .get("set-cookie")
      .includes("Max-Age=0"),
    true,
  );
  assert.equal(
    (await send("/proxy/nonexistent/", { headers: { cookie: signed } })).status,
    401,
  );
});

test("proxy streams a large request, rewrites headers, maintains SSRF scope and gates WebSocket origins", async (t) => {
  const { app, own, ip, upstream, records, send, session } = await fixture(t);
  assert.ok(ip, "integration requires a private interface");
  const gateway = app.hub.kernel["graph"]["services"].get("gateway").value;
  await gateway.put(
    {
      slug: "media",
      name: "Media",
      targetUrl: "http://" + ip + ":" + upstream.address().port + "/base",
    },
    "human:fixture",
  );
  const signed = (await session()).headers.get("set-cookie").split(";")[0];
  const headers = {
    cookie: signed + "; nashub_modules=bad; my_login=abc",
    origin: own,
    authorization: "Bearer " + admin,
  };
  const redirect = await send("/proxy/media/redirect", {
    headers,
    redirect: "manual",
  });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "/proxy/media/next?x=1");
  assert.deepEqual(redirect.headers.getSetCookie(), [
    "my_login=abc; Path=/proxy/media/",
  ]);
  assert.equal(redirect.headers.get("service-worker-allowed"), null);
  assert.equal(redirect.headers.get("clear-site-data"), null);
  assert.match(
    redirect.headers.get("content-security-policy"),
    /sandbox allow-scripts allow-forms allow-downloads/,
  );
  assert.doesNotMatch(
    redirect.headers.get("content-security-policy"),
    /allow-same-origin/,
  );
  assert.match(
    redirect.headers.get("content-security-policy"),
    /worker-src 'none'/,
  );
  assert.deepEqual(records[0], {
    path: "/base/redirect",
    cookies: "my_login=abc",
    auth: undefined,
  });

  const upload = Buffer.alloc(900_001, 0x22);
  const response = await send("/proxy/media/large", {
    method: "POST",
    headers,
    body: upload,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.arrayBuffer()).byteLength, upload.length + 777);
  assert.equal(
    (
      await send("/proxy/media/large", {
        method: "POST",
        headers: { ...headers, origin: "https://untrusted.test" },
        body: "x",
      })
    ).status,
    403,
  );
  assert.equal((await send("/proxy/media/a%2fb", { headers })).status, 404);
  assert.equal(
    (
      await send("/proxy/media/", {
        headers: { ...headers, "sec-fetch-dest": "iframe" },
      })
    ).status,
    403,
  );
  assert.equal(
    (await send("/proxy/media/", { headers: { ...headers, ...forwarded } }))
      .status,
    404,
  );

  const wsUrl = own.replace("http:", "ws:") + "/proxy/media/live";
  const bad = new WebSocket(wsUrl, { headers: { ...headers, origin: "null" } });
  bad.on("error", () => {});
  await once(bad, "close").catch(() => {});
  assert.equal(records.filter((row) => row.path.endsWith("live")).length, 0);
  const socket = new WebSocket(wsUrl, { headers });
  await once(socket, "open");
  socket.send("hello");
  assert.equal((await once(socket, "message"))[0].toString(), "hello");
  socket.close();
  await once(socket, "close");
  assert.deepEqual(
    records.find((row) => row.path.endsWith("live")),
    { path: "/base/live", cookies: "my_login=abc" },
  );
});

test("public accounting includes bidirectional payload and only public proxy is stopped at quota", async (t) => {
  const { app, own, ip, upstream, send, session } = await fixture(t);
  const gateway = app.hub.kernel["graph"]["services"].get("gateway").value;
  await gateway.put(
    {
      slug: "files",
      name: "Files",
      targetUrl: "http://" + ip + ":" + upstream.address().port + "/base",
      allowPublic: true,
    },
    "human:fixture",
  );
  gateway.updateSettings(
    { publicEnabled: true, monthlyQuotaGb: 0.01 },
    "human:fixture",
  );
  const signed = (await session()).headers.get("set-cookie").split(";")[0];
  const headers = {
    cookie: signed,
    origin: own.replace("http:", "https:"),
    ...forwarded,
  };
  const response = await send("/proxy/files/large", {
    method: "POST",
    headers,
    body: Buffer.alloc(750_000),
  });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const report = gateway.traffic();
  const measured = report.apps.find((row) => row.appKey === "proxy:files");
  assert.ok(measured.ingressBytes >= 750_000);
  assert.ok(measured.egressBytes >= 750_777);
  assert.equal(
    report.estimatedCloudEgressBytes,
    report.ingressBytes + report.egressBytes,
  );
  await (
    await send("/proxy/files/large", {
      method: "POST",
      headers: { cookie: signed, origin: own },
      body: Buffer.alloc(900_000),
    })
  ).arrayBuffer();
  assert.deepEqual(
    gateway.traffic().apps.find((row) => row.appKey === "proxy:files"),
    measured,
  );

  gateway.updateSettings(
    { calibrationOffsetGb: 0.01, autoBlockOnQuota: true },
    "human:fixture",
  );
  assert.equal(gateway.traffic().blocked, true);
  assert.equal((await send("/proxy/files/", { headers })).status, 404);
  assert.equal(
    (await send("/proxy/files/", { headers: { cookie: signed } })).status,
    200,
  );
  assert.equal((await send("/health", { headers })).status, 200);
});

test("private target validation rejects metadata, core ports and mixed DNS answers", async () => {
  for (const value of [
    "http://localhost:3090",
    "http://127.0.0.1:3090",
    "http://[::1]:3090",
    "http://192.168.1.82:3081",
    "http://192.168.1.82:3082",
    "http://nas-docker-agent:8080",
    "http://user:pass@files.local",
  ])
    assert.throws(() => targetUrl(value), /permitted LAN/);
  for (const address of [
    "169.254.169.254",
    "168.63.129.16",
    "fd00:ec2::254",
    "224.1.2.3",
    "0.1.2.3",
    "::ffff:7f00:1",
  ])
    assert.equal(permittedAddress(address), false);
  await assert.rejects(
    resolveTarget(targetUrl("http://files.local"), async () => [
      { address: "192.168.1.5", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ]),
    /permitted LAN/,
  );
  assert.deepEqual(
    await resolveTarget(targetUrl("http://files.local:8001"), async () => [
      { address: "10.1.2.4", family: 4 },
    ]),
    { address: "10.1.2.4", port: 8001, host: "files.local" },
  );
  assert.equal(
    accessScope({
      socket: { remoteAddress: "172.20.0.5" },
      headers: forwarded,
    }),
    "lan",
  );
  assert.equal(
    accessScope({
      socket: { remoteAddress: "::ffff:127.0.0.1" },
      headers: forwarded,
    }),
    "public",
  );
});

test("traffic persists hourly buckets and resets calibration on the billing day", async (t) => {
  const data = await mkdtemp(join(tmpdir(), "gateway-traffic-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  let now = Date.UTC(2026, 11, 6, 15, 30);
  const clock = () => now;
  let meter = new TrafficMeter(data, clock),
    gateway = new Gateway(meter, clock);
  gateway.updateSettings(
    { resetDay: 7, monthlyQuotaGb: 100, calibrationOffsetGb: 2 },
    "human:fixture",
  );
  meter.add("loom:web", 1000, 9000);
  assert.equal(gateway.traffic().usedBytes, 2_000_010_000);
  assert.equal(gateway.traffic().period.id, "2026-11-07");
  gateway.stop();
  gateway.close();
  meter = new TrafficMeter(data, clock);
  gateway = new Gateway(meter, clock);
  try {
    assert.equal(gateway.traffic().estimatedCloudEgressBytes, 10_000);
    now += 3_600_000;
    assert.equal(billingPeriod(now, 7).id, "2026-12-07");
    assert.equal(gateway.traffic().settings.calibrationOffsetGb, 0);
    meter.add("loom:terminal", 900, 200);
    const report = gateway.traffic(30);
    assert.equal(report.usedBytes, 1_100);
    assert.equal(report.daily.filter((row) => row.bytes).length, 2);
    assert.equal(report.apps[0].appKey, "loom:terminal");
  } finally {
    gateway.stop();
    gateway.close();
  }
});
