import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { WebSocket } from "ws";
import { createServer } from "../dist/api.js";
import {
  openShell,
  terminalSpawner,
} from "../dist/plugins/core-terminal/shell.js";

const tools = fileURLToPath(new URL("./fixtures/tools/", import.meta.url));
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const admin = "fixture_terminal_admin_0123456789";
const agent = "fixture_terminal_agent_0123456789";
const headers = (token) => ({ authorization: "Bearer " + token });

async function fixture(context, enabled, withPlugin = false) {
  const directory = await mkdtemp(join(tmpdir(), "loom-terminal-"));
  const plugin = join(directory, "socket-fixture");
  const profile = withPlugin ? join(directory, "profile.yaml") : undefined;
  if (profile) {
    await mkdir(plugin);
    await writeFile(
      join(plugin, "plugin.yaml"),
      JSON.stringify({
        api_version: "hub-plugin/v1",
        id: "socket-fixture",
        name: "Socket fixture",
        version: "1.0.0",
        description: "Socket fixture",
        host: { entry: "host.mjs" },
      }),
    );
    await writeFile(
      join(plugin, "host.mjs"),
      `export function apply(ctx) {
      ctx.registerWebSocket({ path: "/echo", connect(socket, { actor, payload }) {
        socket.send(JSON.stringify({ actor: actor.actor, payload }));
        socket.on("message", data => socket.send(data.toString()));
      } });
    }`,
    );
    await writeFile(
      profile,
      JSON.stringify({
        api_version: "hub-profile/v1",
        name: "socket-fixture",
        plugins: [{ id: "socket-fixture", source: plugin }],
      }),
    );
  }
  const app = createServer({
    data: join(directory, "hub"),
    tools,
    profile,
    mock: false,
    terminal: enabled,
    toolConfig: {},
    identities: [
      { token: admin, identity: { actor: "human:admin", role: "human_admin" } },
      { token: agent, identity: { actor: "agent:test", role: "agent" } },
    ],
  });
  context.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const ticket = async (node, token = admin, browserOrigin = origin) =>
    app.inject({
      method: "POST",
      url: "/api/v1/terminal/ticket",
      headers: { ...headers(token), origin: browserOrigin },
      payload: { node_id: node },
    });
  return { app, directory, origin, ticket };
}

function connect(origin, ticket, browserOrigin = origin) {
  return new WebSocket(
    origin.replace("http:", "ws:") + "/api/v1/terminal/connect",
    ["loom-terminal", ticket],
    { origin: browserOrigin, handshakeTimeout: 3000 },
  );
}

async function rejected(origin, ticket, status, browserOrigin) {
  const socket = connect(origin, ticket, browserOrigin);
  const [error] = await once(socket, "error");
  assert.match(error.message, new RegExp("response: " + status));
}

async function until(predicate) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await delay(25);
  }
  assert.fail("Terminal event did not arrive");
}

async function open(context, origin, ticket) {
  const socket = connect(origin, ticket);
  context.after(() => socket.terminate());
  const state = { events: [], output: "" };
  const send = (message) => socket.send(JSON.stringify(message));
  socket.on("message", (raw) => {
    const event = JSON.parse(raw);
    state.events.push(event);
    if (event.type !== "output") return;
    state.output += event.data;
    if (socket.readyState === WebSocket.OPEN)
      send({ type: "ack", size: event.data.length });
  });
  await once(socket, "open");
  send({ type: "start", cols: 80, rows: 24 });
  await until(() => state.events.some(({ type }) => type === "ready"));
  return { send, state, socket };
}

const enter = (send, data) => send({ type: "input", data: data + "\r" });

test(
  "terminal launches an interactive login shell and inherits only permitted proxy and login variables",
  { skip: process.platform === "win32" },
  (context) => {
    for (const [key, value] of Object.entries({
      HTTP_PROXY: "http://proxy.invalid:8080",
      https_proxy: "http://proxy.invalid:8081",
      LOOM_ADMIN_TOKEN: "fixture-secret",
    })) {
      const old = process.env[key];
      process.env[key] = value;
      context.after(() => {
        if (old === undefined) delete process.env[key];
        else process.env[key] = old;
      });
    }
    let invocation;
    openShell(
      (shell, args, options) => {
        invocation = { args, options };
        return {
          onData: () => ({ dispose() {} }),
          onExit: () => ({ dispose() {} }),
        };
      },
      { cols: 80, rows: 24 },
      () => {},
    );
    assert.deepEqual(invocation.args, ["-il"]);
    assert.equal(
      invocation.options.env.HTTP_PROXY,
      "http://proxy.invalid:8080",
    );
    assert.equal(
      invocation.options.env.https_proxy,
      "http://proxy.invalid:8081",
    );
    assert.equal(invocation.options.env.LOOM_ADMIN_TOKEN, undefined);
  },
);

test("terminal endpoints deny agent tokens and disabled targets", async (context) => {
  const { app, origin, ticket } = await fixture(context, false);
  assert.equal((await ticket("local", agent)).statusCode, 403);
  assert.equal((await ticket("local")).statusCode, 503);
  const devices = await app.inject({
    url: "/api/v1/terminal/targets",
    headers: headers(admin),
  });
  assert.deepEqual(
    devices.json().map(({ id, available }) => [id, available]),
    [["local", false]],
  );
  await rejected(origin, "0".repeat(64), 403);
});

