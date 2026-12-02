import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { accessScope } from "../gateway/traffic.js";
import { PackInstallError } from "./pack-installer.js";
import { HubError } from "../hub.js";
import type { Hub } from "../hub.js";
import type { Identity } from "../store.js";
import {
  defaultPluginBodyBytes,
  maxPluginBodyBytes,
  maxTokenWebhookBodyBytes,
} from "./types.js";
import type { PluginRouteDefinition, RouteResult } from "./types.js";
import { registerNodeHttp } from "../nodes/http.js";
import { headersFor, requestHeaders } from "../nodes/protocol.js";

const idPattern = z.string().regex(/^[a-z][a-z0-9-]{1,48}$/);
const enabled = z.object({ enabled: z.boolean() }).strict();
const tokenPattern = /^[a-f0-9]{64}$/;

function verifyWebhookToken(
  request: FastifyRequest,
  route: PluginRouteDefinition,
  params: Record<string, string>,
) {
  const header = request.headers["x-webhook-token"];
  const authorization = request.headers.authorization;
  const presented =
    header ??
    (authorization === undefined
      ? params.secret
      : /^Bearer ([a-f0-9]{64})$/i.exec(authorization)?.[1]);
  const expected = route.webhookToken?.(params);
  if (
    typeof presented !== "string" ||
    !tokenPattern.test(presented) ||
    typeof expected !== "string" ||
    !tokenPattern.test(expected) ||
    !timingSafeEqual(
      Buffer.from(presented, "hex"),
      Buffer.from(expected, "hex"),
    )
  )
    throw new HubError(401, "Valid webhook token required");
}

const bodyLimit = (route?: PluginRouteDefinition) =>
  route?.maxBodyBytes ??
  (route?.webhookToken ? maxTokenWebhookBodyBytes : defaultPluginBodyBytes);

