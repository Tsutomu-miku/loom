import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import { z } from "zod";
import type { Config } from "../../config.js";
import type { Identity } from "../../store.js";
import { HubError } from "../../errors.js";
import type { NodeRegistry } from "../../nodes/registry.js";
import { nodeId } from "../../nodes/protocol.js";
import {
  terminalEvent,
  terminalLimit,
  terminalMessage,
  terminalPath,
  terminalProtocol,
} from "./protocol.js";
import type {
  TerminalEvent,
  TerminalSession,
  TerminalSize,
} from "./protocol.js";
import { openShell, terminalSpawner } from "./shell.js";

const ticketExpiry = 30_000;
const idleTime = 15 * 60_000;
const flowPause = 256 * 1024;
const flowResume = 64 * 1024;
const maxBacklog = 1024 * 1024;
const ticketRequest = z.object({
  node_id: z.union([z.literal("local"), nodeId]),
});
type Open = (
  size: TerminalSize,
  emit: (event: TerminalEvent) => void,
) => TerminalSession;

function attach(
  ws: WebSocket,
  open: Open,
  audit: (event: "opened" | "closed", exitCode: number | null) => void,
) {
  let session: TerminalSession | undefined;
  let lastActivity = Date.now();
  let lastPong = lastActivity;
  let waiting = 0;
  let paused = false;
  let closing = false;
  let opened = false;
  let exitCode: number | null = null;

  function cleanup() {
    if (closing) return;
    closing = true;
    clearInterval(watchdog);
    clearTimeout(startTimeout);
    try {
      session?.close();
    } finally {
      if (opened) {
        try {
          audit("closed", exitCode);
        } catch {
          console.error("Unable to persist terminal closure");
        }
      }
    }
  }
  function fail(code: Extract<TerminalEvent, { type: "error" }>["code"]) {
    report({ type: "error", code });
  }
  function report(event: TerminalEvent) {
    if (closing) return;
    if (event.type === "ready") {
      clearTimeout(startTimeout);
      try {
        audit("opened", null);
      } catch {
        return fail("unavailable");
      }
      opened = true;
    }
    if (event.type === "exit") exitCode = event.code;
    if (event.type === "output") {
      if (!event.data) return;
      waiting += event.data.length;
      if (waiting > maxBacklog || ws.bufferedAmount > maxBacklog)
        return fail("overflow");
      if (!paused && waiting >= flowPause) {
        paused = true;
        try {
          session?.control({ type: "flow", paused });
        } catch {
          return fail("disconnected");
        }
      }
    }
    ws.send(JSON.stringify(event));
    if (event.type === "exit" || event.type === "error") {
      cleanup();
      ws.close();
    }
  }
  const startTimeout = setTimeout(() => {
    fail("unavailable");
  }, 10_000).unref();
  const watchdog = setInterval(() => {
    const now = Date.now();
    if (now - lastPong >= 45_000) ws.terminate();
    else if (now - lastActivity >= idleTime) fail("idle");
    else ws.ping();
  }, 15_000).unref();
  ws.on("pong", () => {
    lastPong = Date.now();
  });
  ws.on("error", () => ws.terminate());
  ws.once("close", cleanup);
  ws.on("message", (raw, binary) => {
    if (closing) return;
    let command: z.infer<typeof terminalMessage>;
    try {
      if (binary) throw Error("Expected text");
      command = terminalMessage.parse(JSON.parse(raw.toString()));
      if (
        (command.type === "start") === !!session ||
        (command.type === "ack" && command.size > waiting)
      )
        throw Error("Invalid terminal state");
    } catch {
      cleanup();
      ws.close(1008);
      return;
    }
    if (command.type === "start") {
      try {
        session = open({ cols: command.cols, rows: command.rows }, report);
      } catch {
        fail("unavailable");
      }
      return;
    }
    try {
      if (command.type === "ack") {
        waiting -= command.size;
        if (paused && waiting <= flowResume) {
          paused = false;
          session?.control({ type: "flow", paused });
        }
      } else {
        lastActivity = Date.now();
        session?.control(command);
      }
    } catch {
      fail("disconnected");
    }
  });
}