test("plugin WebSockets use scoped one-use tickets and close on reload", async (context) => {
  const { app, origin } = await fixture(context, false, true);
  const issue = (token) =>
    app.inject({
      method: "POST",
      url: "/api/v1/p/socket-fixture/_socket-ticket",
      headers: { ...headers(token), origin },
      payload: { path: "/echo", payload: { probe: "ready" } },
    });
  assert.equal((await issue(agent)).statusCode, 403);
  const { path, protocol, ticket } = (await issue(admin)).json();
  const url = origin.replace("http:", "ws:") + path;
  const bad = new WebSocket(url, [protocol, ticket], {
    origin: "https://unrelated.example",
  });
  const [error] = await once(bad, "error");
  assert.match(error.message, /403/);
  const socket = new WebSocket(url, [protocol, ticket], { origin });
  context.after(() => socket.terminate());
  const [opened] = await once(socket, "message");
  assert.deepEqual(JSON.parse(opened), {
    actor: "human:admin",
    payload: { probe: "ready" },
  });
  const echo = once(socket, "message");
  socket.send("echo");
  assert.equal((await echo)[0].toString(), "echo");
  const replay = new WebSocket(url, [protocol, ticket], { origin });
  assert.match((await once(replay, "error"))[0].message, /403/);
  const closed = once(socket, "close");
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/v1/catalog/reload",
        headers: headers(admin),
        payload: {},
      })
    ).statusCode,
    200,
  );
  await closed;
});

const realPty =
  process.platform === "linux" && !!terminalSpawner({ terminal: true });

test(
  "local terminal handles control keys, resize, exit and ticket replay",
  { skip: !realPty },
  async (context) => {
    const previous = process.env.LOOM_ADMIN_TOKEN;
    process.env.LOOM_ADMIN_TOKEN = admin;
    context.after(() => {
      if (previous === undefined) delete process.env.LOOM_ADMIN_TOKEN;
      else process.env.LOOM_ADMIN_TOKEN = previous;
    });
    const { origin, ticket, directory } = await fixture(context, true);
    const issued = await ticket("local");
    assert.equal(issued.statusCode, 200);
    assert.equal(issued.headers["cache-control"], "no-store");
    const value = issued.json().ticket;
    await rejected(origin, value, 403, "https://unrelated.example");
    const { send, state, socket } = await open(context, origin, value);
    await rejected(origin, value, 403);
    send({ type: "resize", rows: 37, cols: 109 });
    enter(send, 'test -t 0 && test -z "$LOOM_ADMIN_TOKEN" && stty size');
    await until(() => state.output.includes("37 109"));
    enter(send, "PS1='loom-fixture> '");
    const prompt = () => state.output.endsWith("loom-fixture> ");
    await until(prompt);
    enter(send, `sh -c 'printf "sleep-%s\\n" ready; exec sleep 30'`);
    await until(() => state.output.includes("sleep-ready"));
    send({ type: "input", data: "\u0003" });
    await until(prompt);
    enter(send, "printf 'ctrl-%s\\n' 'works'");
    await until(() => state.output.includes("ctrl-works"));
    const closed = once(socket, "close");
    enter(send, "exit 19");
    await closed;
    assert.ok(
      state.events.some(({ type, code }) => type === "exit" && code === 19),
    );
    const audit = (
      await readFile(join(directory, "hub", "terminal-audit.ndjson"), "utf8")
    )
      .trim()
      .split("\n")
      .map(JSON.parse);
    assert.deepEqual(
      audit.map(({ event, node_id, actor, exit_code }) => [
        event,
        node_id,
        actor,
        exit_code,
      ]),
      [
        ["opened", "local", "human:admin", null],
        ["closed", "local", "human:admin", 19],
      ],
    );
    assert.equal(audit[0].session_id, audit[1].session_id);
  },
);

test(
  "remote terminal runs on an opted-in node and closes when the browser disconnects",
  { skip: !realPty },
  async (context) => {
    const { app, directory, origin, ticket } = await fixture(context, false);
    const { token } = app.hub.nodes.create(
      "remote-terminal",
      "Remote terminal",
      [],
    );
    const tokenFile = join(directory, "token");
    await writeFile(tokenFile, token, { mode: 0o600 });
    const node = spawn(
      process.execPath,
      [
        cli,
        "node",
        "--hub",
        origin,
        "--token-file",
        tokenFile,
        "--data-dir",
        join(directory, "node"),
        "--tools-dir",
        tools,
      ],
      {
        env: {
          ...process.env,
          LOOM_TERMINAL: "1",
          LOOM_MOCK: "0",
          SHELL: "/bin/sh",
        },
        stdio: "ignore",
      },
    );
    const stopped = once(node, "exit");
    context.after(async () => {
      node.kill();
      await stopped;
    });
    await until(() =>
      app.hub.nodes.online().some(({ link }) => link.terminalAvailable),
    );
    const response = await ticket("remote-terminal");
    assert.equal(response.statusCode, 200);
    const { send, state, socket } = await open(
      context,
      origin,
      response.json().ticket,
    );
    enter(send, "printf 'remote-%s\\n' \"$$\"");
    let pid;
    await until(() => {
      pid = /remote-(\d+)/.exec(state.output)?.[1];
      return pid;
    });
    assert.doesNotThrow(() => process.kill(Number(pid), 0));
    const closed = once(socket, "close");
    socket.close();
    await closed;
    await until(() => {
      try {
        process.kill(Number(pid), 0);
        return false;
      } catch (error) {
        assert.equal(error.code, "ESRCH");
        return true;
      }
    });
  },
);
