import http from "node:http";
import https from "node:https";
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  RequestOptions,
} from "node:http";
import { isIP } from "node:net";
import type { resolveTarget } from "./targets.js";
import { isHttps } from "./traffic.js";

type Endpoint = Awaited<ReturnType<typeof resolveTarget>>;
export const portCookiePrefix = "loom_edge_session_";
const internalCookie = (name: string) =>
  /^(?:loom_proxy_session|nashub_modules|nas-hub:token)$/i.test(name) ||
  name.toLowerCase().startsWith(portCookiePrefix);
const hopHeaders = new Set([
  "connection",
  "proxy-connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
]);
const headerTokens = (value?: string) =>
  (value ?? "").split(",").map((item) => item.trim().toLowerCase());
const authHeader = /^Bearer ([!-~]{24,512})$/i;

export function dial(
  target: URL,
  endpoint: Endpoint,
  insecureTls: boolean,
  options: RequestOptions,
) {
  const tls = target.protocol === "https:";
  return (tls ? https : http).request({
    ...options,
    hostname: endpoint.address,
    port: endpoint.port,
    agent: false,
    ...(tls && {
      servername: isIP(endpoint.host) ? "" : endpoint.host,
      rejectUnauthorized: !insecureTls,
    }),
  });
}

export function origin(request: IncomingMessage) {
  const scheme = isHttps(request) ? "https:" : "http:";
  const host = request.headers.host;
  if (
    !host ||
    !/^(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::\d{1,5})?$/.test(host)
  )
    return;
  try {
    return new URL(scheme + "//" + host).origin;
  } catch {
    return;
  }
}

// Reject encoded separators, nested encodings and dot segments before the
// proxy path crosses a second parser or reaches a service worker scope.
export function parsePath(value = "") {
  const question = value.indexOf("?");
  const path = question < 0 ? value : value.slice(0, question);
  if (/\\|%(?:25|2e|2f|5c|00)|\/(?:\.{1,2})(?=\/|$)/i.test(path)) return;
  const match = /^\/proxy\/([a-z0-9][a-z0-9-]{1,31})(\/.*)?$/.exec(path);
  if (!match) return;
  return {
    slug: match[1]!,
    suffix: match[2],
    search: question < 0 ? "" : value.slice(question),
  };
}

export function upstreamPath(
  target: URL,
  prefix: string,
  suffix: string,
  search: string,
  strip: boolean,
) {
  return (
    target.pathname.replace(/\/$/, "") +
    (strip ? suffix : prefix + suffix) +
    search
  );
}

export function requestHeaders(
  request: IncomingMessage,
  target: URL,
  keepHost: boolean,
  prefix: string,
  isLoomToken: (token: string) => boolean,
  upgrade = false,
  port = false,
): OutgoingHttpHeaders {
  const headers: OutgoingHttpHeaders = {};
  const announced = new Set(headerTokens(request.headers.connection));
  for (const [key, value] of Object.entries(request.headers)) {
    if (
      hopHeaders.has(key) ||
      announced.has(key) ||
      /^(?:x-forwarded-|x-loom-|x-nashub-|forwarded$|expect$|host$|cookie$|referer$|origin$)/.test(
        key,
      )
    )
      continue;
    if (key === "authorization") {
      const token = typeof value === "string" && authHeader.exec(value)?.[1];
      if (token && isLoomToken(token)) continue;
    }
    headers[key] = value;
  }
  const cookies = request.headers.cookie
    ?.split(";")
    .map((item) => item.trim())
    .filter((item) => !internalCookie(item.split("=", 1)[0]?.trim() ?? ""));
  if (cookies?.length) headers.cookie = cookies.join("; ");
  headers.host = keepHost ? request.headers.host : target.host;
  if (prefix) headers["x-forwarded-prefix"] = prefix;
  headers["x-forwarded-proto"] = isHttps(request) ? "https" : "http";
  if (port) {
    const client = request.headers["x-forwarded-for"];
    if (typeof client === "string" && isIP(client))
      headers["x-forwarded-for"] = client;
    headers["x-forwarded-host"] = request.headers.host;
  }
  if (request.headers.origin) headers.origin = target.origin;
  if (upgrade) {
    headers.connection = "Upgrade";
    headers.upgrade = "websocket";
  }
  return headers;
}

