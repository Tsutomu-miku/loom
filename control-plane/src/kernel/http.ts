import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { PackInstallError } from "./pack-installer.js";
import { HubError } from "../hub.js";
import type { Hub } from "../hub.js";
import type { Identity } from "../store.js";

const idPattern = z.string().regex(/^[a-z][a-z0-9-]{1,48}$/);
const enabled = z.object({ enabled: z.boolean() }).strict();

export function registerPluginHttp(
  app: FastifyInstance,
  hub: Hub,
  authenticate: (request: FastifyRequest, admin?: boolean) => Identity,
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
  app.get("/api/v1/ui/manifest", (request, reply) => {
    const actor = authenticate(request);
    if (actor.role === "human_admin")
      reply.header(
        "Set-Cookie",
        `${cookieName}=${moduleTicket}; HttpOnly; SameSite=Strict; Path=/api/v1/p/; Max-Age=1800${request.protocol === "https" ? "; Secure" : ""}`,
      );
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
  app.all("/api/v1/p/:pluginId/*", async (request, reply) => {
    const params = z
      .object({ pluginId: idPattern, "*": z.string() })
      .parse(request.params);
    const path = params["*"];
    if (path.startsWith("ui/")) {
      allowAsset(request);
      if (request.method !== "GET" && request.method !== "HEAD")
        throw new HubError(405, "Assets are read-only");
      if (/%(?:2e|2f|5c|25)|\\/i.test(request.url.split("?")[0] ?? ""))
        throw new HubError(404, "Asset not found");
      const asset = hub.kernel.asset(params.pluginId, path.slice(3));
      if (!asset) throw new HubError(404, "Asset not found");
      reply
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff");
      return reply.type(asset.type).send(createReadStream(asset.file));
    }
    return hub.pluginRoute(async () => {
      const resolved = hub.kernel.route(params.pluginId, request.method, path);
      const actor = authenticate(request, resolved?.route.auth !== "any");
      if (!resolved) throw new HubError(404, "Plugin route not found");
      const result = await resolved.route.handler({
        actor,
        params: resolved.params,
        query: request.query,
        body: request.body,
      });
      return reply
        .code(result.status ?? 200)
        .send(resolved.redact.value(result.body));
    });
  });
}
