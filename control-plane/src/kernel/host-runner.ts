import { mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { validateResult, validateValue } from "../contracts.js";
import type { Action, Invocation, Result } from "../contracts.js";
import { Redactor, secretValues } from "../secrets.js";
import type { HostHandler } from "./types.js";
import type { LogSink } from "../runner.js";

export async function runHost(
  handler: HostHandler,
  action: Action,
  invocation: Invocation,
  data: string,
  secrets: string[],
  shutdown: AbortSignal,
  onLog?: LogSink,
): Promise<{ status: "succeeded" | "failed" | "timed_out"; result: Result }> {
  const deadline = AbortSignal.timeout((action.timeout_seconds ?? 300) * 1000);
  const signal = AbortSignal.any([shutdown, deadline]);
  const redact = new Redactor(secrets);
  const directory = join(data, "logs");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let logBytes = 0;
  const finish = (
    summary: string,
    status = "failed" as "failed" | "timed_out",
  ) => ({ status, result: { ok: false, summary } });
  if (signal.aborted) return finish("control_plane_stopping");
  try {
    const value: unknown = await handler(invocation, {
      signal,
      log(message, stream = "stdout") {
        if (signal.aborted) return;
        const safe = redact.text(String(message)).slice(0, 32768);
        const line =
          JSON.stringify({
            ts: new Date().toISOString(),
            stream,
            message: safe,
          }) + "\n";
        logBytes += Buffer.byteLength(line);
        if (logBytes <= 1024 * 1024) {
          appendFileSync(join(directory, invocation.run_id + ".ndjson"), line, {
            mode: 0o600,
          });
          onLog?.(stream, safe);
        }
      },
    });
    if (deadline.aborted) return finish("timeout", "timed_out");
    if (shutdown.aborted) return finish("control_plane_stopping");
    if (
      !validateResult(value) ||
      validateValue(action.output_schema, value.data ?? {}, false).length
    )
      return finish("invalid_result");
    const outputRedactor = new Redactor([
      ...secrets,
      ...secretValues(action.output_schema, value.data),
    ]);
    // Preserve the envelope keys even when a very short secret appears in a key.
    return {
      status: value.ok ? "succeeded" : "failed",
      result: {
        ...(outputRedactor.value(value) as Result),
        ok: value.ok,
        summary: outputRedactor.text(value.summary),
      },
    };
  } catch {
    return deadline.aborted
      ? finish("timeout", "timed_out")
      : finish("execution_failed");
  }
}
