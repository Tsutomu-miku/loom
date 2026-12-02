import type { IncomingMessage, ServerResponse } from "node:http";
import { STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import { pipeline, Transform } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Upgrades } from "../kernel/upgrades.js";
import type { Identity } from "../store.js";
import { edgePort } from "./edge.js";
import {
  Gateway,
  portTicketPath,
  proxyCookie,
  sessionAge,
  slugSchema,
} from "./service.js";
import type { ProxyApplication } from "./service.js";
import { resolveTarget, targetUrl } from "./targets.js";
import { accessScope, isHttps, meterRequest } from "./traffic.js";
import {
  dial,
  origin,
  parsePath,
  portCookiePrefix,
  requestHeaders,
  responseHeaders,
  upstreamPath,
} from "./transport.js";

const props = z
  .object({
    browserId: z.string().regex(/^[a-f0-9]{32}$/),
    renew: z.boolean().default(false),
  })
  .strict();
const baseHeaders = {
  "content-type": "text/html; charset=utf-8",
  "x-robots-tag": "noindex, nofollow",
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
};
const loginPage =
  '<!doctype html><html lang="zh"><meta charset="utf-8"><title>Loom</title><p>请先登录 Loom 工作台后再打开反代应用。</p><a href="/">返回 Loom</a></html>';
const unavailable =
  '<!doctype html><html lang="zh"><meta charset="utf-8"><title>Loom</title><p>反代应用暂时不可用。</p><a href="/">返回 Loom</a></html>';
const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

function getCookie(request: IncomingMessage, name = proxyCookie) {
  return request.headers.cookie
    ?.split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(name + "="))
    ?.slice(name.length + 1);
}
const ticketInput = props.omit({ renew: true }).extend({ slug: slugSchema });

type Access = {
  application: ProxyApplication;
  boundary: string;
  prefix: string;
  isPublic: boolean;
  session?: string;
  route: { suffix?: string; search: string };
};
function setCookie(request: IncomingMessage, token: string, expiry: number) {
  return (
    proxyCookie +
    "=" +
    token +
    "; HttpOnly; SameSite=Lax; Path=/proxy/; Max-Age=" +
    expiry +
    (isHttps(request) ? "; Secure" : "")
  );
}
function sameAppReferer(
  referer: string | undefined,
  boundary: string,
  prefix: string,
) {
  try {
    const url = new URL(referer ?? "");
    return (
      url.origin === boundary &&
      (url.pathname === prefix || url.pathname.startsWith(prefix + "/"))
    );
  } catch {
    return false;
  }
}

