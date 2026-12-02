import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { Gateway, publicPortSchema } from "./service.js";
import { loopback } from "./traffic.js";
import { origin } from "./transport.js";

// undefined is ordinary Loom ingress. null is an edge request with invalid
// credentials or routing metadata, which must never enter the control plane.
export function edgePort(
  request: IncomingMessage,
  gateway: Gateway,
): number | null | undefined {
  const secret = request.headers["x-loom-edge-secret"];
  const port = request.headers["x-loom-edge-port"];
  if (!loopback(request.socket.remoteAddress)) return;
  const edge = gateway.edge;
  const parsedOrigin = origin(request);
  const destination = parsedOrigin && new URL(parsedOrigin);
  if (secret === undefined && port === undefined)
    return edge &&
      destination &&
      destination.hostname === edge.hostname &&
      gateway.atPort(Number(destination.port))
      ? null
      : undefined;
  if (
    !edge ||
    typeof secret !== "string" ||
    !/^[a-f0-9]{64}$/.test(secret) ||
    typeof port !== "string" ||
    !/^\d{4,5}$/.test(port) ||
    !publicPortSchema.safeParse(Number(port)).success ||
    !timingSafeEqual(edge.secret, Buffer.from(secret, "hex")) ||
    parsedOrigin !== "https://" + edge.hostname + ":" + port
  )
    return null;
  return Number(port);
}