export function registerPluginHttp(
  app: FastifyInstance,
  hub: Hub,
  authenticate: (request: FastifyRequest, admin?: boolean) => Identity,
  edge = false,
) {
  // Browser ESM imports cannot add a Bearer header. This random process-local
  // cookie gates static modules only; it never authorizes a plugin API route.
  const moduleTicket = randomBytes(32).toString("hex");
  const cookieName = "nashub_modules";
  function allowAsset(request: FastifyRequest) {
    const raw = request.headers.cookie
      ?.split(/;\s*/)
      .find((part) => part.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1);
    if (
      !/^[a-f\d]{64}$/.test(raw ?? "") ||
      !timingSafeEqual(Buffer.from(raw!), Buffer.from(moduleTicket))
    )
      authenticate(request);
  }
  function issueTicket(request: FastifyRequest, reply: FastifyReply) {
    const secure =
      request.protocol === "https" ||
      (request.headers["x-forwarded-proto"] === "https" &&
        ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
          request.raw.socket.remoteAddress ?? "",
        ));
    reply.header(
      "Set-Cookie",
      `${cookieName}=${moduleTicket}; HttpOnly; SameSite=Strict; Path=/api/v1/; Max-Age=1800${secure ? "; Secure" : ""}`,
    );
  }
  if (!edge) registerNodeHttp(app, hub, authenticate, allowAsset, issueTicket);
  app.get("/api/v1/ui/manifest", (request, reply) => {
    if (authenticate(request).role === "human_admin")
      issueTicket(request, reply);
    reply.header("Cache-Control", "no-store");
    return hub.kernel.uiManifest();
  });
  app.get("/api/v1/packs", (request) => {
    return hub.kernel.listPacks(authenticate(request).role === "human_admin");
  });
  app.post("/api/v1/packs/install", async (request, reply) => {
    authenticate(request, true);
    const input = z
      .object({
        source: z.string().trim().min(1).max(2000),
        ref: z.string().trim().max(120).optional(),
        source_type: z.enum(["git", "local"]).optional(),
      })
      .strict()
      .parse(request.body);
    const result = await hub.changePlugins(() => hub.kernel.installPack(input));
    return reply.code(201).send(result);
  });
  app.post("/api/v1/packs/:id/update", async (request) => {
    authenticate(request, true);
    const { id } = z.object({ id: idPattern }).parse(request.params);
    return hub.changePlugins(() => hub.kernel.updatePack(id));
  });
  app.delete("/api/v1/packs/:id", async (request) => {
    authenticate(request, true);
    const { id } = z.object({ id: idPattern }).parse(request.params);
    return hub.changePlugins(() => hub.kernel.uninstallPack(id));
  });
  const source = z.object({
    input: z.string().trim().min(1).max(2000),
    ref: z.string().trim().max(120).optional(),
  });
  app.post("/api/v1/sources/inspect", async (request) => {
    authenticate(request, true);
    try {
      return await hub.kernel.inspectSource(
        source.strict().parse(request.body),
      );
    } catch (error) {
      if (error instanceof PackInstallError)
        throw new HubError(422, error.message, [error.code]);
      throw error;
    }
  });
  app.post("/api/v1/sources/install", async (request, reply) => {
    authenticate(request, true);
    const input = source
      .extend({
        selected_subpaths: z
          .array(z.string().max(700))
          .min(1)
          .max(64)
          .optional(),
        replace_packs: z.array(idPattern).max(32).optional(),
        expected_commit: z
          .string()
          .regex(/^[a-f0-9]{40}$/)
          .optional(),
      })
      .strict()
      .parse(request.body);
    const installed = await hub.changePlugins(() =>
      hub.kernel.installSource(input),
    );
    return reply.code(201).send(installed);
  });
  app.get("/api/v1/plugins", (request) => {
    return hub.kernel.listPlugins(authenticate(request).role === "human_admin");
  });
  app.post("/api/v1/plugins/:id/update", async (request) => {
    authenticate(request, true);
    const { id } = z.object({ id: idPattern }).parse(request.params);
    return hub.changePlugins(() => hub.kernel.updatePlugin(id));
  });
  app.delete("/api/v1/plugins/:id", async (request) => {
    authenticate(request, true);
    const { id } = z.object({ id: idPattern }).parse(request.params);
    return hub.changePlugins(() => hub.kernel.uninstallPlugin(id));
  });
  for (const kind of ["packs", "plugins"] as const) {
    app.post(`/api/v1/${kind}/:id/toggle`, async (request) => {
      authenticate(request, true);
      const { id } = z.object({ id: idPattern }).parse(request.params);
      const change = enabled.parse(request.body);
      return hub.changePlugins(async () => {
        if (!(await hub.kernel.toggle(kind, id, change.enabled)))
          throw new HubError(404, "Unknown or immutable contribution");
        return hub.kernel.uiManifest();
      });
    });
  }
  app.post("/api/v1/plugins/reload", (request) => {
    authenticate(request, true);
    return hub.reload();
  });
  const routes = new WeakMap<
    FastifyRequest,
    NonNullable<ReturnType<Hub["kernel"]["route"]>>
  >();
  const signatures = new WeakMap<
    FastifyRequest,
    { chunks: Buffer[]; digest: Buffer }
  >();
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (request, body, done) => {
      if (
        !routes.get(request)?.route.webhookToken ||
        typeof body !== "string"
      ) {
        done(new HubError(415, "Unsupported media type"));
        return;
      }
      done(null, Object.fromEntries(new URLSearchParams(body)));
    },
  );
  const registerPluginPath = (prefix: string) =>
    app.all(
      prefix + "/:pluginId/*",
      {
        bodyLimit: maxPluginBodyBytes,
        onRequest: async (request, reply) => {
          const { pluginId, "*": path } = paramsSchema.parse(request.params);
          if (/%(?:2e|2f|5c|25)|\\/i.test(request.url.split("?")[0] ?? ""))
            throw new HubError(404, "Plugin route not found");
          if (path.startsWith("ui/")) {
            allowAsset(request);
            if (request.method !== "GET" && request.method !== "HEAD")
              throw new HubError(405, "Assets are read-only");
            return;
          }
          const resolved = hub.kernel.route(pluginId, request.method, path);
          if (resolved?.route.webhookToken) {
            reply.header("Cache-Control", "no-store");
            verifyWebhookToken(request, resolved.route, resolved.params);
          } else if (resolved?.route.signedWebhook) {
            const signature = request.headers["x-signature"];
            const hex =
              typeof signature === "string" &&
              /^sha1=([a-f0-9]{40})$/i.exec(signature)?.[1];
            if (!hex || !resolved.route.signedWebhook(resolved.params))
              throw new HubError(401, "Valid webhook signature required");
            signatures.set(request, {
              chunks: [],
              digest: Buffer.from(hex, "hex"),
            });
          } else authenticate(request, resolved?.route.auth !== "any");
          if (!resolved) throw new HubError(404, "Plugin route not found");
          const limit = bodyLimit(resolved.route);
          if (Number(request.headers["content-length"]) > limit)
            throw new HubError(413, "Plugin request body is too large");
          routes.set(request, resolved);
        },
        preParsing: async (request, _reply, payload) => {
          const max = bodyLimit(routes.get(request)?.route);
          const signed = signatures.get(request);
          const limited = Object.assign(
            new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                limited.receivedEncodedLength += chunk.length;
                if (limited.receivedEncodedLength > max)
                  callback(
                    new HubError(413, "Plugin request body is too large"),
                  );
                else {
                  signed?.chunks.push(chunk);
                  callback(null, chunk);
                }
              },
            }),
            { receivedEncodedLength: 0 },
          );
          payload.on("error", (error) => limited.destroy(error));
          return payload.pipe(limited);
        },
      },
      async (request, reply) => {
        const params = paramsSchema.parse(request.params);
        const path = params["*"];
        if (path.startsWith("ui/")) {
          const asset = hub.kernel.asset(params.pluginId, path.slice(3));
          if (!asset) throw new HubError(404, "Asset not found");
          reply
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff");
          return reply.type(asset.type).send(createReadStream(asset.file));
        }
        const { result, redact } = await hub.pluginRoute(async () => {
          const resolved = hub.kernel.route(
            params.pluginId,
            request.method,
            path,
          );
          if (!resolved || resolved.route !== routes.get(request)?.route)
            throw new HubError(409, "Plugin route changed. Retry the request.");
          let actor: Identity | undefined;
          const paramsForHandler = { ...resolved.params };
          if (resolved.route.webhookToken) {
            // A hook can be rotated while its request body is streaming.
            verifyWebhookToken(request, resolved.route, resolved.params);
            delete paramsForHandler.secret;
          } else if (resolved.route.signedWebhook) {
            const signed = signatures.get(request);
            const secret = resolved.route.signedWebhook(resolved.params);
            if (
              !signed ||
              !secret ||
              !timingSafeEqual(
                createHmac("sha1", secret)
                  .update(Buffer.concat(signed.chunks))
                  .digest(),
                signed.digest,
              )
            )
              throw new HubError(401, "Valid webhook signature required");
          } else actor = authenticate(request, resolved.route.auth !== "any");
          const controller = new AbortController();
          reply.raw.once("close", () => controller.abort());
          const result = await resolved.route.handler({
            actor,
            params: paramsForHandler,
            query: request.query,
            body: request.body,
            signal: controller.signal,
            accessScope: accessScope(request.raw),
            headers: edge
              ? headersFor(request.headers, requestHeaders)
              : request.headers,
          });
          return { result, redact: resolved.redact };
        });
        if ("raw" in result) return sendRaw(reply, result);
        return reply.code(result.status ?? 200).send(redact.value(result.body));
      },
    );
  registerPluginPath("/api/v1/p");
  if (!edge) registerPluginPath("/api/v1/nodes/local/p");
}

const paramsSchema = z.object({ pluginId: idPattern, "*": z.string() });
const responseHeaders = new Set([
  "content-type",
  "content-disposition",
  "content-security-policy",
  "cache-control",
  "x-content-type-options",
  "location",
]);

function sendRaw(
  reply: FastifyReply,
  result: Extract<RouteResult, { raw: unknown }>,
) {
  const { raw } = result;
  const response = raw instanceof Response ? raw : undefined;
  const headers = new Headers(response?.headers);
  for (const [name, value] of Object.entries(result.headers ?? {}))
    headers.set(name, value);
  for (const [name, value] of headers)
    if (responseHeaders.has(name)) reply.header(name, value);
  if (result.contentType) reply.type(result.contentType);
  reply.header("X-Content-Type-Options", "nosniff");
  const body =
    raw instanceof Response
      ? raw.body
        ? Readable.fromWeb(
            raw.body as unknown as Parameters<typeof Readable.fromWeb>[0],
          )
        : undefined
      : raw;
  return reply.code(result.status ?? response?.status ?? 200).send(body);
}
