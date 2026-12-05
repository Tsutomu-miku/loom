#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { parseArgs } from "node:util";
import { Client, errorBody } from "./client.js";
import { isObject } from "./contracts.js";
import { invokeAndWait, serveMcp } from "./mcp.js";
import { tools } from "./protocol.js";
import type { ToolName } from "./protocol.js";

const help = `loom catalog [--compact] [--tag <tag>] [--kind <kind>] [--query <keyword>] [--enabled true|false] [--node-id <id>]
loom describe <fqn> [fqn ...] [--node-id <id>]
loom run <fqn> [--input <json> | --input-file <path> | --input-stdin | key=value ...]
    [--wait [ms] | --no-wait] [--dry-run] [--yes] [--reason <text>] [--node-id <id>]
loom batch [--input <json> | --input-file <path> | --input-stdin] [--wait <ms>]
loom runs get <run_id> [--logs] [--log-offset <n>] [--log-limit <n>]
loom runs list [--tool <id>] [--action <fqn>] [--status <status>] [--limit <n>] [--offset <n>]
loom validate <manifest.yaml>
loom approve <run_id> | reject <run_id> | reload
loom mcp
loom node --hub <https://hub> --token-file <file> [--data-dir <dir>] [--profile <file>]

Set LOOM_TOKEN and optionally LOOM_API_URL. Use --json for machine-readable output.
Runs wait up to 30000 ms by default. nas-hub and NASHUB_* remain supported.`;

const defaultWait = 30000;
const argv = process.argv.slice(2);
function parseWait(args: string[]) {
  const end = args.indexOf("--");
  return args.map((arg, index) =>
    arg === "--wait" &&
    (end < 0 || index < end) &&
    (args[index + 1] === undefined ||
      args[index + 1]?.startsWith("--") ||
      args[index + 1]?.includes("="))
      ? "--wait=" + defaultWait
      : arg,
  );
}

const number = (value?: string) =>
  value === undefined ? undefined : /^\d+$/.test(value) ? Number(value) : NaN;

async function readJson(stream: AsyncIterable<Buffer>) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of stream) {
    size += part.length;
    if (size > 512 * 1024) throw new Error("JSON input exceeds 512 KiB");
    chunks.push(part);
  }
  return parseJson(Buffer.concat(chunks).toString("utf8"));
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error("Input must be valid JSON");
  }
}

async function actionInput(
  values: { input?: string; "input-file"?: string; "input-stdin"?: boolean },
  positions: string[],
): Promise<unknown> {
  const file = values["input-file"],
    stdin = values["input-stdin"],
    inline = values.input;
  if (
    [
      inline !== undefined,
      file !== undefined,
      stdin,
      positions.length > 0,
    ].filter(Boolean).length > 1
  )
    throw new Error(
      "Choose one input format: --input, --input-file, --input-stdin, or key=value",
    );
  if (inline !== undefined) return parseJson(inline);
  if (file !== undefined) return readJson(createReadStream(file));
  if (stdin) return readJson(process.stdin);
  const valuesByKey = new Map<string, unknown>();
  for (const pair of positions) {
    const separator = pair.indexOf("=");
    const key = pair.slice(0, separator);
    if (
      separator <= 0 ||
      !/^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(key) ||
      valuesByKey.has(key)
    )
      throw new Error("Expected unique key=value arguments");
    const text = pair.slice(separator + 1);
    let value: unknown = text;
    try {
      value = JSON.parse(text);
    } catch {
      /* Unquoted paths and other plain values are strings. */
    }
    valuesByKey.set(key, value);
  }
  return Object.fromEntries(valuesByKey);
}

function catalogText(output: unknown, compact: boolean) {
  if (!Array.isArray(output)) return JSON.stringify(output, null, 2);
  if (!output.length) return "No matching actions";
  if (!compact)
    return output
      .map((tool) =>
        [
          String(tool.name ?? tool.id) +
            " (" +
            tool.id +
            ") [" +
            tool.status +
            "]",
          ...tool.actions.map(
            (action: { fqn: string; risk: string }) =>
              "  " + action.fqn + " [" + action.risk + "]",
          ),
        ].join("\n"),
      )
      .join("\n");
  return output
    .map(
      (row) =>
        row.fqn +
        " [" +
        row.risk +
        "] (" +
        row.required.join(",") +
        ")" +
        (row.node_id && row.node_id !== "local" ? " @" + row.node_id : "") +
        " — " +
        row.description +
        (row.complex ? " (see describe)" : ""),
    )
    .join("\n");
}

