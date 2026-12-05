# Loom CLI

Set `LOOM_API_URL` to the Loom workbench origin and `LOOM_TOKEN` to a token
with access to your actions. The default origin is `http://127.0.0.1:3080`.
Existing `nas-hub` invocations and `NASHUB_API_URL` / `NASHUB_TOKEN` still work.
After a source build, run `pnpm --silent loom` in place of `loom` if the CLI
isn't installed in your PATH.

```bash
loom catalog --compact --enabled true --query host-ops
loom describe host-ops.list_dir docker-manager.host_diagnostics --json
loom run host-ops.list_dir path=/srv/media limit=20 --json
```

`catalog --compact` lists the FQN, risk, required argument names and a short
description. Actions with conditional inputs show a hint to inspect their
contract. Use `--node-id` to select a device and `--tag` or `--kind` to filter.
`describe` accepts up to 20 fully qualified names. The single-action response
keeps its original shape. Multi-action responses provide one result per name.

## Inputs and waiting

```bash
loom run host-ops.list_dir --input '{"path":"/srv/media","limit":10}'
loom run host-ops.list_dir --input-file ./directory-query.json --no-wait
printf '%s\n' '{"path":"/srv/media","limit":10}' |
  loom run host-ops.list_dir --input-stdin --wait 5000 --json
```

Use one input format per call. With `key=value`, values are parsed as JSON when
possible and otherwise treated as strings. For example, `limit=20` is numeric
and `path=/srv/media` is a string. Use JSON input to express nested objects or
force a string that looks like a number or boolean.

`run` waits up to 30 seconds by default, stops waiting for a pending approval,
and displays the run ID. `--wait <ms>` sets a limit from 0 to 30000.
`--no-wait` returns after submitting. Inspect later with
`loom runs get <run_id> --json`. `--yes` uses the normal human confirmation
policy. An action that always requires approval still goes to the approval queue.

## Batch reads

```bash
cat <<'JSON' | loom batch --input-stdin --wait 10000 --json
[
  {"id":"files","fqn":"host-ops.list_dir","input":{"path":"/srv/media","limit":5}},
  {"id":"diagnostics","fqn":"docker-manager.host_diagnostics"}
]
JSON
```

Submit 1–10 read actions. The service checks risk for the whole batch before it
submits any action. One write or confirm action rejects the batch. Results keep
the order of the request. Each includes its status and run ID when a run was
submitted. A queued or running result can be queried later by run ID. For
structured input the batch accepts the array shown above or an object with
`calls` and optionally `wait_ms`.

Use CLI for terminal scripts and JSON pipelines. Tool-capable models can use the
same operations through the `loom mcp` stdio server. Prefer one
`describe_actions` or `batch_invoke` over several serial discovery/read calls.
