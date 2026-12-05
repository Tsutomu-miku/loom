import type { ToolName } from "./protocol.js";
import { isObject } from "./contracts.js";
import type { JsonObject } from "./contracts.js";

export class ClientError extends Error {
  constructor(readonly body: JsonObject) {
    super(
      typeof body.error === "string"
        ? body.error
        : "Control plane request failed",
    );
  }
}

export function errorBody(error: unknown): JsonObject {
  if (error instanceof ClientError) return error.body;
  return { error: error instanceof Error ? error.message : "Request failed" };
}

export class Client {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor() {
    this.baseUrl =
      process.env.LOOM_API_URL ??
      process.env.NASHUB_API_URL ??
      "http://127.0.0.1:3080";
    const parsed = new URL(this.baseUrl);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error(
        "LOOM_API_URL must be an HTTP(S) URL without embedded credentials",
      );
    }
    this.token = process.env.LOOM_TOKEN ?? process.env.NASHUB_TOKEN ?? "";
    if (!/^[!-~]{24,512}$/.test(this.token))
      throw new Error("Set LOOM_TOKEN to a valid API token");
  }

  call(
    name: ToolName,
    args: JsonObject,
    signal?: AbortSignal,
  ): Promise<unknown> {
    switch (name) {
      case "catalog_list":
        return this.request("/catalog", undefined, args);
      case "describe_action":
        return this.request(
          `/actions/${encodeURIComponent(String(args.fqn))}`,
          undefined,
          { node_id: args.node_id },
        );
      case "describe_actions":
        return this.request("/actions/describe", args, undefined, signal);
      case "batch_invoke":
        return this.request("/actions/batch", args, undefined, signal, 45000);
      case "invoke_action": {
        const { fqn, ...body } = args;
        return this.request(
          `/actions/${encodeURIComponent(String(fqn))}/invoke`,
          body,
        );
      }
      case "get_run": {
        const { run_id, ...query } = args;
        return this.request(
          `/runs/${encodeURIComponent(String(run_id))}`,
          undefined,
          query,
          signal,
        );
      }
      case "list_runs":
        return this.request("/runs", undefined, args);
      case "validate_draft":
        return this.request("/drafts/validate", args);
    }
  }

  async request(
    path: string,
    body?: JsonObject,
    query?: JsonObject,
    signal?: AbortSignal,
    timeoutMs = 15000,
  ): Promise<unknown> {
    const url = new URL(`/api/v1${path}`, this.baseUrl);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body !== undefined && { "Content-Type": "application/json" }),
        },
        method: body === undefined ? "GET" : "POST",
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error("Could not reach the control plane");
    }
    const value: unknown = await response.json().catch(() => {
      throw new Error("Control plane returned a non-JSON response");
    });
    if (!response.ok)
      throw new ClientError(
        isObject(value) ? value : { error: `HTTP ${response.status}` },
      );
    return value;
  }
}