export function registerGateway(
  app: FastifyInstance,
  gateway: Gateway,
  upgrades: Upgrades,
  authenticate: (request: FastifyRequest, admin?: boolean) => Identity,
  isLoomToken: (token: string) => boolean,
  inbound: WeakMap<IncomingMessage, (count: number) => void>,
) {
  app.post("/api/v1/gateway/session", (request, reply) => {
    const actor = authenticate(request, true);
    const { browserId, renew } = props.parse(request.body);
    const token = gateway.issue(actor.actor, browserId, renew);
    return reply
      .header("set-cookie", setCookie(request.raw, token, sessionAge))
      .header("cache-control", "no-store")
      .send({ active: true });
  });
  app.delete("/api/v1/gateway/session", (request, reply) => {
    const actor = authenticate(request, true);
    gateway.revoke(actor.actor, props.parse(request.body).browserId);
    return reply
      .header("set-cookie", setCookie(request.raw, "", 0))
      .header("cache-control", "no-store")
      .send({ active: false });
  });
  app.delete("/api/v1/gateway/sessions", (request, reply) => {
    const actor = authenticate(request, true);
    return reply
      .header("set-cookie", setCookie(request.raw, "", 0))
      .header("cache-control", "no-store")
      .send(gateway.revokeAll(actor.actor));
  });
  app.post("/api/v1/gateway/port-ticket", (request, reply) => {
    const actor = authenticate(request, true);
    const { browserId, slug } = ticketInput.parse(request.body);
    return reply
      .header("cache-control", "no-store")
      .send(gateway.issuePortTicket(slug, actor.actor, browserId));
  });

  function authorize(
    request: IncomingMessage,
    upgrade = false,
    port?: number | null,
  ): { status: number } | Access {
    if (port !== undefined) {
      const application = port === null ? undefined : gateway.atPort(port);
      const boundary = origin(request);
      const [suffix, search = ""] = (request.url ?? "").split(/\?(.*)/s, 2);
      if (
        !application?.enabled ||
        !boundary ||
        !/^\/(?!\/)/.test(suffix ?? "") ||
        !gateway.publicAllowed(application)
      )
        return { status: 404 };
      const session =
        application.authMode === "loom"
          ? gateway.approvePort(
              application,
              getCookie(request, portCookiePrefix + application.slug),
            )
          : undefined;
      if (application.authMode === "loom" && !session) return { status: 401 };
      const source = request.headers.origin;
      if (
        (upgrade || !safeMethods.has(request.method ?? "")) &&
        (source !== undefined || application.authMode === "loom") &&
        source !== boundary
      )
        return { status: 403 };
      return {
        application,
        boundary,
        prefix: "",
        isPublic: true,
        session,
        route: { suffix, search: search ? "?" + search : "" },
      };
    }
    const session = gateway.approve(getCookie(request));
    if (!session) {
      gateway.denied("session");
      return { status: 401 as const };
    }
    const route = parsePath(request.url);
    const application = route && gateway.get(route.slug);
    const boundary = origin(request);
    const isPublic = accessScope(request) === "public";
    if (
      !route ||
      !application?.enabled ||
      application.ingressMode !== "path" ||
      !boundary ||
      (isPublic && !gateway.publicAllowed(application))
    ) {
      gateway.denied("policy");
      return { status: 404 as const };
    }
    const prefix = "/proxy/" + application.slug;
    const unsafe = !safeMethods.has(request.method ?? "");
    const source = request.headers.origin;
    const framed = ["iframe", "frame", "object", "embed"].includes(
      String(request.headers["sec-fetch-dest"]),
    );
    const formFromSandbox =
      source === "null" &&
      request.headers["sec-fetch-mode"] === "navigate" &&
      sameAppReferer(request.headers.referer, boundary, prefix);
    if (
      framed ||
      ((unsafe || upgrade) &&
        source !== boundary &&
        (upgrade || !formFromSandbox))
    ) {
      gateway.denied("origin");
      return { status: 403 as const };
    }
    return { application, boundary, prefix, isPublic, session, route };
  }

  const respond = (response: ServerResponse, status: number, port = false) => {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    response.writeHead(status, baseHeaders);
    response.end(
      port
        ? status === 401
          ? "Open this application from Loom."
          : "Application unavailable."
        : status === 401
          ? loginPage
          : unavailable,
    );
  };
  const discard = (request: IncomingMessage) => {
    const record = inbound.get(request);
    if (record) request.on("data", (chunk: Buffer) => record(chunk.length));
    request.resume();
  };

  async function forward(
    request: IncomingMessage,
    response: ServerResponse,
    port?: number | null,
  ) {
    const isPort = port !== undefined;
    const entry = typeof port === "number" ? gateway.atPort(port) : undefined;
    const ticket =
      /^\/\.well-known\/loom-proxy-ticket\?ticket=([a-f0-9]{64})$/.exec(
        request.url ?? "",
      );
    if (isPort && (request.url ?? "").split("?", 1)[0] === portTicketPath) {
      const token =
        entry?.enabled &&
        entry.authMode === "loom" &&
        gateway.publicAllowed(entry) &&
        request.method === "GET" &&
        ticket
          ? gateway.redeemPortTicket(entry, ticket[1]!)
          : undefined;
      if (token && entry) {
        response.writeHead(303, {
          ...baseHeaders,
          location: "/",
          "referrer-policy": "no-referrer",
          "set-cookie":
            portCookiePrefix +
            entry.slug +
            "=" +
            token +
            "; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=" +
            sessionAge,
        });
        response.end();
      } else respond(response, 404, true);
      discard(request);
      return;
    }
    const access = authorize(request, false, port);
    if ("status" in access) {
      respond(response, access.status, isPort);
      discard(request);
      return;
    }
    const { application, boundary, prefix, isPublic, session, route } = access;
    if (!route.suffix) {
      if (request.method === "GET" || request.method === "HEAD") {
        response.writeHead(308, {
          ...baseHeaders,
          location: prefix + "/" + route.search,
        });
        response.end();
      } else respond(response, 404);
      discard(request);
      return;
    }
    const target = targetUrl(application.targetUrl),
      pinned = await resolveTarget(target);
    if (response.destroyed) return;
    // Recheck policy after DNS resolution. A configuration change can revoke a
    // session or change its target while DNS is in flight.
    if (
      gateway.get(application.slug) !== application ||
      "status" in authorize(request, false, port)
    ) {
      respond(response, 404, isPort);
      discard(request);
      return;
    }
    const path = upstreamPath(
      target,
      prefix,
      route.suffix,
      route.search,
      isPort || application.stripPrefix,
    );
    const call = dial(target, pinned, application.insecureTls, {
      method: request.method,
      path,
      headers: requestHeaders(
        request,
        target,
        application.preserveHost,
        prefix,
        isLoomToken,
        false,
        isPort,
      ),
    });
    const remove = gateway.observe(application.slug, isPublic, session, () => {
      call.destroy();
      response.destroy();
    });
    response.once("close", () => {
      remove();
      call.destroy();
    });
    call.setTimeout(120_000, () => call.destroy());
    call.once("error", () => respond(response, 502, isPort));
    call.once("response", (upstream) => {
      const headers = responseHeaders(
        upstream.headers,
        target,
        path,
        prefix,
        boundary,
        false,
        isPort,
      );
      for (const [name, value] of Object.entries(headers)) {
        if (value !== undefined) response.setHeader(name, value);
      }
      response.writeHead(upstream.statusCode ?? 502);
      pipeline(upstream, response, () => {});
    });
    const record = inbound.get(request);
    if (record) {
      const counted = new Transform({
        transform(chunk: Buffer, _, done) {
          record(chunk.length);
          done(null, chunk);
        },
      });
      pipeline(request, counted, call, () => {});
    } else pipeline(request, call, () => {});
  }

  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    for (const url of ["/proxy", "/proxy/*"])
      scope.all(
        url,
        {
          onRequest(request, reply, done) {
            reply.hijack();
            void forward(request.raw, reply.raw).catch(() => {
              gateway.denied("upstream");
              respond(reply.raw, 502);
              discard(request.raw);
            });
            done();
          },
        },
        () => {},
      );
  });

  const refuse = (socket: Duplex, status: number) =>
    socket.end(
      `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Robots-Tag: noindex, nofollow\r\nContent-Length: 0\r\n\r\n`,
    );

  upgrades.register((request, socket, head) => {
    const port = edgePort(request, gateway);
    const isPort = port !== undefined;
    if (!isPort && !/^\/proxy(?:\/|\?|$)/.test(request.url ?? "")) return false;
    const access = authorize(request, true, port);
    if ("status" in access) {
      refuse(socket, access.status);
      return true;
    }
    const { application, boundary, session, isPublic, prefix, route } = access;
    if (
      !route.suffix ||
      request.headers.upgrade?.toLowerCase() !== "websocket"
    ) {
      refuse(socket, 404);
      return true;
    }
    socket.on("error", () => socket.destroy());
    socket.pause();
    void (async () => {
      const target = targetUrl(application.targetUrl),
        pinned = await resolveTarget(target);
      if (socket.destroyed) return;
      if (
        gateway.get(application.slug) !== application ||
        "status" in authorize(request, true, port)
      ) {
        refuse(socket, 404);
        return;
      }
      const path = upstreamPath(
        target,
        prefix,
        route.suffix!,
        route.search,
        isPort || application.stripPrefix,
      );
      const call = dial(target, pinned, application.insecureTls, {
        method: "GET",
        path,
        headers: requestHeaders(
          request,
          target,
          application.preserveHost,
          prefix,
          isLoomToken,
          true,
          isPort,
        ),
      });
      let peer: Duplex | undefined;
      const remove = gateway.observe(
        application.slug,
        isPublic,
        session,
        () => {
          socket.destroy();
          peer?.destroy();
          call.destroy();
        },
      );
      socket.once("close", () => {
        remove();
        peer?.destroy();
        call.destroy();
      });
      call.setTimeout(10_000, () => call.destroy());
      call.once("error", () => refuse(socket, 502));
      call.once("response", (response) => {
        response.destroy();
        refuse(
          socket,
          isPort &&
            response.statusCode &&
            response.statusCode >= 400 &&
            response.statusCode < 500
            ? response.statusCode
            : 502,
        );
      });
      call.once("upgrade", (response, upstream, received) => {
        peer = upstream;
        upstream.setTimeout(0);
        upstream.on("error", () => socket.destroy());
        upstream.once("close", () => socket.destroy());
        const headers = responseHeaders(
          response.headers,
          target,
          path,
          prefix,
          boundary,
          true,
          isPort,
        );
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\n" +
            Object.entries(headers)
              .flatMap(([key, values]) =>
                [values]
                  .flat()
                  .filter((value) => value !== undefined)
                  .map((value) => key + ": " + String(value) + "\r\n"),
              )
              .join("") +
            "\r\n",
        );
        if (received.length) socket.write(received);
        if (head.length) upstream.write(head);
        socket.pipe(upstream).pipe(socket);
        socket.resume();
      });
      call.end();
    })().catch(() => {
      gateway.denied("upstream");
      refuse(socket, 502);
    });
    return true;
  });
  return (request: IncomingMessage, response: ServerResponse) => {
    const port = edgePort(request, gateway);
    if (port === undefined) return false;
    const slug = port === null ? undefined : gateway.atPort(port)?.slug;
    if (port !== null)
      inbound.set(
        request,
        meterRequest(
          gateway.meter,
          slug ? "proxy:" + slug : "loom:edge",
          request,
          response,
        ),
      );
    void forward(request, response, port).catch(() => {
      gateway.denied("upstream");
      respond(response, 502, true);
      discard(request);
    });
    return true;
  };
}
