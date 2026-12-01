import assert from "node:assert/strict";
import test from "node:test";
import { ContributionRegistry } from "../dist/kernel/registry.js";

const begin = (graph, id) => graph.begin({ id, config: {} }, {});
const channel = (id, options = {}) => ({
  id,
  name: id,
  platform: "weixin",
  capabilities: { send: true, receive: true },
  getStatus: () => ({ status: "ready" }),
  send: async () => ({ ok: true, messageId: "message-1", latencyMs: -1000 }),
  ...options,
});

test("typing is optional, validated and scoped to live channel registrations", async () => {
  const graph = new ContributionRegistry();
  const origin = begin(graph, "channel-weixin");
  const consumer = begin(graph, "consumer");
  const updates = [];
  origin.ctx.registerChannel(
    channel("weixin:main", {
      capabilities: { send: true, receive: true, typing: true },
      setTyping: async (update) => updates.push(update),
    }),
  );
  origin.ctx.registerChannel(channel("weixin:legacy"));
  const typing = {
    conversationId: "peer",
    contextToken: "opaque",
    active: true,
  };
  assert.equal(
    await consumer.ctx.channels.setTyping("weixin:legacy", typing),
    false,
  );
  assert.equal(
    await consumer.ctx.channels.setTyping("weixin:main", {
      ...typing,
      conversationId: "",
    }),
    false,
  );
  assert.equal(
    await consumer.ctx.channels.setTyping("weixin:main", typing),
    true,
  );
  assert.deepEqual(updates, [typing]);
  await graph.dispose("channel-weixin");
  assert.equal(
    await consumer.ctx.channels.setTyping("weixin:main", typing),
    false,
  );
  await graph.close();
});

test("channels register dynamically with scoped lifetimes, timing and ownership", async () => {
  const graph = new ContributionRegistry();
  const first = begin(graph, "channel-weixin");
  const second = begin(graph, "channel-qq");
  second.ctx.registerSecret("provider-credential");
  second.ctx.registerChannel(
    channel("qq:one", {
      platform: "qq",
      getStatus: () => ({
        status: "error",
        statusDetail: "failed using provider-credential",
      }),
      send: async () => {
        throw new Error("upstream provider-credential");
      },
    }),
  );
  first.seal();
  second.seal();
  const cleanup = first.ctx.registerChannel(channel("weixin:main"));
  assert.throws(
    () => second.ctx.registerChannel(channel("weixin:main")),
    /already registered/,
  );
  assert.throws(
    () => first.ctx.registerChannel(channel("not allowed")),
    /Invalid/,
  );
  assert.deepEqual(
    second.ctx.channels.list().map((item) => item.pluginId),
    ["channel-qq", "channel-weixin"],
  );
  assert.match(first.ctx.channels.get("qq:one").statusDetail, /\[REDACTED\]/);
  const result = await first.ctx.channels.send("qq:one", { text: "hi" });
  assert.equal(result.error, "upstream [REDACTED]");
  assert.ok(result.latencyMs >= 0);
  const sent = await second.ctx.channels.send("weixin:main", { text: "hi" });
  assert.ok(sent.ok && sent.latencyMs >= 0);
  cleanup();
  first.ctx.registerChannel(channel("weixin:main"));
  cleanup();
  assert.ok(first.ctx.channels.get("weixin:main"));
  await graph.dispose("channel-weixin");
  assert.deepEqual(first.ctx.channels.list(), []);
  assert.equal(second.ctx.channels.get("weixin:main"), undefined);
  assert.throws(
    () => first.ctx.registerChannel(channel("weixin:late")),
    /inactive/,
  );
  await graph.close();
});

test("only the receiving channel owner can emit normalized inbound events", async () => {
  const graph = new ContributionRegistry();
  const first = begin(graph, "channel-weixin");
  const second = begin(graph, "consumer");
  const events = [];
  second.ctx.events.on("channel.message.received", (event) =>
    events.push(event),
  );
  const received = {
    channelId: "weixin:one",
    platform: "weixin",
    senderId: "user",
    conversationId: "user",
    text: "hi",
    contextToken: "provider-context",
    timestamp: "2025-01-02T03:00:00Z",
  };
  first.ctx.registerChannel(channel(received.channelId));
  await assert.rejects(
    second.ctx.channels.emitInbound(received),
    /does not belong/,
  );
  await assert.rejects(
    first.ctx.channels.emitInbound({ ...received, platform: "qq" }),
    /does not belong/,
  );
  await second.ctx.events.emit("channel.message.received", received);
  assert.equal(events.length, 0);
  await first.ctx.channels.emitInbound(received);
  assert.deepEqual(events, [
    {
      source: "channel-weixin",
      type: "channel.message.received",
      payload: received,
    },
  ]);
  await graph.close();
});