export function registerTerminal(
  app: FastifyInstance,
  config: Config,
  nodes: NodeRegistry,
  authenticate: (request: FastifyRequest, admin?: boolean) => Identity,
) {
  const spawn = terminalSpawner(config);
  const tickets = new Map<
    string,
    { node: string; origin: string; expires: number; actor: string }
  >();
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 64 * 1024,
    handleProtocols: (protocols) =>
      protocols.has(terminalProtocol) ? terminalProtocol : false,
  });
  const openForNode = (node: string): Open | undefined => {
    if (node === "local")
      return (
        spawn &&
        ((size, emit) => {
          const shell = openShell(spawn, size, emit);
          queueMicrotask(() => emit({ type: "ready" }));
          return shell;
        })
      );
    const remote = nodes
      .online()
      .find(({ node: target }) => target.id === node);
    if (!remote) return;
    const { link } = remote;
    if (link.streams.has("terminal"))
      return (size, emit) => {
        const stream = link.openStream(
          "terminal",
          size,
          (data) => {
            const event = terminalEvent.safeParse(data);
            emit(
              event.success
                ? event.data
                : { type: "error", code: "unavailable" },
            );
          },
          () => emit({ type: "error", code: "disconnected" }),
        );
        return { control: stream.input, close: stream.close };
      };
    if (link.terminalAvailable)
      return (size, emit) => link.openLegacyTerminal(size, emit);
  };
  app.get("/api/v1/terminal/targets", (request, reply) => {
    authenticate(request, true);
    const available = new Set(
      nodes
        .online()
        .filter(
          ({ link }) => link.streams.has("terminal") || link.terminalAvailable,
        )
        .map(({ node }) => node.id),
    );
    if (spawn) available.add("local");
    return reply.header("Cache-Control", "no-store").send(
      nodes.list().map(({ id, name, status }) => ({
        id,
        name,
        status,
        available: available.has(id),
      })),
    );
  });
  app.post("/api/v1/terminal/ticket", (request, reply) => {
    const { actor } = authenticate(request, true);
    const { node_id } = ticketRequest.parse(request.body);
    const origin = request.headers.origin;
    if (!origin || !/^https?:\/\/[^/\s]+$/.test(origin))
      throw new HubError(403, "Terminal requires a browser origin");
    if (!openForNode(node_id))
      throw new HubError(503, "Terminal unavailable on this device");
    const now = Date.now();
    for (const [token, ticket] of tickets)
      if (ticket.expires <= now) tickets.delete(token);
    if (tickets.size >= 64)
      throw new HubError(429, "Too many terminal requests");
    const ticket = randomBytes(32).toString("hex");
    tickets.set(ticket, {
      node: node_id,
      origin,
      expires: now + ticketExpiry,
      actor,
    });
    return reply.header("Cache-Control", "no-store").send({ ticket });
  });
  app.addHook("preClose", async () => {
    tickets.clear();
    for (const socket of wss.clients) socket.terminate();
    wss.close();
  });
  return (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (request.url?.split("?", 1)[0] !== terminalPath) return false;
    const protocols = request.headers["sec-websocket-protocol"]
      ?.split(",")
      .map((name) => name.trim());
    const token =
      protocols?.length === 2 && protocols[0] === terminalProtocol
        ? protocols[1]
        : undefined;
    const ticket = token && tickets.get(token);
    if (
      request.url !== terminalPath ||
      !token ||
      !ticket ||
      ticket.expires <= Date.now() ||
      request.headers.origin !== ticket.origin
    ) {
      socket.end(
        "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      return true;
    }
    tickets.delete(token);
    if (wss.clients.size >= terminalLimit) {
      socket.end(
        "HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      return true;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      const id = randomUUID();
      attach(
        ws,
        (size, emit) => {
          const open = openForNode(ticket.node);
          if (!open) throw Error("Terminal unavailable");
          return open(size, emit);
        },
        (event, exit_code) => {
          appendFileSync(
            join(config.data, "terminal-audit.ndjson"),
            JSON.stringify({
              session_id: id,
              node_id: ticket.node,
              actor: ticket.actor,
              event,
              at: new Date().toISOString(),
              exit_code,
            }) + "\n",
            { mode: 0o600 },
          );
        },
      );
    });
    return true;
  };
}
