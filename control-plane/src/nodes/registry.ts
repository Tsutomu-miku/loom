import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { arch, hostname, platform } from "node:os";
import { WebSocket, WebSocketServer } from "ws";
import { HubError } from "../errors.js";
import { isObject } from "../contracts.js";
import type { Action, Invocation, JsonObject } from "../contracts.js";
import type { CatalogFilters, Scope } from "../registry.js";
import type { Redactor } from "../secrets.js";
import type { NodeRecord, NodeStore } from "./store.js";
import {
  actionLog,
  actionResult,
  connectPath,
  httpResponse,
  messageBytes,
  metadata,
  parseFrame,
  readSnapshot,
} from "./protocol.js";
import type { CatalogItem, HttpRequest, Snapshot } from "./protocol.js";

type Event = (type: string, payload: JsonObject) => void;
type Resolve = (payload: JsonObject) => void;

// Keep schema property names such as "token"; scrub the actual values.
function redactSnapshot(value: unknown, redact: Redactor): unknown {
  if (typeof value === "string") return redact.text(value);
  if (Array.isArray(value))
    return value.map((entry) => redactSnapshot(entry, redact));
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      redact.text(key),
      redactSnapshot(entry, redact),
    ]),
  );
}
type Pending = {
  type: "action.result" | "http.response";
  runId?: string;
  resolve: Resolve;
  onLog?: (stream: "stdout" | "stderr", text: string) => void;
};
const disconnected = () => new HubError(503, "node_disconnected");
export const localNode = {
  id: "local",
  kind: "local" as const,
  status: "online" as const,
  tags: [],
  name: process.env.LOOM_NODE_NAME?.trim() || hostname(),
  hostname: hostname(),
  os: platform(),
  arch: arch(),
  version: "0.1.0",
  createdAt: null,
  lastSeenAt: null,
  latencyMs: 0,
};

export class NodeLink {
  readonly closed = new AbortController();
  private readonly pending = new Map<string, Pending>();
  private readonly actions = new Map<string, Pending>();
  snapshot?: Snapshot;
  latencyMs: number | null = null;
  lastPong = Date.now();
  private pingAt?: number;

  constructor(readonly socket: WebSocket) {}

  pong(buffer: Buffer) {
    if (this.pingAt === undefined || buffer.toString() !== String(this.pingAt))
      return false;
    this.lastPong = Date.now();
    this.latencyMs = Math.max(0, this.lastPong - this.pingAt);
    this.pingAt = undefined;
    return true;
  }

  ping() {
    if (Date.now() - this.lastPong >= 45000) return this.close();
    this.pingAt = Date.now();
    this.socket.ping(String(this.pingAt));
  }

  close() {
    this.closed.abort(disconnected());
    this.socket.terminate();
  }

  private send(frame: JsonObject) {
    if (this.closed.signal.aborted || this.socket.readyState !== WebSocket.OPEN)
      throw disconnected();
    const data = JSON.stringify(frame);
    if (Buffer.byteLength(data) > messageBytes)
      throw new HubError(413, "Node request is too large");
    if (this.socket.bufferedAmount > messageBytes)
      throw new HubError(503, "node_busy");
    this.socket.send(data);
  }

  receive(frame: JsonObject) {
    if (frame.type === "action.log") {
      const log = actionLog.parse(frame);
      this.actions.get(log.run_id)?.onLog?.(log.stream, log.message);
    } else if (
      frame.type === "action.result" ||
      frame.type === "http.response"
    ) {
      const parsed =
        frame.type === "action.result"
          ? actionResult.parse(frame)
          : httpResponse.parse(frame);
      const wait = this.pending.get(parsed.req_id);
      if (
        wait?.type === parsed.type &&
        (!("run_id" in parsed) || wait.runId === parsed.run_id)
      )
        wait.resolve(parsed);
    } else throw Error("Unexpected node response");
  }

  invoke(
    fqn: string,
    revision: string,
    invocation: Invocation,
    action: Action,
    signal: AbortSignal,
    onLog: NonNullable<Pending["onLog"]>,
  ) {
    const { run_id, actor, trigger, dry_run, reason, input } = invocation;
    return this.request(
      "action.result",
      {
        type: "action.invoke",
        run_id,
        actor,
        trigger,
        dry_run,
        reason,
        input,
        fqn,
        package_revision: revision,
      },
      ((action.timeout_seconds ?? 300) + 2) * 1000,
      signal,
      invocation.run_id,
      onLog,
    );
  }

  proxy(frame: Omit<HttpRequest, "req_id" | "type">, signal: AbortSignal) {
    return this.request(
      "http.response",
      { type: "http.proxy", ...frame },
      30000,
      signal,
    );
  }

