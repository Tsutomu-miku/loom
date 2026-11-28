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
