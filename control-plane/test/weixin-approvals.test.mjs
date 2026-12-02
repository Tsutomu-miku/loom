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

test("batch decisions require the bound Weixin handler and consume the inbound proof once", async () => {
  const decided = [];
  const registry = new ContributionRegistry(undefined, undefined, (plugin) => ({
    actions: {},
    runs: {},
    decideWeixin(id, approve, channel, principal) {
      decided.push({ id, approve, channel, principal, plugin });
      if (id.endsWith("02")) throw Error("Run is not awaiting approval");
      return { status: "queued" };
    },
  }));
  const begin = (id, provides) =>
    registry.begin(
      {
        id,
        directory: ".",
        name: id,
        enabled: true,
        config: {},
        manifest: { provides },
      },
      { dataDir: ".", kv: undefined },
    ).ctx;
  const channels = begin("channels");
  const notification = begin("notification-center", ["weixin-approvals"]);
  const unrelated = begin("unrelated");
  channels.registerChannel({
    id: "fixture",
    platform: "weixin",
    name: "Fixture",
    capabilities: { send: true, receive: true, interactive: true },
    getStatus: () => ({ status: "ready", receiveEnabled: true }),
    send: async () => ({ ok: true, latencyMs: 0 }),
  });
  notification.provideService("weixin-approvals", {
    willHandle: (p) => p.senderId === "bound",
  });
  const ids = [
    "run_64aa234b-f9b1-4e1d-a0a0-000000000001",
    "run_64aa234b-f9b1-4e1d-a0a0-000000000002",
  ];
  const accepted = [];
  assert.equal(unrelated.runs.decideWeixinBatch, undefined);
  assert.throws(
    () => notification.runs.decideWeixinBatch(ids, true),
    /authenticated/,
  );
  notification.events.on("channel.message.received", ({ payload }) => {
    if (payload.messageId !== "valid") {
      assert.throws(
        () => notification.runs.decideWeixinBatch(ids, true),
        /authenticated/,
      );
      accepted.push(false);
      return;
    }
    assert.throws(
      () => notification.runs.decideWeixin(ids[0], true),
      /authenticated/,
    );
    assert.throws(
      () => notification.runs.decideWeixinBatch(ids, false),
      /authenticated/,
    );
    assert.throws(
      () => notification.runs.decideWeixinBatch([ids[0], ids[0]], true),
      /Invalid/,
    );
    const result = notification.runs.decideWeixinBatch(ids, true);
    assert.throws(
      () => notification.runs.decideWeixinBatch(ids, true),
      /authenticated/,
    );
    accepted.push(result);
  });
  const event = {
    channelId: "fixture",
    platform: "weixin",
    senderId: "bound",
    conversationId: "bound",
    isDefaultConversation: true,
    text: "全部同意",
    timestamp: new Date().toISOString(),
    messageId: "valid",
  };
  await channels.channels.emitInbound({
    ...event,
    messageId: "unbound",
    senderId: "other",
    conversationId: "other",
  });
  await channels.channels.emitInbound({
    ...event,
    messageId: "group",
    isDefaultConversation: false,
  });
  await channels.channels.emitInbound({
    ...event,
    messageId: "plain",
    text: "同意这个建议",
  });
  await channels.channels.emitInbound(event);
  assert.deepEqual(accepted, [
    false,
    false,
    false,
    [
      { id: ids[0], status: "queued" },
      { id: ids[1], error: "not_pending" },
    ],
  ]);
  assert.deepEqual(
    decided,
    ids.map((id) => ({
      id,
      approve: true,
      channel: "fixture",
      principal: "bound",
      plugin: "notification-center",
    })),
  );
});
