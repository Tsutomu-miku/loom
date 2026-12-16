import test from "node:test";
import assert from "node:assert/strict";
import { ContributionRegistry } from "../dist/kernel/registry.js";

test("engines are unique, owner-scoped and redact both discovery and execution", async () => {
  const graph = new ContributionRegistry();
  const owner = graph.begin({ id: "provider", config: {} }, {});
  const caller = graph.begin({ id: "consumer", config: {} }, {});
  const secret = "provider-secret-fixture";
  owner.ctx.registerSecret(secret);
  const runtime = {
    id: "local",
    name: "Local",
    getStatus: () => ({ status: "ready", statusDetail: secret }),
    listModels: async () => [
      { id: "alpha", name: secret, efforts: [{ id: "low", name: "Low" }] },
    ],
    run: async (request) => ({
      ok: true,
      text: secret + " " + request.mcpBridge.env.LOOM_TOKEN,
    }),
  };
  assert.throws(
    () => owner.ctx.registerEngine({ ...runtime, id: "../invalid" }),
    /Invalid/,
  );
  owner.ctx.registerEngine(runtime);
  assert.throws(() => caller.ctx.registerEngine(runtime), /already registered/);
  assert.equal(caller.ctx.engines.get("local").statusDetail, "[REDACTED]");
  assert.equal(
    (await caller.ctx.engines.listModels("local"))[0].name,
    "[REDACTED]",
  );
  const result = await caller.ctx.engines.run("local", {
    prompt: "fixture",
    workdir: "/tmp",
    signal: new AbortController().signal,
    mcpBridge: { env: { LOOM_TOKEN: "ephemeral-value" } },
  });
  assert.equal(result.text, "[REDACTED] [REDACTED]");
  await graph.dispose("provider");
  assert.deepEqual(caller.ctx.engines.list(), []);
  assert.equal(
    (await caller.ctx.engines.run("local", {})).errorCode,
    "engine_unavailable",
  );
});

test("channel status and default conversation are typed and preserved", async () => {
  const graph = new ContributionRegistry();
  const { ctx } = graph.begin({ id: "provider", config: {} }, {});
  const seen = [];
  ctx.events.on("channel.message.received", ({ payload }) =>
    seen.push(payload),
  );
  ctx.registerChannel({
    id: "custom:one",
    name: "One",
    platform: "custom",
    capabilities: { send: true, receive: true },
    getStatus: () => ({ status: "ready", receiveEnabled: false }),
    send: async () => ({ ok: true }),
  });
  assert.equal(ctx.channels.get("custom:one").receiveEnabled, false);
  const message = {
    channelId: "custom:one",
    platform: "custom",
    senderId: "a",
    conversationId: "a",
    text: "ping",
    timestamp: "2026-10-11T01:00:00Z",
  };
  await assert.rejects(
    ctx.channels.emitInbound({ ...message, isDefaultConversation: "yes" }),
    /Invalid inbound/,
  );
  await ctx.channels.emitInbound({ ...message, isDefaultConversation: true });
  assert.equal(seen[0].isDefaultConversation, true);
  await graph.close();
});

test("workspace engine features are explicit and streamed output has the same redaction as the result", async () => {
  const graph = new ContributionRegistry();
  const { ctx } = graph.begin({ id: "provider", config: {} }, {});
  const access = "private-run-access-value";
  const request = {
    prompt: "fixture",
    workdir: "/fixture",
    sandbox: "danger-full-access",
    attachments: [{ path: "/fixture/plot.png", inline: true }],
    mcpServers: {
      board: {
        command: "node",
        args: [],
        env: { BOARD_RUN_ACCESS: access },
        required: true,
      },
    },
    signal: new AbortController().signal,
  };
  const run = async (req) => {
    assert.equal(req.sandbox, request.sandbox);
    assert.deepEqual(req.attachments, request.attachments);
    assert.deepEqual(req.mcpServers, request.mcpServers);
    req.onSession?.("session-test");
    req.onPreview?.(access);
    req.onEvent?.("status", { detail: access });
    req.onUsage?.(25, "run");
    req.onUsage?.(-1, "run");
    req.onProgress?.({ note: access });
    return { ok: true, text: access };
  };
  const registration = {
    name: "Engine",
    getStatus: () => ({ status: "ready" }),
    listModels: async () => [],
    run,
  };
  ctx.registerEngine({ ...registration, id: "legacy" });
  ctx.registerEngine({
    ...registration,
    id: "writer",
    capabilities: {
      workspaceWrite: true,
      fullAccess: true,
      customMcp: true,
      images: true,
      streaming: true,
    },
  });
  assert.equal(
    (await ctx.engines.run("legacy", request)).errorCode,
    "engine_capability_unavailable",
  );
  assert.equal(ctx.engines.get("writer").capabilities.fullAccess, true);
  const emitted = [];
  const result = await ctx.engines.run("writer", {
    ...request,
    onSession: (id) => emitted.push(id),
    onPreview: (text) => emitted.push(text),
    onEvent: (kind, detail) => emitted.push([kind, detail]),
    onUsage: (tokens, scope) => emitted.push([tokens, scope]),
    onProgress: (event) => emitted.push(event),
  });
  assert.deepEqual(emitted, [
    "session-test",
    "[REDACTED]",
    ["status", { detail: "[REDACTED]" }],
    [25, "run"],
    { note: "[REDACTED]" },
  ]);
  assert.equal(result.text, "[REDACTED]");
  await graph.close();
});

test("local command reviews require exact previews and expire with the engine turn", async () => {
  const graph = new ContributionRegistry();
  const { ctx } = graph.begin({ id: "fixture", config: {} }, {});
  const secret = "fixture-private-engine-key";
  const seen = [],
    answers = [];
  const active = new AbortController().signal;
  let ask;
  ctx.registerEngine({
    id: "review",
    name: "Review",
    secrets: [secret],
    getStatus: () => ({ status: "ready" }),
    listModels: async () => [],
    async run(req) {
      ask = (command) =>
        req.onCommandApproval({ command, cwd: "/work" }, active);
      for (const command of ["first", secret, "error", "deny"])
        answers.push(await ask(command));
      return { ok: true, text: "ok" };
    },
  });
  const result = await ctx.engines.run("review", {
    prompt: "fixture",
    workdir: "/work",
    sandbox: "read-only",
    signal: active,
    onCommandApproval({ command }) {
      seen.push(command);
      if (command === "error") throw Error("unavailable");
      return command !== "deny";
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(answers, [true, false, false, false]);
  assert.equal(await ask("late"), false);
  assert.deepEqual(seen, ["first", "error", "deny"]);
});
