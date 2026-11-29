import { spawn } from "node:child_process";
import { lstat, mkdir, open, rm } from "node:fs/promises";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { isObject, validateResult, validateValue } from "./contracts.js";
import type { Action, Invocation, JsonObject, Result } from "./contracts.js";
import { Redactor, secretValues } from "./secrets.js";

const maxLogBytes = 1024 * 1024;
const maxLineBytes = 64 * 1024;
const maxResultBytes = 256 * 1024;

interface Log {
  ts: string;
  stream: "stdout" | "stderr";
  message: string;
}
export type LogSink = (stream: Log["stream"], message: string) => void;

export function logs(data: string, runId: string): Log[] {
  let content: string;
  try {
    content = readFileSync(join(data, "logs", `${runId}.ndjson`), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  // A reader can overlap the last append. Only consume complete records.
  return content
    .split("\n")
    .slice(0, -1)
    .map((line) => JSON.parse(line) as Log);
}

function keepWithin(root: string, path: string): string {
  const absolute = resolve(root, path);
  const local = relative(root, absolute);
  if (local === ".." || local.startsWith("../") || isAbsolute(local))
    throw new Error("Path outside tool package");
  return absolute;
}

function endGroup(pid: number | undefined, signal: NodeJS.Signals) {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

async function resultFile(path: string): Promise<string | undefined> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > maxResultBytes)
      throw new Error("invalid_result_file");
    const file = await open(path, "r");
    try {
      const buffer = Buffer.alloc(maxResultBytes + 1);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead > maxResultBytes) throw new Error("invalid_result_file");
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function runCommand(options: {
  data: string;
  directory: string;
  action: Action;
  invocation: Invocation;
  config: JsonObject;
  secrets: string[];
  mock: boolean;
  shutdown: AbortSignal;
  onLog?: LogSink;
}): Promise<{ status: "succeeded" | "failed" | "timed_out"; result: Result }> {
  const {
    data,
    directory,
    action,
    invocation,
    config,
    secrets,
    mock,
    shutdown,
  } = options;
  const redact = new Redactor(secrets);
  const failed = (summary: string) => ({
    status: "failed" as const,
    result: { ok: false, summary },
  });
  if (shutdown.aborted) return failed("control_plane_shutdown");
  const toolState = join(data, "tools-state", invocation.tool_id);
  const scratch = join(data, "runs", invocation.run_id);
  await mkdir(toolState, { recursive: true, mode: 0o700 });
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  const path = join(scratch, "result.json");
  try {
    mkdirSync(join(data, "logs"), { recursive: true, mode: 0o700 });
    const file = join(data, "logs", `${invocation.run_id}.ndjson`);
    let logged = 0;
    let truncated = false;
    const writeLog = (stream: Log["stream"], message: string) => {
      const row = (message: string) =>
        JSON.stringify({ ts: new Date().toISOString(), stream, message }) +
        "\n";
      const line = row(message);
      const bytes = Buffer.byteLength(line);
      if (logged + bytes <= maxLogBytes - 256 && !truncated) {
        appendFileSync(file, line, { mode: 0o600 });
        options.onLog?.(stream, message);
        logged += bytes;
      } else if (!truncated) {
        appendFileSync(file, row("[log output limit reached]"), {
          mode: 0o600,
        });
        truncated = true;
      }
    };

    const [command, ...args] = action.execution.command ?? [];
    if (!command) return failed("missing_command");
    const cwd = keepWithin(directory, action.execution.workdir ?? ".");
    const executable = command.includes("/")
      ? keepWithin(directory, resolve(cwd, command))
      : command;
    if (shutdown.aborted) return failed("control_plane_shutdown");
    const child = spawn(executable, args, {
      cwd,
      detached: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        LANG: "C.UTF-8",
        NASHUB_RUN_ID: invocation.run_id,
        NASHUB_TOOL_ID: invocation.tool_id,
        NASHUB_ACTION_ID: invocation.action_id,
        NASHUB_DRY_RUN: String(invocation.dry_run),
        NASHUB_DATA_DIR: toolState,
        NASHUB_RESULT_FILE: path,
        NASHUB_MOCK: mock ? "1" : "0",
        ...Object.fromEntries(
          Object.entries(config).map(([key, value]) => [
            `NASHUB_CFG_${key.toUpperCase()}`,
            typeof value === "string" ? value : JSON.stringify(value),
          ]),
        ),
      },
    });

    let stdout = "";
    let timedOut = false;
    let stopping = false;
    let launchError = false;
    let logError = false;
    let force: NodeJS.Timeout | undefined;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      endGroup(child.pid, "SIGTERM");
      force = setTimeout(() => endGroup(child.pid, "SIGKILL"), 5000);
    };
    const capture = (
      stream: Log["stream"],
      line: string,
      oversized: boolean,
    ) => {
      try {
        if (stream === "stdout" && (oversized || line.trim()))
          stdout = oversized ? "" : line;
        if (oversized) return writeLog(stream, "[oversized log line omitted]");
        let output = line;
        if (stream === "stdout" && line.trimStart().startsWith("{")) {
          try {
            const value = JSON.parse(line);
            const outputSecrets = secretValues(
              action.output_schema,
              value?.data,
            );
            output = JSON.stringify(
              new Redactor([...secrets, ...outputSecrets]).value(value),
            );
          } catch {
            // Ordinary stdout is allowed to look like partial JSON.
          }
        }
        writeLog(stream, redact.text(output));
      } catch {
        logError = true;
        stop();
      }
    };
    collectLines(child.stdout, (line, oversized) =>
      capture("stdout", line, oversized),
    );
    collectLines(child.stderr, (line, oversized) =>
      capture("stderr", line, oversized),
    );
    const exit = new Promise<number | null>((resolve) => {
      child.once("error", () => {
        launchError = true;
      });
      child.once("close", resolve);
    });
    // A script may exit before reading stdin, which can cause an ordinary EPIPE.
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(invocation) + "\n");
    shutdown.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(
      () => {
        timedOut = true;
        stop();
      },
      (action.timeout_seconds ?? 300) * 1000,
    );
    const code = await exit;
    clearTimeout(timer);
    clearTimeout(force);
    shutdown.removeEventListener("abort", stop);
    endGroup(child.pid, "SIGKILL");
    if (timedOut)
      return { status: "timed_out", result: { ok: false, summary: "timeout" } };
    if (shutdown.aborted) return failed("control_plane_shutdown");
    if (launchError || logError)
      return failed(launchError ? "command_start_failed" : "log_write_failed");

    let result: unknown;
    try {
      const source = await resultFile(path);
      if (source !== undefined) result = JSON.parse(source);
      else if (stdout.trimStart().startsWith("{")) {
        try {
          result = JSON.parse(stdout);
        } catch {
          /* Plain stdout is valid. */
        }
      }
    } catch {
      return failed(
        code === 0 ? "invalid_result" : `command_exit_${code ?? "signal"}`,
      );
    }
    if (
      result !== undefined &&
      (!validateResult(result) ||
        (result.ok &&
          validateValue(action.output_schema, result.data, false).length > 0))
    )
      return failed("invalid_result");
    if (result === undefined) {
      if (code !== 0) return failed(`command_exit_${code ?? "signal"}`);
      if (action.output_schema) return failed("missing_result");
      return {
        status: "succeeded",
        result: { ok: true, summary: "command_completed" },
      };
    }
    const outputSecrets = secretValues(action.output_schema, result.data);
    const safe = new Redactor([...secrets, ...outputSecrets]).value(result);
    if (!isObject(safe) || typeof safe.summary !== "string")
      return failed("invalid_result");
    const ok = code === 0 && result.ok;
    return {
      status: ok ? "succeeded" : "failed",
      result: { ...safe, ok, summary: safe.summary },
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function collectLines(
  stream: NodeJS.ReadableStream,
  capture: (line: string, oversized: boolean) => void,
) {
  let text = "";
  let oversized = false;
  // Split chunks without allowing readline to buffer an unlimited unterminated line.
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    const parts = chunk.split("\n");
    for (const [index, part] of parts.entries()) {
      if (!oversized && text.length + part.length <= maxLineBytes) text += part;
      else {
        oversized = true;
        text = "";
      }
      if (index < parts.length - 1) {
        capture(text.replace(/\r$/, ""), oversized);
        text = "";
        oversized = false;
      }
    }
  });
  stream.on("end", () => {
    if (text || oversized) capture(text.replace(/\r$/, ""), oversized);
  });
}