  private request(
    type: Pending["type"],
    frame: JsonObject,
    timeout: number,
    caller: AbortSignal,
    runId?: string,
    onLog?: Pending["onLog"],
  ): Promise<JsonObject> {
    if (this.closed.signal.aborted) return Promise.reject(disconnected());
    if (this.pending.size >= 64)
      return Promise.reject(new HubError(503, "node_busy"));
    const signal = AbortSignal.any([
      this.closed.signal,
      caller,
      AbortSignal.timeout(timeout),
    ]);
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const remove = () => {
        this.pending.delete(id);
        if (runId) this.actions.delete(runId);
        signal.removeEventListener("abort", abort);
      };
      const abort = () => {
        remove();
        if (!this.closed.signal.aborted) {
          try {
            this.send(
              runId
                ? { type: "action.cancel", run_id: runId }
                : { type: "http.cancel", req_id: id },
            );
          } catch {
            /* The socket can close between the abort and cancel. */
          }
        }
        reject(
          this.closed.signal.aborted
            ? disconnected()
            : new HubError(504, "node_timeout"),
        );
      };
      if (signal.aborted) return abort();
      const wait = {
        type,
        runId,
        onLog,
        resolve: (payload: JsonObject) => {
          remove();
          resolve(payload);
        },
      };
      this.pending.set(id, wait);
      if (runId) this.actions.set(runId, wait);
      signal.addEventListener("abort", abort, { once: true });
      try {
        this.send({ ...frame, req_id: id });
      } catch (error) {
        remove();
        reject(error);
      }
    });
  }
}

