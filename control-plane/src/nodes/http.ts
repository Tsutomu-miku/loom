import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { HubError } from "../errors.js";
import type { Hub } from "../hub.js";
import type { Identity } from "../store.js";
import { manageFields } from "./management.js";
import {
  bodyBytes,
  headersFor,
  httpRequestFields,
  httpResponse,
  nodeId,
  requestHeaders,
  responseHeaders,
  safePluginPath,
} from "./protocol.js";

const params = z.object({ id: nodeId });
const paths = z.object({
  nodeId,
  pluginId: nodeId,
  "*": z.string().refine(safePluginPath),
});
const deviceName = z.string().trim().min(1).max(100);
const tagsList = z
  .array(
    z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{0,30}$/),
  )
  .max(20);
const registration = params
  .extend({ name: deviceName, tags: tagsList.default([]) })
  .strict();
const registrationPatch = z
  .object({ name: deviceName.optional(), tags: tagsList.optional() })
  .strict()
  .refine(({ name, tags }) => name !== undefined || tags !== undefined);

export function registerNodeHttp(
  app: FastifyInstance,
  hub: Hub,
  auth: (request: FastifyRequest, admin?: boolean) => Identity,
  allowModule: (request: FastifyRequest) => void,
  issueModuleTicket: (request: FastifyRequest, reply: FastifyReply) => void,
) {
  app.get("/api/v1/nodes", (request, reply) => {
    auth(request, true);
    return reply.header("Cache-Control", "no-store").send(hub.nodes.list());
  });
  app.get("/api/v1/nodes/manifests", (request, reply) => {
    auth(request, true);
    issueModuleTicket(request, reply);
    reply.header("Cache-Control", "no-store");
    return hub.nodes.list().flatMap((node) =>
      node.kind === "remote" && node.status === "online"
        ? [
            {
              node_id: node.id,
              node_name: node.name,
              ui_manifest: hub.nodes.connected(node.id).snapshot.ui_manifest,
            },
          ]
        : [],
    );
  });
  app.route({
    method: ["GET", "POST", "DELETE"],
    url: "/api/v1/nodes/:nodeId/*",
    async handler(request, reply) {
      auth(request, true);
      const route = z.object({ nodeId, "*": z.string() }).parse(request.params);
      const parsed = manageFields.safeParse({
        method: request.method,
        path: route["*"],
        body: request.body,
      });
      if (!parsed.success)
        throw new HubError(404, "Node management route not found");
      const command = parsed.data;
      if (route.nodeId === "local") {
        const local = await app.inject({
          method: command.method,
          url: "/api/v1/" + command.path,
          headers: { authorization: request.headers.authorization },
          ...(command.body === undefined ? {} : { payload: command.body }),
        });
        return reply.code(local.statusCode).send(local.json());
      }
      const abort = new AbortController();
      reply.raw.once("close", () => abort.abort());
      const { link } = hub.nodes.connected(route.nodeId);
      const remote = await link.managePlugins(command, abort.signal);
      return reply
        .header("Cache-Control", "no-store")
        .code(remote.status)
        .send(remote.data);
    },
  });
  app.post("/api/v1/nodes", (request, reply) => {
    auth(request, true);
    const { id, name, tags } = registration.parse(request.body);
    return reply
      .code(201)
      .header("Cache-Control", "no-store")
      .send(hub.nodes.create(id, name, [...new Set(tags)]));
  });
  app.post("/api/v1/nodes/:id/rotate-token", (request, reply) => {
    auth(request, true);
    return reply
      .header("Cache-Control", "no-store")
      .send(hub.nodes.rotate(params.parse(request.params).id));
  });
  app.patch("/api/v1/nodes/:id", (request, reply) => {
    auth(request, true);
    const { name, tags } = registrationPatch.parse(request.body);
    return reply
      .header("Cache-Control", "no-store")
      .send(
        hub.nodes.update(
          params.parse(request.params).id,
          name,
          tags && [...new Set(tags)],
        ),
      );
  });
  app.delete("/api/v1/nodes/:id", (request) => {
    auth(request, true);
    return hub.nodes.remove(params.parse(request.params).id);
  });
  app.get("/api/v1/nodes/:id/ui/manifest", (request, reply) => {
    auth(request, true);
    const { id } = params.parse(request.params);
    issueModuleTicket(request, reply);
    reply.header("Cache-Control", "no-store");
    return id === "local"
      ? hub.kernel.uiManifest()
      : hub.nodes.connected(id).snapshot.ui_manifest;
  });

  void app.register(async (proxy) => {
    proxy.removeAllContentTypeParsers();
    proxy.addContentTypeParser(
      "*",
      { parseAs: "buffer", bodyLimit: bodyBytes },
      (_request, body, done) => done(null, body),
    );
    proxy.all(
      "/api/v1/nodes/:nodeId/p/:pluginId/*",
      {
        bodyLimit: bodyBytes,
        onRequest(request, _reply, done) {
          if (/%(?:2e|2f|5c|25)|\\/i.test(request.url.split("?")[0] ?? ""))
            throw new HubError(404, "Plugin route not found");
          const { nodeId, "*": path } = paths.parse(request.params);
          if (path.startsWith("ui/")) {
            allowModule(request);
            if (request.method !== "GET" && request.method !== "HEAD")
              throw new HubError(405, "Assets are read-only");
          } else auth(request, true);
          hub.nodes.connected(nodeId);
          done();
        },
      },
      async (request, reply) => {
        const { nodeId, pluginId, "*": path } = paths.parse(request.params);
        const { link, snapshot } = hub.nodes.connected(nodeId);
        const kind = path.startsWith("ui/") ? "ui" : "api";
        if (
          kind === "ui" &&
          !snapshot.ui_manifest.plugins.some(
            ({ id, ui }) => id === pluginId && ui?.mode === "module",
          )
        )
          throw new HubError(404, "Asset not found");
        const query = new URL(request.url, "http://localhost").search;
        const frame = httpRequestFields.parse({
          kind,
          plugin_id: pluginId,
          method: request.method,
          path,
          query,
          headers: headersFor(request.headers, requestHeaders),
          body_base64: Buffer.isBuffer(request.body)
            ? request.body.toString("base64")
            : undefined,
        });
        const abort = new AbortController();
        reply.raw.once("close", () => abort.abort());
        const response = httpResponse.parse(
          await link.proxy(frame, abort.signal),
        );
        const bytes = Buffer.from(response.body_base64, "base64");
        if (bytes.length > bodyBytes)
          throw new HubError(502, "Node response is too large");
        for (const [name, value] of Object.entries(
          headersFor(response.headers, responseHeaders),
        ))
          reply.header(name, value);
        reply
          .header("X-Content-Type-Options", "nosniff")
          .header("Content-Security-Policy", "sandbox; default-src 'none'")
          .header("Cache-Control", "no-store");
        return reply.code(response.status).send(bytes);
      },
    );
  });
}
