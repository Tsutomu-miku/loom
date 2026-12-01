import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { WebSocketServer } from "ws";
import { z } from "zod";
import { HubError } from "../errors.js";
import type { Identity } from "../store.js";
import type { Kernel } from "./kernel.js";
import type { Upgrades } from "./upgrades.js";

const protocol = "loom-plugin";
const path =
  /^\/api\/v1\/p\/([a-z][a-z0-9-]{1,63})\/ws(\/[a-zA-Z0-9_-]{1,64})$/;
const requestBody = z
  .object({
    path: z.string().regex(/^\/[a-zA-Z0-9_-]{1,64}$/),
    payload: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

export function registerPluginWebSockets(
  app: FastifyInstance,
  kernel: Kernel,
  upgrades: Upgrades,
  authenticate: (request: FastifyRequest, admin: true) => Identity,
) {
  type Entry = NonNullable<ReturnType<Kernel["webSocket"]>>;
  type Ticket = {
    plugin: string;
    origin: string;
    expires: number;
    path: string;
    entry: Entry;
    actor: Identity;
    payload: Record<string, unknown>;
  };
  const tickets = new Map<string, Ticket>();
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 64 * 1024,
    handleProtocols: (offered) => (offered.has(protocol) ? protocol : false),
  });
  app.post(
    "/api/v1/p/:id/_socket-ticket",
    { bodyLimit: 64 * 1024 },
    (request, reply) => {
      const actor = authenticate(request, true);
      const { id: plugin } = z.object({ id: z.string() }).parse(request.params);
      const body = requestBody.parse(request.body);
      const entry = kernel.webSocket(plugin, body.path);
      if (!entry || entry.signal.aborted)
        throw new HubError(404, "Plugin WebSocket not found");
      const { origin } = request.headers;
      if (!origin || !/^https?:\/\/[^/\s]+$/.test(origin))
        throw new HubError(403, "Plugin WebSocket requires a browser origin");
      const now = Date.now();
      for (const [token, ticket] of tickets)
        if (ticket.expires <= now) tickets.delete(token);
      if (tickets.size >= 64)
        throw new HubError(429, "Too many WebSocket tickets");
      const ticket = randomBytes(32).toString("hex");
      tickets.set(ticket, {
        plugin,
        origin,
        expires: now + 30_000,
        entry,
        actor,
        ...body,
      });
      return reply.header("Cache-Control", "no-store").send({
        ticket,
        path: `/api/v1/p/${plugin}/ws${body.path}`,
        protocol,
      });
    },
  );
  const unregister = upgrades.register((request, socket, head) => {
    const match = path.exec(request.url ?? "");
    if (!match) return false;
    const [, plugin, target] = match;
    const offered = request.headers["sec-websocket-protocol"]
      ?.split(",")
      .map((s) => s.trim());
    const token =
      offered?.length === 2 && offered[0] === protocol ? offered[1] : undefined;
    const ticket = token ? tickets.get(token) : undefined;
    if (
      !token ||
      !ticket ||
      ticket.plugin !== plugin ||
      ticket.path !== target ||
      ticket.origin !== request.headers.origin ||
      ticket.expires <= Date.now() ||
      ticket.entry !== kernel.webSocket(ticket.plugin, ticket.path) ||
      ticket.entry.signal.aborted ||
      wss.clients.size >= 64
    ) {
      socket.end(
        "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      return true;
    }
    tickets.delete(token);
    wss.handleUpgrade(request, socket, head, (ws) => {
      const scope = new AbortController();
      const stop = () => ws.terminate();
      ticket.entry.signal.addEventListener("abort", stop, { once: true });
      ws.once("close", () => {
        ticket.entry.signal.removeEventListener("abort", stop);
        scope.abort();
      });
      ws.on("error", stop);
      if (ticket.entry.signal.aborted) return stop();
      void Promise.resolve()
        .then(() => {
          if (!scope.signal.aborted)
            return ticket.entry.route.connect(ws, {
              actor: ticket.actor,
              payload: ticket.payload,
              signal: scope.signal,
            });
        })
        .catch(stop);
    });
    return true;
  });
  app.addHook("preClose", async () => {
    unregister();
    tickets.clear();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  });
}
