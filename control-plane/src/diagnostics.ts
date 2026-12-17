import { AsyncLocalStorage } from "node:async_hooks";

// Keep this separate from the event bus: a broken handler or notification
// transport must not generate another event or change the result of a send.
type Failure =
  | "http.server_error"
  | "run.failed"
  | "run.timed_out"
  | "run.persist_failed"
  | "run.broadcast_failed"
  | "plugin.load_failed"
  | "plugin.activate_failed"
  | "plugin.cleanup_failed"
  | "profile.load_failed"
  | "event.handler_failed"
  | "event.depth_limit"
  | "channel.send_failed"
  | "engine.run_failed";
interface Fields {
  plugin?: string;
  operation?: string;
  status?: number;
  durationMs?: number;
  deliveryId?: string;
  contextAgeSeconds?: number;
  code?: string;
}
const identifier = /^[a-z][a-z0-9_.-]{0,95}$/;
export const deliveryIdPattern =
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const knownCode =
  /^(?:HTTP [45]\d\d|weixin_rejected(?:_(?:ret|errcode)_-?\d{1,10}){0,2}|weixin_activation_required|weixin_delivery_unconfirmed|network_error|timeout|response_too_large|provider_rejected|channel_operation_failed|channel_not_found|channel_send_unsupported|invalid_channel_message|engine_cancelled|engine_failed|engine_unavailable|engine_capability_unavailable|command_exit_\d{1,3}|invalid_result|execution_failed|node_timeout|node_disconnected|control_plane_stopping)$/;

type RecordLine = Fields & { ts: string; event: Failure; runId?: string };
export class Diagnostics {
  private readonly runs = new AsyncLocalStorage<string>();
  private readonly recent: RecordLine[] = [];

  inRun<T>(id: string, fn: () => T) {
    return this.runs.run(id, fn);
  }

  snapshot() {
    return this.recent.map((row) => ({ ...row })).reverse();
  }

  failure(event: Failure, fields: Fields = {}) {
    try {
      // Never spread caller objects or log exception text, URLs or payloads.
      const row: RecordLine = { ts: new Date().toISOString(), event };
      const runId = this.runs.getStore();
      if (runId?.startsWith("run_") && deliveryIdPattern.test(runId.slice(4)))
        row.runId = runId;
      for (const key of ["plugin", "operation"] as const) {
        const value = fields[key];
        if (typeof value === "string" && identifier.test(value))
          row[key] = value;
      }
      if (
        typeof fields.deliveryId === "string" &&
        deliveryIdPattern.test(fields.deliveryId)
      )
        row.deliveryId = fields.deliveryId;
      if (typeof fields.code === "string" && knownCode.test(fields.code))
        row.code = fields.code;
      for (const key of [
        "durationMs",
        "status",
        "contextAgeSeconds",
      ] as const) {
        const n = fields[key];
        if (
          typeof n === "number" &&
          Number.isFinite(n) &&
          n >= 0 &&
          n <= Number.MAX_SAFE_INTEGER
        )
          row[key] = Math.round(n);
      }
      this.recent.push(row);
      if (this.recent.length > 200) this.recent.shift();
      console.error(JSON.stringify(row));
    } catch {
      // Diagnostics are best effort, including during shutdown.
    }
  }
}