export function cookie(value: string, path: string, secure: boolean) {
  const [pair, ...attributes] = value.split(";").map((item) => item.trim());
  const name = pair?.split("=", 1)[0]?.trim();
  if (!pair || !name || !pair.includes("=") || internalCookie(name)) return;
  const kept = attributes.filter(
    (item) => !/^(?:domain\s*=|path\s*=)/i.test(item),
  );
  if (secure && !kept.some((item) => /^secure$/i.test(item)))
    kept.push("Secure");
  return [pair, ...kept, "Path=" + path].join("; ");
}

export function location(
  value: string,
  target: URL,
  path: string,
  prefix: string,
  currentOrigin: string,
) {
  try {
    const to = new URL(value, target.origin + path);
    if (to.origin !== target.origin) {
      if (
        !["https:", "http:"].includes(to.protocol) ||
        to.username ||
        to.password
      )
        return;
      if (
        to.origin === currentOrigin &&
        !(to.pathname === prefix || to.pathname.startsWith(prefix + "/"))
      )
        return;
      return to.href;
    }
    const mount = target.pathname.replace(/\/$/, "");
    const rel =
      mount && (to.pathname === mount || to.pathname.startsWith(mount + "/"))
        ? to.pathname.slice(mount.length) || "/"
        : to.pathname;
    return (
      (rel === prefix || rel.startsWith(prefix + "/") ? rel : prefix + rel) +
      to.search +
      to.hash
    );
  } catch {
    return;
  }
}

const suppressed =
  /^(?:access-control-|service-worker-allowed$|clear-site-data$|report-to$|reporting-endpoints$|nel$|refresh$|cross-origin-|content-security-policy-report-only$|strict-transport-security$|alt-svc$|permissions-policy$|link$)/i;

export function responseHeaders(
  input: IncomingHttpHeaders,
  target: URL,
  path: string,
  prefix: string,
  currentOrigin: string,
  upgrade = false,
  port = false,
): OutgoingHttpHeaders {
  const output: OutgoingHttpHeaders = {};
  const announced = new Set(headerTokens(input.connection));
  for (const [name, value] of Object.entries(input)) {
    if (
      announced.has(name) ||
      hopHeaders.has(name) ||
      suppressed.test(name) ||
      name === "set-cookie" ||
      name === "location"
    )
      continue;
    output[name] = value;
  }
  if (input.location) {
    const redirect = location(
      input.location,
      target,
      path,
      prefix,
      currentOrigin,
    );
    if (redirect)
      output.location =
        port && redirect.startsWith("/") ? currentOrigin + redirect : redirect;
  }
  const cookies = input["set-cookie"]?.flatMap(
    (value) =>
      cookie(value, prefix + "/", currentOrigin.startsWith("https:")) ?? [],
  );
  if (cookies?.length) output["set-cookie"] = cookies;
  const source = currentOrigin + prefix + "/";
  const ws = currentOrigin.replace(/^http/, "ws") + prefix + "/";
  const policy =
    "sandbox allow-scripts allow-forms allow-downloads; default-src 'none'; " +
    `script-src ${source} 'unsafe-inline'; style-src ${source} 'unsafe-inline'; img-src ${source} data: blob:; ` +
    `font-src ${source} data:; media-src ${source} blob:; connect-src ${source} ${ws}; ` +
    `form-action ${source}; base-uri ${source}; frame-ancestors 'none'; worker-src 'none'; object-src 'none'`;
  const policies = [
    input["content-security-policy"],
    port ? "frame-ancestors 'none'" : policy,
  ].filter((value): value is string => Boolean(value));
  output["content-security-policy"] = policies.join(", ");
  output["x-frame-options"] = "DENY";
  output["x-content-type-options"] = "nosniff";
  output["referrer-policy"] = "same-origin";
  output["cache-control"] = "no-store";
  output["x-robots-tag"] = "noindex, nofollow";
  if (upgrade) {
    output.connection = "Upgrade";
    output.upgrade = "websocket";
  }
  return output;
}
