import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { WebSocket } from "ws";
import { createServer } from "../dist/api.js";
import { terminalSpawner } from "../dist/terminal/shell.js";

const tools = fileURLToPath(new URL("./fixtures/tools/", import.meta.url));
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const admin = "fixture_terminal_admin_0123456789";
const agent = "fixture_terminal_agent_0123456789";
const headers = (token) => ({ authorization: "Bearer " + token });

async function fixture(context, enabled) {
  const directory = await mkdtemp(join(tmpdir(), "loom-terminal-"));
  const app = createServer({
    data: join(directory, "hub"),
    tools,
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
    const { origin, ticket } = await fixture(context, true);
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