try {
  const { positionals, values } = parseArgs({
    args: parseWait(argv),
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      tag: { type: "string" },
      kind: { type: "string" },
      query: { type: "string" },
      enabled: { type: "string" },
      input: { type: "string" },
      "input-file": { type: "string" },
      "input-stdin": { type: "boolean" },
      compact: { type: "boolean" },
      wait: { type: "string" },
      "no-wait": { type: "boolean" },
      "dry-run": { type: "boolean" },
      yes: { type: "boolean" },
      reason: { type: "string" },
      logs: { type: "boolean" },
      "log-offset": { type: "string" },
      "log-limit": { type: "string" },
      tool: { type: "string" },
      action: { type: "string" },
      status: { type: "string" },
      limit: { type: "string" },
      offset: { type: "string" },
      "node-id": { type: "string" },
      hub: { type: "string" },
      token: { type: "string" },
      "token-file": { type: "string" },
      "data-dir": { type: "string" },
      profile: { type: "string" },
      "tools-dir": { type: "string" },
    },
  });
  if (values.help || !positionals.length) {
    if (values.json) console.log(JSON.stringify({ usage: help }));
    else console.log(help);
  } else if (positionals[0] === "node") {
    const { runNode } = await import("./nodes/agent.js");
    await runNode({
      hub: values.hub,
      token: values.token,
      tokenFile: values["token-file"],
      data: values["data-dir"],
      profile: values.profile,
      tools: values["tools-dir"],
    });
  } else {
    const client = new Client();
    const [command, arg, runId] = positionals;
    const call = (name: ToolName, input: unknown) =>
      client.call(name, tools[name].schema.parse(input));
    if (values.wait !== undefined && values["no-wait"])
      throw new Error("Choose --wait or --no-wait");
    const wait = values["no-wait"] ? 0 : (number(values.wait) ?? defaultWait);
    let output: unknown;
    switch (command) {
      case "catalog":
        output = await call("catalog_list", {
          tag: values.tag,
          compact: values.compact,
          node_id: values["node-id"],
          kind: values.kind,
          keyword: values.query,
          enabled:
            values.enabled === undefined
              ? undefined
              : values.enabled === "true"
                ? true
                : values.enabled === "false"
                  ? false
                  : values.enabled,
        });
        break;
      case "describe":
        output =
          positionals.length > 2
            ? await call("describe_actions", {
                fqns: positionals.slice(1),
                node_id: values["node-id"],
              })
            : await call("describe_action", {
                fqn: arg,
                node_id: values["node-id"],
              });
        break;
      case "run": {
        const input = await actionInput(values, positionals.slice(2));
        output = await invokeAndWait(
          client,
          tools.invoke_action.schema.parse({
            fqn: arg,
            node_id: values["node-id"],
            input,
            dry_run: values["dry-run"],
            confirmed: values.yes,
            reason: values.reason,
            wait_ms: wait,
          }),
          defaultWait,
        );
        break;
      }
      case "batch": {
        if (positionals.length !== 1)
          throw new Error("Provide the batch using JSON input");
        const input = await actionInput(values, []);
        output = await call(
          "batch_invoke",
          Array.isArray(input)
            ? { calls: input, wait_ms: wait }
            : {
                ...(isObject(input) ? input : {}),
                wait_ms:
                  values.wait !== undefined || values["no-wait"]
                    ? wait
                    : isObject(input)
                      ? (input.wait_ms ?? wait)
                      : wait,
              },
        );
        break;
      }
      case "runs":
        if (arg === "get")
          output = await call("get_run", {
            run_id: runId,
            logs: values.logs,
            log_offset: number(values["log-offset"]),
            log_limit: number(values["log-limit"]),
          });
        else if (arg === "list")
          output = await call("list_runs", {
            tool: values.tool,
            action: values.action,
            status: values.status,
            offset: number(values.offset),
            node_id: values["node-id"],
            limit: number(values.limit),
          });
        else throw new Error("Use runs get or runs list");
        break;
      case "validate":
        if (!arg) throw new Error("Specify the path to a manifest YAML file");
        output = await call("validate_draft", {
          manifest: await readFile(arg, "utf8"),
        });
        if (isObject(output) && output.valid === false) process.exitCode = 1;
        break;
      case "approve":
      case "reject":
        if (!arg) throw new Error("Specify a run ID");
        output = await client.request(
          `/approvals/${encodeURIComponent(arg)}/${command}`,
          {},
        );
        break;
      case "reload":
        output = await client.request("/catalog/reload", {});
        break;
      case "mcp":
        await serveMcp(client);
        break;
      default:
        throw new Error(
          "Unknown command. Use --help to show available commands",
        );
    }
    if (output !== undefined) {
      if (!values.json && command === "catalog")
        console.log(catalogText(output, values.compact === true));
      else if (
        !values.json &&
        command === "run" &&
        isObject(output) &&
        output.status === "pending_approval"
      )
        console.log(
          "Pending approval · " +
            output.run_id +
            "\nReview in Loom or use loom approve " +
            output.run_id,
        );
      else
        console.log(JSON.stringify(output, null, values.json ? undefined : 2));
    }
  }
} catch (error) {
  const body = errorBody(error);
  if (argv.includes("--json")) console.log(JSON.stringify(body));
  else console.error(body.error);
  process.exitCode = 1;
}
