import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { arch, hostname, platform } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import {
  terminalCommand,
  terminalLimit,
} from "../plugins/core-terminal/protocol.js";
import { NodeStreams, streamRequest } from "./streams.js";
import type { StreamProvider } from "./streams.js";
import type {
  TerminalEvent,
  TerminalSession,
} from "../plugins/core-terminal/protocol.js";
import {
  openShell,
  terminalSpawner,
  terminalStreamProvider,
} from "../plugins/core-terminal/shell.js";
import { createServer } from "../api.js";
import { loadConfig, loomEnv } from "../config.js";
import { HubError } from "../errors.js";
import type { Hub } from "../hub.js";
import type { JsonObject } from "../contracts.js";
import {
  actionRequest,
  bodyBytes,
  connectPath,
  headersFor,
  httpRequest,
  messageBytes,
  nodeToken,
  parseFrame,
  requestHeaders,
  requestId,
  responseHeaders,
  runId,
} from "./protocol.js";
import type { HttpRequest } from "./protocol.js";
import { manageFields } from "./management.js";
import { busCall, mcpHttpResult } from "./buses.js";
import type { McpRelay } from "./buses.js";
import { executeBus } from "./edge-buses.js";

interface Options {
  hub?: string;
  token?: string;
  tokenFile?: string;
  data?: string;
  profile?: string;
  tools?: string;
}

function endpoint(raw: string) {
  const url = new URL(raw);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["/", connectPath].includes(url.pathname)
  )
    throw Error("Invalid Loom hub URL");
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol === "http:") url.protocol = "ws:";
  if (
    url.protocol !== "wss:" &&
    !(
      url.protocol === "ws:" &&
      ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
    )
  )
    throw Error("Use a WSS hub URL for connections outside loopback");
  url.pathname = connectPath;
  return url;
}

function tokenFrom(options: Options) {
  const file = options.tokenFile ?? loomEnv("NODE_TOKEN_FILE");
  let nodeTokenValue = loomEnv("NODE_TOKEN") ?? options.token;
  if (file) {
    const stat = statSync(file);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0)
      throw Error("Node token file must be private");
    nodeTokenValue = readFileSync(file, "utf8").trim();
  }
  if (!nodeTokenValue || !nodeToken.test(nodeTokenValue))
    throw Error("Set LOOM_NODE_TOKEN or --token-file to a valid node token");
  return nodeTokenValue;
}

async function proxyLocal(
  frame: HttpRequest,
  origin: string,
  token: string,
  signal: AbortSignal,
) {
  if ((frame.kind === "ui") !== frame.path.startsWith("ui/"))
    throw new HubError(422, "invalid_node_request");
  const url = new URL(`/api/v1/p/${frame.plugin_id}/${frame.path}`, origin);
  if (frame.query && !frame.query.startsWith("?"))
    throw new HubError(422, "invalid_node_request");
  url.search = frame.query;
  const data =
    frame.body_base64 === undefined
      ? undefined
      : Buffer.from(frame.body_base64, "base64");
  if (data && data.length > bodyBytes)
    throw new HubError(413, "Node request body is too large");
  const response = await fetch(url, {
    method: frame.method,
    headers: {
      ...headersFor(frame.headers, requestHeaders),
      authorization: "Bearer " + token,
    },
    body: data ? new Uint8Array(data) : undefined,
    redirect: "manual",
    signal: AbortSignal.any([signal, AbortSignal.timeout(29000)]),
  });
  const chunks: Uint8Array[] = [];
  const reader = response.body?.getReader();
  if (reader) {
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > bodyBytes)
          throw new HubError(502, "Node response body is too large");
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  return {
    status: response.status,
    headers: headersFor(Object.fromEntries(response.headers), responseHeaders),
    body_base64: Buffer.concat(chunks).toString("base64"),
  };
}

