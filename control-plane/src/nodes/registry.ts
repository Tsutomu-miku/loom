import { randomBytes, randomUUID } from "node:crypto";
import { arch, hostname, platform } from "node:os";
import { WebSocket, WebSocketServer } from "ws";
import { HubError } from "../errors.js";
import { isObject } from "../contracts.js";
import type { Action, Invocation, JsonObject } from "../contracts.js";
import type { CatalogFilters, Scope } from "../registry.js";
import type { Redactor } from "../secrets.js";
import type { NodeRecord, NodeStore } from "./store.js";
import { manageResult } from "./management.js";
import type { manageFields } from "./management.js";
import type { z } from "zod";
import { busResult, mcpHttp, permittedMcpPath } from "./buses.js";
import type { McpRelay } from "./buses.js";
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
import { terminalNodeEvent } from "../plugins/core-terminal/protocol.js";
import { streamOutput } from "./streams.js";
import type { NodeStream } from "./streams.js";
import type { Upgrades } from "../kernel/upgrades.js";
import type {
  TerminalEvent,
  TerminalSession,
  TerminalSize,
} from "../plugins/core-terminal/protocol.js";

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
  type:
    | "action.result"
    | "http.response"
    | "plugin.manage.result"
    | z.infer<typeof busResult>["type"];
  runId?: string;
  resolve: Resolve;
  onLog?: (stream: "stdout" | "stderr", text: string) => void;
  mcp?: { relay: McpRelay; signal: AbortSignal };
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
  private readonly terminals = new Map<
    string,
    (event: TerminalEvent) => void
  >();
  snapshot?: Snapshot;
  terminalAvailable = false;
  readonly streams = new Set<string>();
  private readonly openStreams = new Map<string, Resolve>();
  latencyMs: number | null = null;
  lastPong = Date.now();
  private pingAt?: number;
  private mcpInFlight = 0;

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
    if (frame.type === "stream.output") {
      const { stream_id, data } = streamOutput.parse(frame);
      this.openStreams.get(stream_id)?.(data);
    } else if (frame.type === "terminal.event") {
      const { terminal_id, event } = terminalNodeEvent.parse(frame);
      this.terminals.get(terminal_id)?.(event);
    } else if (frame.type === "hub.mcp_http") {
      const request = mcpHttp.parse(frame);
      void this.proxyMcp(request, this.pending.get(request.engine_req_id)?.mcp);
    } else if (frame.type === "action.log") {
      const log = actionLog.parse(frame);
      this.actions.get(log.run_id)?.onLog?.(log.stream, log.message);
    } else if (
      frame.type === "action.result" ||
      frame.type === "http.response" ||
      frame.type === "plugin.manage.result"
    ) {
      const parsed =
        frame.type === "action.result"
          ? actionResult.parse(frame)
          : frame.type === "http.response"
            ? httpResponse.parse(frame)
            : manageResult.parse(frame);
      const wait = this.pending.get(parsed.req_id);
      if (
        wait?.type === parsed.type &&
        (!("run_id" in parsed) || wait.runId === parsed.run_id)
      )
        wait.resolve(parsed);
    } else {
      const parsed = busResult.parse(frame);
      const wait = this.pending.get(parsed.req_id);
      if (wait?.type === parsed.type) wait.resolve(parsed);
    }
  }

  openLegacyTerminal(
    { cols, rows }: TerminalSize,
    emit: (event: TerminalEvent) => void,
  ): TerminalSession {
    const terminal_id = randomUUID();
    const disconnect = () => emit({ type: "error", code: "disconnected" });
    this.send({ type: "terminal.open", terminal_id, cols, rows });
    this.terminals.set(terminal_id, emit);
    this.closed.signal.addEventListener("abort", disconnect, { once: true });
    return {
      control: (command) =>
        this.send({ type: "terminal.control", terminal_id, command }),
      close: () => {
        this.terminals.delete(terminal_id);
        this.closed.signal.removeEventListener("abort", disconnect);
        if (!this.closed.signal.aborted) {
          try {
            this.send({ type: "terminal.close", terminal_id });
          } catch {
            // Losing the link also closes every shell owned by it.
            this.close();
          }
        }
      },
    };
  }

  openStream(
    name: string,
    data: JsonObject,
    output: Resolve,
    disconnect: () => void,
  ): NodeStream {
    if (!this.streams.has(name)) throw new HubError(503, "stream_unavailable");
    if (this.openStreams.size >= 32) throw new HubError(429, "stream_busy");
    const id = randomUUID();
    this.send({ type: "stream.open", stream_id: id, stream: name, data });
    this.openStreams.set(id, output);
    const cleanup = () => {
      this.openStreams.delete(id);
      this.closed.signal.removeEventListener("abort", stopped);
    };
    const stopped = () => {
      cleanup();
      disconnect();
    };
    this.closed.signal.addEventListener("abort", stopped, { once: true });
    return {
      input: (payload) => {
        if (this.openStreams.has(id))
          this.send({ type: "stream.input", stream_id: id, data: payload });
      },
      close: () => {
        if (!this.openStreams.has(id)) return;
        cleanup();
        try {
          this.send({ type: "stream.close", stream_id: id });
        } catch {
          this.close();
        }
      },
    };
  }

  private async proxyMcp(
    request: z.infer<typeof mcpHttp>,
    scope: Pending["mcp"],
  ) {
    let response: { status: number; data: unknown } = {
      status: 403,
      data: { error: "node_mcp_scope_required" },
    };
    if (
      scope &&
      !scope.signal.aborted &&
      permittedMcpPath(request.method, request.path) &&
      this.mcpInFlight < 64
    ) {
      this.mcpInFlight++;
      try {
        response = await scope.relay(request, scope.signal);
      } catch {
        response = { status: 502, data: { error: "node_mcp_relay_failed" } };
      } finally {
        this.mcpInFlight--;
      }
    }
    try {
      this.send({
        type: "hub.mcp_http.result",
        req_id: request.req_id,
        ...response,
      });
    } catch {
      /* The socket may close while the local request is in flight. */
    }
  }

  callBus(
    type: "engine.list_models" | "engine.run" | "summary.collect",
    fields: JsonObject,
    timeout: number,
    signal?: AbortSignal,
    relay?: McpRelay,
  ) {
    return this.request(
      `${type}.result`,
      { type, ...fields },
      timeout,
      signal ?? new AbortController().signal,
      undefined,
      undefined,
      relay,
    ).then((value) => {
      const response = busResult.parse(value);
      if (response.error) throw new Error(response.error);
      return response.data;
    });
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

  managePlugins(frame: z.infer<typeof manageFields>, signal: AbortSignal) {
    const slow =
      frame.path.startsWith("sources/") ||
      frame.path.endsWith("/update") ||
      frame.path === "packs/install";
    return this.request(
      "plugin.manage.result",
      { type: "plugin.manage", ...frame },
      slow ? 180000 : 30000,
      signal,
    ).then((value) => manageResult.parse(value));
  }

  private request(
    type: Pending["type"],
    frame: JsonObject,
    timeout: number,
    caller: AbortSignal,
    runId?: string,
    onLog?: Pending["onLog"],
    relay?: McpRelay,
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
      const mcpLifetime = relay && new AbortController();
      const remove = () => {
        mcpLifetime?.abort();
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
                : {
                    type:
                      type === "plugin.manage.result"
                        ? "plugin.manage.cancel"
                        : type.startsWith("engine.") ||
                            type.startsWith("summary.")
                          ? "bus.cancel"
                          : "http.cancel",
                    req_id: id,
                  },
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
        ...(relay &&
          mcpLifetime && { mcp: { relay, signal: mcpLifetime.signal } }),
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

  listen(upgrades: Upgrades) {
    const unregister = upgrades.register((request, socket, head) => {
      if (request.url?.split("?", 1)[0] !== connectPath) return false;
      const token = /^Bearer (loom_node_[a-f0-9]{64})$/.exec(
        request.headers.authorization ?? "",
      )?.[1];
      const id =
        request.url === connectPath && token && this.store.authenticate(token);
      if (!id || this.closed) {
        socket.end(
          "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return true;
      }
      this.redact.add(token);
      this.wss.handleUpgrade(request, socket, head, (ws) => this.admit(id, ws));
      return true;
    });
    const timer = setInterval(() => {
      for (const link of this.sockets.values()) link.ping();
    }, 15000).unref();
    this.stopListening = () => {
      unregister();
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
          link.terminalAvailable = meta.terminal === true;
          for (const stream of meta.streams ?? []) link.streams.add(stream);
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

  online() {
    return this.store.list().flatMap((node) => {
      const link = this.sockets.get(node.id);
      return link?.snapshot && !link.closed.signal.aborted
        ? [{ node, link, snapshot: link.snapshot }]
        : [];
    });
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
                  action.fqn,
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