export class NodeRegistry {
  private readonly sockets = new Map<string, NodeLink>();
  private readonly offline = new Map<string, NodeJS.Timeout>();
  private readonly wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: messageBytes,
  });
  private stopListening?: () => void;
  private closed = false;

  constructor(
    private readonly store: NodeStore,
    private readonly redact: Redactor,
    private readonly event: Event,
    private readonly localCatalog: () => CatalogItem[],
  ) {}

  listen(server: Server) {
    const upgrade = (
      request: IncomingMessage,
      socket: Duplex,
      head: Buffer,
    ) => {
      if (request.url?.split("?", 1)[0] !== connectPath) {
        socket.end(
          "HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return;
      }
      const token = /^Bearer (loom_node_[a-f0-9]{64})$/.exec(
        request.headers.authorization ?? "",
      )?.[1];
      const id =
        request.url === connectPath && token && this.store.authenticate(token);
      if (!id || this.closed) {
        socket.end(
          "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return;
      }
      this.redact.add(token);
      this.wss.handleUpgrade(request, socket, head, (ws) => this.admit(id, ws));
    };
    server.on("upgrade", upgrade);
    const timer = setInterval(() => {
      for (const link of this.sockets.values()) link.ping();
    }, 15000).unref();
    this.stopListening = () => {
      server.off("upgrade", upgrade);
      clearInterval(timer);
    };
  }

  private admit(id: string, socket: WebSocket) {
    const link = new NodeLink(socket);
    const old = this.sockets.get(id);
    this.sockets.set(id, link);
    if (old) {
      if (old.snapshot) this.queueOffline(id, "replaced");
      old.close();
    }
    const handshake = setTimeout(() => link.close(), 10000).unref();
    socket.on("error", () => link.close());
    socket.on("pong", (buffer) => {
      if (link.pong(buffer) && link.snapshot && this.sockets.get(id) === link)
        this.store.seen(id);
    });
    socket.on("message", (raw, binary) => {
      try {
        if (binary || this.sockets.get(id) !== link)
          throw Error("Invalid sender");
        const frame = parseFrame(raw.toString());
        if (frame.type === "hello" && !link.snapshot) {
          const snapshot = readSnapshot(
            redactSnapshot(frame, this.redact) as JsonObject,
          );
          const meta = metadata.parse(this.redact.value(frame));
          this.store.seen(id, meta);
          link.snapshot = snapshot;
          clearTimeout(handshake);
          const timer = this.offline.get(id);
          if (timer) clearTimeout(timer);
          this.offline.delete(id);
          this.event("core.node.online", {
            node_id: id,
            name: this.store.get(id)?.name,
          });
          return;
        }
        if (!link.snapshot) throw Error("Node handshake required");
        if (frame.type === "catalog.update")
          link.snapshot = readSnapshot(
            redactSnapshot(frame, this.redact) as JsonObject,
          );
        else link.receive(frame);
      } catch {
        link.close();
      }
    });
    socket.once("close", () => {
      clearTimeout(handshake);
      link.closed.abort(disconnected());
      if (this.sockets.get(id) !== link) return;
      this.sockets.delete(id);
      if (link.snapshot && !this.closed)
        this.queueOffline(id, "node_disconnected");
    });
  }

  private queueOffline(id: string, reason: string) {
    const previous = this.offline.get(id);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      this.offline.delete(id);
      const node = this.store.get(id);
      if (node && !this.sockets.get(id)?.snapshot)
        this.event("core.node.offline", {
          node_id: id,
          name: node.name,
          reason,
        });
    }, 5000).unref();
    this.offline.set(id, timer);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.stopListening?.();
    for (const timeout of this.offline.values()) clearTimeout(timeout);
    for (const link of this.sockets.values()) link.close();
    this.sockets.clear();
    this.wss.close();
  }

  private view(record: NodeRecord) {
    const link = this.sockets.get(record.id);
    const catalog = link?.snapshot?.catalog ?? [];
    return {
      ...record,
      kind: "remote" as const,
      status:
        link?.snapshot && !link.closed.signal.aborted ? "online" : "offline",
      latencyMs: link?.latencyMs ?? null,
      pluginCount: catalog.length,
      actionCount: catalog.reduce(
        (count, entry) => count + entry.actions.length,
        0,
      ),
    };
  }

  list() {
    const local = this.localCatalog();
    return [
      {
        ...localNode,
        pluginCount: local.length,
        actionCount: local.reduce(
          (count, entry) => count + entry.actions.length,
          0,
        ),
      },
      ...this.store.list().map((node) => this.view(node)),
    ];
  }

  create(id: string, name: string, tags: string[]) {
    if (id === "local") throw new HubError(422, "local_node_is_reserved");
    if (this.store.get(id)) throw new HubError(409, "node_exists");
    if (this.store.list().length >= 64) throw new HubError(409, "node_limit");
    const token = this.newToken();
    this.store.create(id, this.redact.text(name), tags, token);
    return { node: this.view(this.record(id)), token };
  }

  rotate(id: string) {
    this.record(id);
    const token = this.newToken();
    this.store.rotate(id, token);
    this.sockets.get(id)?.close();
    return {
      node: {
        ...this.view(this.record(id)),
        status: "offline",
        latencyMs: null,
      },
      token,
    };
  }

  remove(id: string) {
    this.record(id);
    this.store.revoke(id);
    this.sockets.get(id)?.close();
    return { removed: true };
  }

  update(id: string, name?: string, tags?: string[]) {
    const previous = this.record(id);
    this.store.update(
      id,
      name === undefined ? previous.name : this.redact.text(name),
      tags ?? previous.tags,
    );
    return this.view(this.record(id));
  }

  private newToken() {
    const token = "loom_node_" + randomBytes(32).toString("hex");
    this.redact.add(token);
    return token;
  }

  private record(id: string) {
    if (id === "local") throw new HubError(422, "local_node_is_reserved");
    const record = this.store.get(id);
    if (!record) throw new HubError(404, "node_not_found");
    return record;
  }

  connected(id: string) {
    const { name } = this.record(id);
    const link = this.sockets.get(id);
    if (!link?.snapshot || link.closed.signal.aborted)
      throw new HubError(503, "node_offline");
    return { name, link, snapshot: link.snapshot };
  }

  catalog(scope: Scope, filters: CatalogFilters & { node_id?: string }) {
    const ids = filters.node_id
      ? [filters.node_id]
      : this.store.list().map(({ id }) => id);
    return ids.flatMap((id) => {
      const link = this.sockets.get(id);
      if (!filters.node_id && (!link?.snapshot || link.closed.signal.aborted))
        return [];
      const { name, snapshot } = this.connected(id);
      const keyword = filters.keyword?.toLowerCase();
      return snapshot.catalog
        .filter(
          (row) =>
            (!scope.tools || scope.tools.includes(row.id)) &&
            (!scope.tags ||
              row.tags.some((tag) => scope.tags?.includes(tag))) &&
            filters.enabled !== false &&
            (!filters.kind || filters.kind === row.kind) &&
            (!filters.tag || row.tags.includes(filters.tag)) &&
            (!keyword ||
              [
                row.id,
                row.name,
                row.description,
                ...row.tags,
                ...row.actions.flatMap((action) => [
                  action.id,
                  action.name,
                  action.description,
                ]),
              ].some((value) => value?.toLowerCase().includes(keyword))),
        )
        .map((row) => ({ ...row, node_id: id, node_name: name }));
    });
  }

  find(scope: Scope, fqn: string, nodeId?: string) {
    return this.catalog(scope, { node_id: nodeId }).flatMap((entry) => {
      if (!entry.actions.some((action) => action.fqn === fqn)) return [];
      const { snapshot, link } = this.connected(entry.node_id);
      const contract = snapshot.contracts.find(
        (candidate) => candidate.fqn === fqn,
      );
      return contract ? [{ entry, contract, link }] : [];
    });
  }
}