function connect(
  app: ReturnType<typeof createServer>,
  url: URL,
  nodeToken: string,
  origin: string,
  localToken: string,
  dataDir: string,
  shutdown: AbortSignal,
  spawnTerminal: ReturnType<typeof terminalSpawner>,
) {
  const hub: Hub = app.hub;
  return new Promise<boolean>((resolve) => {
    const socket = new WebSocket(url, {
      headers: { authorization: "Bearer " + nodeToken },
      maxPayload: messageBytes,
      perMessageDeflate: false,
      handshakeTimeout: 10000,
      followRedirects: false,
    });
    const jobs = new Map<string, AbortController>();
    const terminals = new Map<string, TerminalSession>();
    const closeTerminal = (id: string) => {
      const session = terminals.get(id);
      terminals.delete(id);
      session?.close();
    };
    const mcpRequests = new Map<
      string,
      (response: ReturnType<typeof mcpHttpResult.parse>) => void
    >();
    let joined = false;
    let previous = "";
    let heartbeat = Date.now();
    const stop = () => socket.terminate();
    const send = (frame: JsonObject) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      const data = JSON.stringify(frame);
      if (
        Buffer.byteLength(data) > messageBytes ||
        socket.bufferedAmount > messageBytes
      )
        socket.terminate();
      else socket.send(data);
    };
    const providers = new Map<string, StreamProvider>();
    if (spawnTerminal)
      providers.set("terminal", terminalStreamProvider(spawnTerminal));
    const streams = new NodeStreams(providers);
    const relay: McpRelay = (request, parentSignal) =>
      new Promise((resolve, reject) => {
        if (mcpRequests.size >= 64) {
          reject(new Error("node_busy"));
          return;
        }
        const signal = AbortSignal.any([
          parentSignal,
          AbortSignal.timeout(30000),
        ]);
        const cleanup = () => {
          mcpRequests.delete(request.req_id);
          signal.removeEventListener("abort", abort);
        };
        const abort = () => {
          cleanup();
          reject(new Error("node_mcp_cancelled"));
        };
        if (signal.aborted) return abort();
        signal.addEventListener("abort", abort, { once: true });
        mcpRequests.set(request.req_id, (result) => {
          cleanup();
          resolve(result);
        });
        send({ type: "hub.mcp_http", ...request });
      });
    const publish = () => {
      const snapshot = hub.nodeSnapshot();
      const next = JSON.stringify(snapshot);
      if (next === previous) return;
      if (!joined)
        send({
          type: "hello",
          hostname: hostname(),
          os: platform(),
          arch: arch(),
          version: "0.1.0",
          terminal: !!spawnTerminal,
          streams: [...providers.keys()],
          ...snapshot,
        });
      else send({ type: "catalog.update", ...snapshot });
      previous = next;
      joined = true;
    };
    socket.on("open", () => {
      heartbeat = Date.now();
      publish();
    });
    socket.on("ping", () => {
      heartbeat = Date.now();
    });
    socket.on("error", stop);
    shutdown.addEventListener("abort", stop, { once: true });
    if (shutdown.aborted) stop();
    const timer = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (Date.now() - heartbeat >= 45000) return stop();
      publish();
    }, 5000).unref();
    socket.once("close", () => {
      clearInterval(timer);
      shutdown.removeEventListener("abort", stop);
      for (const job of jobs.values()) job.abort();
      for (const id of terminals.keys()) closeTerminal(id);
      streams.clear();
      resolve(joined);
    });
    socket.on("message", (raw, binary) => {
      try {
        if (binary) throw Error("Unexpected binary node message");
        const frame = parseFrame(raw.toString());
        if (
          typeof frame.type === "string" &&
          frame.type.startsWith("stream.")
        ) {
          const command = streamRequest.parse(frame);
          const { stream_id } = command;
          const output = (data: JsonObject) =>
            send({ type: "stream.output", stream_id, data });
          try {
            if (command.type === "stream.close") streams.close(stream_id);
            else if (command.type === "stream.input")
              streams.input(stream_id, command.data);
            else streams.open(stream_id, command.stream, command.data, output);
          } catch (error) {
            const code =
              error instanceof Error && error.message === "stream_busy"
                ? "busy"
                : "unavailable";
            output({ type: "error", code });
          }
          return;
        }
        if (
          frame.type === "action.cancel" ||
          frame.type === "http.cancel" ||
          frame.type === "plugin.manage.cancel" ||
          frame.type === "bus.cancel"
        ) {
          const key =
            frame.type === "action.cancel"
              ? runId.parse(frame.run_id)
              : requestId.parse(frame.req_id);
          jobs.get(key)?.abort();
          return;
        }
        if (
          typeof frame.type === "string" &&
          frame.type.startsWith("terminal.")
        ) {
          const command = terminalCommand.parse(frame);
          const id = command.terminal_id;
          const emit = (event: TerminalEvent) =>
            send({ type: "terminal.event", terminal_id: id, event });
          if (command.type === "terminal.close") closeTerminal(id);
          else if (command.type === "terminal.control") {
            try {
              terminals.get(id)?.control(command.command);
            } catch {
              closeTerminal(id);
              emit({ type: "error", code: "disconnected" });
            }
          } else if (!spawnTerminal)
            emit({ type: "error", code: "unavailable" });
          else if (terminals.has(id) || terminals.size >= terminalLimit)
            emit({ type: "error", code: "busy" });
          else {
            try {
              const session = openShell(spawnTerminal, command, (event) => {
                if (event.type === "exit") closeTerminal(id);
                emit(event);
              });
              terminals.set(id, session);
              emit({ type: "ready" });
            } catch {
              emit({ type: "error", code: "unavailable" });
            }
          }
        } else if (frame.type === "hub.mcp_http.result") {
          const result = mcpHttpResult.parse(frame);
          mcpRequests.get(result.req_id)?.(result);
        } else if (
          frame.type === "engine.run" ||
          frame.type === "engine.list_models" ||
          frame.type === "summary.collect"
        ) {
          const command = busCall.parse(frame);
          if (jobs.has(command.req_id) || jobs.size >= 64)
            throw Error("Unexpected node bus request");
          const job = new AbortController();
          jobs.set(command.req_id, job);
          const reply = (result: JsonObject) => {
            if (!job.signal.aborted)
              send({
                type: command.type + ".result",
                req_id: command.req_id,
                ...result,
              });
          };
          void executeBus(hub, command, dataDir, job.signal, relay)
            .then(
              (data) => reply({ data }),
              () => reply({ error: "node_bus_failed" }),
            )
            .finally(() => jobs.delete(command.req_id));
        } else if (frame.type === "plugin.manage") {
          const id = requestId.parse(frame.req_id);
          const command = manageFields.parse(frame);
          if (jobs.has(id) || jobs.size >= 64)
            throw Error("Unexpected management request");
          const job = new AbortController();
          jobs.set(id, job);
          void app
            .inject({
              method: command.method,
              url: "/api/v1/" + command.path,
              headers: { authorization: "Bearer " + localToken },
              ...(command.body === undefined ? {} : { payload: command.body }),
            })
            .then((response) => {
              publish();
              if (job.signal.aborted) return;
              send({
                type: "plugin.manage.result",
                req_id: id,
                status: response.statusCode,
                data: response.json(),
              });
            })
            .catch(() => {
              if (!job.signal.aborted)
                send({
                  type: "plugin.manage.result",
                  req_id: id,
                  status: 500,
                  data: { error: "node_management_failed" },
                });
            })
            .finally(() => jobs.delete(id));
        } else if (frame.type === "action.invoke") {
          const action = actionRequest.parse(frame);
          if (jobs.has(action.run_id) || jobs.size >= 64)
            throw Error("Unexpected action");
          const job = new AbortController();
          jobs.set(action.run_id, job);
          void hub
            .executeFromHub(action, job.signal, (stream, message) => {
              if (!job.signal.aborted)
                send({
                  type: "action.log",
                  run_id: action.run_id,
                  stream,
                  message: message.slice(0, 32768),
                });
            })
            .then(
              (result) =>
                send({
                  type: "action.result",
                  run_id: action.run_id,
                  req_id: action.req_id,
                  ...result,
                }),
              (error: unknown) =>
                send({
                  type: "action.result",
                  run_id: action.run_id,
                  req_id: action.req_id,
                  status: "failed",
                  result: {
                    ok: false,
                    summary:
                      error instanceof HubError &&
                      error.message === "node_package_changed"
                        ? error.message
                        : "node_execution_failed",
                  },
                }),
            )
            .finally(() => jobs.delete(action.run_id));
        } else if (frame.type === "http.proxy") {
          const http = httpRequest.parse(frame);
          if (jobs.has(http.req_id) || jobs.size >= 64)
            throw Error("Unexpected HTTP request");
          const job = new AbortController();
          jobs.set(http.req_id, job);
          void proxyLocal(http, origin, localToken, job.signal)
            .then(
              (response) =>
                send({
                  type: "http.response",
                  req_id: http.req_id,
                  ...response,
                }),
              () =>
                send({
                  type: "http.response",
                  req_id: http.req_id,
                  status: 502,
                  headers: { "content-type": "application/json" },
                  body_base64: Buffer.from(
                    '{"error":"node_proxy_failed"}',
                  ).toString("base64"),
                }),
            )
            .finally(() => jobs.delete(http.req_id));
        } else throw Error("Unexpected node frame");
      } catch {
        stop();
      }
    });
  });
}

export async function runNode(options: Options) {
  const url = endpoint(options.hub ?? loomEnv("HUB_URL") ?? "");
  const token = tokenFrom(options);
  const localToken = randomBytes(32).toString("hex");
  const config = loadConfig({
    ...options,
    edge: true,
    adminToken: localToken,
    nodeSecret: token,
  });
  const app = createServer(config, { edge: true });
  const spawnTerminal = terminalSpawner(config);
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  const reload = () => {
    void app.hub
      .reload()
      .catch(() => console.error("Node profile reload failed"));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", reload);
  try {
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    let backoff = 1000;
    while (!shutdown.signal.aborted) {
      const joined = await connect(
        app,
        url,
        token,
        origin,
        localToken,
        config.data,
        shutdown.signal,
        spawnTerminal,
      );
      if (joined) backoff = 1000;
      await delay(backoff + Math.random() * 250, undefined, {
        signal: shutdown.signal,
      }).catch(() => {});
      backoff = Math.min(30000, backoff * 2);
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    process.off("SIGHUP", reload);
    await app.close();
  }
}
