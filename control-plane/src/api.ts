import { Readable } from "node:stream";
import { createServer as httpServer } from "node:http";
import type { Server } from "node:http";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { Config } from "./config.js";
import { Hub, HubError } from "./hub.js";
import { waitForRun } from "./wait-run.js";
import { registerPluginHttp } from "./kernel/http.js";
import { Upgrades } from "./kernel/upgrades.js";
import { registerPluginWebSockets } from "./kernel/websocket.js";
import { nativePlugins } from "./plugins/native.js";
import { registerGateway } from "./gateway/http.js";
import { edgePort } from "./gateway/edge.js";
import { Gateway } from "./gateway/service.js";
import {
  accessScope,
  loopback,
  meterHttp,
  TrafficMeter,
} from "./gateway/traffic.js";
import {
  catalogSchema,
  describeSchema,
  describeBatchSchema,
  draftSchema,
  getSchema,
  invokeSchema,
  invokeBatchSchema,
  listSchema,
} from "./protocol.js";

const queryBoolean = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();
const queryNumber = (schema: z.ZodType<number, number>) =>
  z.string().regex(/^\d+$/).transform(Number).pipe(schema).optional();
const index = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const runParams = getSchema.pick({ run_id: true });

export function createServer(config: Config, { edge = false } = {}) {
  let edgeRequest: ReturnType<typeof registerGateway> | undefined;
  const app = Fastify<Server>({
    logger: false,
    bodyLimit: 512 * 1024,
    forceCloseConnections: "idle",
    ...(config.edgeIngress &&
      !edge && {
        serverFactory: (handle) =>
          httpServer((request, response) => {
            if (!edgeRequest?.(request, response)) handle(request, response);
          }),
      }),
  });
  const gateway = edge
    ? undefined
    : new Gateway(new TrafficMeter(config.data), Date.now, config.edgeIngress);
  const hub = new Hub(
    config,
    () => {
      const address = app.server.address();
      if (!address || typeof address === "string") return undefined;
      const ipv6 = address.family === "IPv6";
      if (!["0.0.0.0", "127.0.0.1", "::", "::1"].includes(address.address))
        return undefined;
      return `http://${ipv6 ? "[::1]" : "127.0.0.1"}:${address.port}`;
    },
    gateway && new Map([["gateway", gateway]]),
  );
  const identity = (request: FastifyRequest, admin = false) => {
    const token = /^Bearer ([!-~]{24,512})$/i.exec(
      request.headers.authorization ?? "",
    )?.[1];
    const local =
      request.headers["x-forwarded-for"] === undefined &&
      request.headers.forwarded === undefined &&
      accessScope(request.raw) === "lan" &&
      loopback(request.raw.socket.remoteAddress);
    const actor = token ? hub.store.authenticate(token, local) : undefined;
    if (!actor) throw new HubError(401, "A valid bearer token is required");
    if (admin && actor.role !== "human_admin")
      throw new HubError(403, "Human administrator required");
    return actor;
  };
  app.addHook("onResponse", async (request, reply) => {
    if (reply.statusCode >= 500) {
      // Group by registered route family only. Webhook paths may include credentials.
      const family = request.routeOptions.url?.split("/")[3];
      hub.kernel.diagnostics.failure("http.server_error", {
        operation:
          family &&
          [
            "actions",
            "runs",
            "plugins",
            "nodes",
            "gateway",
            "p",
            "packs",
            "approvals",
          ].includes(family)
            ? family
            : "other",
        status: reply.statusCode,
        durationMs: reply.elapsedTime,
      });
    }
  });
  if (gateway) {
    const inbound = meterHttp(app, gateway.meter);
    const upgrades = new Upgrades(app.server, (request, socket, head) => {
      const port = edgePort(request, gateway);
      if (port === null) return;
      const slug = port === undefined ? undefined : gateway.atPort(port)?.slug;
      gateway.meter.watchSocket(
        socket,
        request,
        head,
        port === undefined ? undefined : slug ? "proxy:" + slug : "loom:edge",
      );
    });
    edgeRequest = registerGateway(
      app,
      gateway,
      upgrades,
      identity,
      (token) => Boolean(hub.store.authenticate(token, true)),
      inbound,
    );
    hub.nodes.listen(upgrades);
    for (const plugin of nativePlugins)
      plugin.enable({
        app,
        config,
        nodes: hub.nodes,
        upgrades,
        authenticate: identity,
      });
    registerPluginWebSockets(app, hub.kernel, upgrades, identity);
    app.addHook("preClose", async () => {
      gateway.stop();
      upgrades.close();
    });
    app.addHook("onClose", async () => gateway.close());
  }

  app.setErrorHandler((error, _, reply) => {
    if (error instanceof z.ZodError) {
      return reply.code(422).send({
        error: "Invalid request",
        details: error.issues.map(
          (issue) => `${issue.path.join(".") || "request"}: ${issue.code}`,
        ),
      });
    }
    if (error instanceof HubError)
      return reply.code(error.statusCode).send({
        error: error.message,
        details: error.details,
        nodes: error.nodes,
      });
    const status =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 500;
    if (status >= 400 && status < 500)
      return reply.code(status).send({ error: "Invalid HTTP request" });
    return reply.code(500).send({ error: "Unexpected control plane error" });
  });
  if (config.web) {
    const trustedDocuments = new Map(
      (edge ? [] : nativePlugins).map(({ document }) => [
        resolve(config.web!, document.path),
        document,
      ]),
    );
    void app.register(fastifyStatic, {
      root: config.web,
      wildcard: false,
      index: false,
      setHeaders(response, path) {
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Referrer-Policy", "no-referrer");
        const document = trustedDocuments.get(resolve(path));
        const style = document?.styleSources ?? "'self'";
        const ancestors = document?.frameAncestors ?? "'none'";
        response.setHeader(
          "Content-Security-Policy",
          `default-src 'self'; script-src 'self'; style-src ${style}; img-src 'self' data: blob: https:; frame-src 'self' http: https:; frame-ancestors ${ancestors}; base-uri 'none'; form-action 'self'`,
        );
      },
    });
    app.setNotFoundHandler((request, reply) => {
      const path = request.url.split("?", 1)[0] ?? "";
      if (
        (request.method === "GET" || request.method === "HEAD") &&
        !/^\/(?:api|health|assets|proxy)(?:\/|$)/.test(path)
      ) {
        return reply.header("Cache-Control", "no-cache").sendFile("index.html");
      }
      return reply.code(404).send({ error: "Route not found" });
    });
  }
  registerPluginHttp(app, hub, identity, edge);
  app.addHook("onReady", () => hub.initialize());
  if (!edge)
    app.get("/api/v1/diagnostics", (request, reply) => {
      identity(request, true);
      reply.header("Cache-Control", "no-store");
      return { failures: hub.kernel.diagnostics.snapshot() };
    });
  app.get("/health", () => ({ ok: true }));
  app.get("/api/v1/catalog", (request, reply) => {
    const actor = identity(request);
    reply
      .header("Cache-Control", "no-store")
      .header("X-NasHub-Role", actor.role)
      .header("X-NasHub-Mode", config.mock ? "mock" : "live");
    const { compact, ...filters } = catalogSchema
      .extend({ enabled: queryBoolean, compact: queryBoolean })
      .parse(request.query);
    return compact
      ? hub.compactCatalog(actor, filters)
      : hub.catalog(actor, filters);
  });
  app.get("/api/v1/actions/:fqn", (request) =>
    hub.describe(
      identity(request),
      describeSchema.pick({ fqn: true }).parse(request.params).fqn,
      describeSchema.pick({ node_id: true }).parse(request.query).node_id,
    ),
  );
  const itemError = (error: unknown) =>
    error instanceof HubError ? error.message : "Action request failed";
  app.post("/api/v1/actions/describe", (request) => {
    const actor = identity(request);
    const { fqns, node_id } = describeBatchSchema.parse(request.body);
    return {
      results: fqns.map((fqn) => {
        try {
          return { fqn, ok: true, contract: hub.describe(actor, fqn, node_id) };
        } catch (error) {
          return { fqn, ok: false, error: itemError(error) };
        }
      }),
    };
  });
  app.post("/api/v1/actions/batch", async (request) => {
    const actor = identity(request);
    const { calls, wait_ms = 10000 } = invokeBatchSchema.parse(request.body);
    const preflight = calls.map(({ fqn, node_id }) => {
      try {
        return { risk: hub.actionRisk(actor, fqn, node_id) };
      } catch (error) {
        return { error: itemError(error) };
      }
    });
    if (preflight.some((row) => row.risk && row.risk !== "read"))
      throw new HubError(422, "read_only_batch_required");
    const results = await Promise.all(
      calls.map(async ({ id, fqn, ...input }, index) => {
        const label = { ...(id === undefined ? {} : { id }), fqn };
        const problem = preflight[index]?.error;
        if (problem)
          return { ...label, ok: false, status: "error", error: problem };
        try {
          const initial = hub.invoke(
            actor,
            { fqn, ...input, dry_run: false },
            undefined,
            true,
          );
          const run = await waitForRun(
            initial,
            (runId) => hub.get(actor, runId),
            wait_ms,
          );
          return {
            ...label,
            ok: run.status === "succeeded",
            status: run.status,
            run_id: run.run_id,
            summary: run.result?.summary,
            data: run.result?.data,
            error: ["failed", "timed_out", "rejected"].includes(run.status)
              ? (run.result?.summary ?? run.status)
              : undefined,
          };
        } catch (error) {
          return {
            ...label,
            ok: false,
            status: "error",
            error: itemError(error),
          };
        }
      }),
    );
    return { results };
  });
  app.post("/api/v1/actions/:fqn/invoke", (request, reply) => {
    const actor = identity(request);
    const { fqn } = describeSchema.pick({ fqn: true }).parse(request.params);
    const body = invokeSchema.omit({ fqn: true }).parse(request.body ?? {});
    return reply.code(202).send(hub.invoke(actor, { fqn, ...body }));
  });
  app.get("/api/v1/runs", (request) => {
    const actor = identity(request);
    const raw = listSchema
      .omit({ limit: true, offset: true })
      .extend({
        limit: queryNumber(z.number().int().min(1).max(100)),
        offset: queryNumber(index),
      })
      .parse(request.query);
    return hub.list(actor, listSchema.parse(raw));
  });
  app.get("/api/v1/runs/:run_id", (request) => {
    const run = hub.get(
      identity(request),
      runParams.parse(request.params).run_id,
    );
    const query = z
      .object({
        logs: queryBoolean,
        log_offset: queryNumber(index),
        log_limit: queryNumber(z.number().int().min(1).max(1000)),
      })
      .strict()
      .parse(request.query);
    if (!query.logs) return run;
    const entries = hub.readLogs(run);
    const limit = query.log_limit ?? 50;
    const offset = query.log_offset ?? Math.max(0, entries.length - limit);
    return {
      ...run,
      logs: entries.slice(offset, offset + limit),
      log_offset: offset,
      log_total: entries.length,
    };
  });
  app.get("/api/v1/runs/:run_id/logs", (request, reply) => {
    const actor = identity(request);
    const run = hub.get(actor, runParams.parse(request.params).run_id);
    const query = z
      .object({ from: queryNumber(index) })
      .strict()
      .parse(request.query);
    const resume = queryNumber(index).parse(request.headers["last-event-id"]);
    const controller = new AbortController();
    reply.raw.once("close", () => controller.abort());
    async function* stream() {
      let position = query.from ?? resume ?? 0;
      let keepAliveAt = Date.now();
      yield ": connected\n\n";
      while (!controller.signal.aborted) {
        const entries = hub.readLogs(run);
        for (const entry of entries.slice(position)) {
          position += 1;
          yield `id: ${position}\nevent: log\ndata: ${JSON.stringify(entry)}\n\n`;
        }
        if (!hub.isActive(run.run_id)) {
          yield `event: status\ndata: ${JSON.stringify({ status: hub.get(actor, run.run_id).status })}\n\n`;
          return;
        }
        if (Date.now() - keepAliveAt >= 15000) {
          yield ": keepalive\n\n";
          keepAliveAt = Date.now();
        }
        await delay(250);
      }
    }
    return reply
      .header("Content-Type", "text/event-stream; charset=utf-8")
      .header("Cache-Control", "no-cache, no-transform")
      .header("X-Accel-Buffering", "no")
      .send(Readable.from(stream()));
  });
  app.post("/api/v1/drafts/validate", (request) => {
    identity(request);
    return hub.validate(draftSchema.parse(request.body).manifest);
  });
  for (const decision of ["approve", "reject"] as const) {
    app.post(`/api/v1/approvals/:run_id/${decision}`, (request) =>
      hub.decide(
        identity(request, true),
        runParams.parse(request.params).run_id,
        decision === "approve",
      ),
    );
  }
  app.post("/api/v1/catalog/reload", (request) => {
    identity(request, true);
    return hub.reload();
  });
  app.addHook("preClose", async () => hub.stop());
  app.addHook("onClose", async () => hub.close());
  return Object.assign(app, { hub });
}
