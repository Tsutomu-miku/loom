#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { Client, errorBody } from "./client.js";
import { isObject } from "./contracts.js";
import { serveMcp } from "./mcp.js";
import { tools } from "./protocol.js";
import type { ToolName } from "./protocol.js";

const help = `nas-hub catalog [--tag <tag>] [--kind <kind>] [--query <keyword>] [--enabled true|false]
nas-hub describe <tool.action>
nas-hub run <tool.action> [--input <json>] [--dry-run] [--yes] [--reason <text>]
nas-hub runs get <run_id> [--logs] [--log-offset <n>] [--log-limit <n>]
nas-hub runs list [--tool <tool_id>] [--action <tool.action>] [--status <status>] [--limit <n>] [--offset <n>]
nas-hub validate <manifest.yaml>
nas-hub approve <run_id> | reject <run_id> | reload
nas-hub mcp
nas-hub node --hub <https://hub> --token-file <file> [--data-dir <dir>] [--profile <file>]

Set NASHUB_TOKEN and optionally NASHUB_API_URL. Add --json for compact JSON output.`;

const argv = process.argv.slice(2);
try {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      tag: { type: "string" },
      kind: { type: "string" },
      query: { type: "string" },
      enabled: { type: "string" },
      input: { type: "string" },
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
    const number = (value?: string) =>
      value === undefined
        ? undefined
        : /^\d+$/.test(value)
          ? Number(value)
          : NaN;
    const call = (name: ToolName, input: unknown) =>
      client.call(name, tools[name].schema.parse(input));
    let output: unknown;
    switch (command) {
      case "catalog":
        output = await call("catalog_list", {
          tag: values.tag,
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
        output = await call("describe_action", {
          fqn: arg,
          node_id: values["node-id"],
        });
        break;
      case "run": {
        let input: unknown;
        try {
          input = JSON.parse(values.input ?? "{}");
        } catch {
          throw new Error("--input must be valid JSON");
        }
        output = await call("invoke_action", {
          fqn: arg,
          node_id: values["node-id"],
          input,
          dry_run: values["dry-run"],
          confirmed: values.yes,
          reason: values.reason,
        });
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
    if (output !== undefined)
      console.log(JSON.stringify(output, null, values.json ? undefined : 2));
  }
} catch (error) {
  const body = errorBody(error);
  if (argv.includes("--json")) console.log(JSON.stringify(body));
  else console.error(body.error);
  process.exitCode = 1;
}
