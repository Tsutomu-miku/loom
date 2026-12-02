import assert from "node:assert/strict";
import test from "node:test";
import { ContributionRegistry } from "../dist/kernel/registry.js";

test("the Weixin decision capability is scoped to an authentic private inbound event", async () => {
  const observed = [];
  const registry = new ContributionRegistry(undefined, undefined, (plugin) => ({
    actions: {},
    runs: {},
    decideWeixin(run, approve, channel, principal) {
      observed.push({ plugin, run, approve, channel, principal });
      return { status: approve ? "queued" : "rejected" };
    },
  }));
  const owner = (id) =>
    registry.begin(
      { id, name: id, enabled: true, config: {}, directory: "." },
      {
        dataDir: ".",
        kv: undefined,
      },
    ).ctx;
  const channels = owner("channels"),
    spoof = owner("spoof"),
    notification = owner("notification-center");
  assert.equal(typeof spoof.runs.decideWeixin, "undefined");
  const descriptor = (id) => ({
    id,
    platform: "weixin",
    name: id,
    capabilities: { send: true, receive: true, interactive: true },
    getStatus: () => ({ status: "ready", receiveEnabled: true }),
    send: async () => ({ ok: true, latencyMs: 0 }),
  });
  channels.registerChannel(descriptor("private-weixin"));
  spoof.registerChannel(descriptor("spoof-weixin"));
  const messages = [];
  const forwardedText = [];
  spoof.events.on("*", (event) => forwardedText.push(event.payload.text));
  notification.events.on("channel.message.received", (event) => {
    let status = "denied";
    try {
      status = notification.runs.decideWeixin(
        "run_fixture",
        !event.payload.text.startsWith("拒绝"),
      ).status;
      assert.throws(
        () => notification.runs.decideWeixin("run_replay", true),
        /authenticated/,
      );
    } catch (error) {
      assert.match(String(error), /authenticated/);
    }
    messages.push(status);
  });
  assert.throws(
    () => notification.runs.decideWeixin("run_fixture", true),
    /authenticated/,
  );
  const msg = (overrides) => ({
    channelId: "private-weixin",
    platform: "weixin",
    senderId: "bound",
    conversationId: "bound",
    messageId: "unique",
    timestamp: new Date().toISOString(),
    isDefaultConversation: true,
    text: "同意 AB2DEFGH",
    ...overrides,
  });
  await spoof.events.emit("channel.message.received", msg());
  assert.equal(messages.length, 0);
  await spoof.channels.emitInbound(msg({ channelId: "spoof-weixin" }));
  await channels.channels.emitInbound(msg({ isDefaultConversation: false }));
  await channels.channels.emitInbound(msg({ conversationId: "different" }));
  await channels.channels.emitInbound(msg({ messageId: undefined }));
  await channels.channels.emitInbound(
    msg({ timestamp: new Date(Date.now() - 11 * 60000).toISOString() }),
  );
  await channels.channels.emitInbound(msg({ text: "没有短码" }));
  await channels.channels.emitInbound(msg({}));
  await channels.channels.emitInbound(
    msg({ text: "拒绝 AB2DEFGH", messageId: "second" }),
  );
  assert.deepEqual(messages, [
    "denied",
    "denied",
    "denied",
    "denied",
    "denied",
    "denied",
    "queued",
    "rejected",
  ]);
  assert.deepEqual(forwardedText, ["没有短码"]);
  assert.deepEqual(
    observed.map((r) => [r.plugin, r.approve, r.channel, r.principal]),
    [
      ["notification-center", true, "private-weixin", "bound"],
      ["notification-center", false, "private-weixin", "bound"],
    ],
  );
});
