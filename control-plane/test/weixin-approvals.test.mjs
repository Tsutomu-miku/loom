import assert from "node:assert/strict";
import test from "node:test";
import { ContributionRegistry } from "../dist/kernel/registry.js";

test("Weixin slash commands scope each proof to a single authenticated queue read or batch decision", async () => {
  const decided = [],
    reads = [];
  const queued = [
    {
      run_id: "run_64aa234b-f9b1-4e1d-a0a0-000000000001",
      action: "ops.fixture",
      created_at: "2026-01-01T00:00:00Z",
    },
  ];
  const registry = new ContributionRegistry(undefined, undefined, (plugin) => ({
    actions: {},
    runs: {},
    listPendingWeixin() {
      reads.push(plugin);
      return queued;
    },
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
  const channel = (id) => ({
    id,
    platform: "weixin",
    name: id,
    capabilities: { send: true, receive: true, interactive: true },
    getStatus: () => ({ status: "ready", receiveEnabled: true }),
    getDefaultPrivateRecipient: () => "bound",
    send: async () => ({ ok: true, latencyMs: 0 }),
  });
  channels.registerChannel(channel("fixture"));
  unrelated.registerChannel(channel("untrusted"));
  let enabled = false;
  notification.provideService("weixin-approvals", {
    canAuthorize: () => enabled,
  });
  const ids = [queued[0].run_id, "run_64aa234b-f9b1-4e1d-a0a0-000000000002"];
  const forwarded = [],
    results = [];
  unrelated.events.on("*", (event) => forwarded.push(event.payload.text));
  assert.equal(unrelated.runs.listPending, undefined);
  assert.equal(unrelated.runs.decideWeixinBatch, undefined);
  assert.equal(unrelated.channels.defaultWeixinRecipient, undefined);
  assert.equal(
    notification.channels.defaultWeixinRecipient("untrusted"),
    undefined,
  );
  assert.throws(() => notification.runs.listPending(), /authenticated/);
  assert.throws(
    () => notification.runs.decideWeixinBatch(ids, true),
    /authenticated/,
  );
  notification.events.on("channel.message.received", ({ payload }) => {
    if (payload.messageId === "valid-list") {
      assert.throws(
        () => notification.runs.decideWeixinBatch(ids, false),
        /authenticated/,
      );
      results.push(notification.runs.listPending());
      assert.throws(() => notification.runs.listPending(), /authenticated/);
    } else if (payload.messageId === "valid-decision") {
      assert.throws(() => notification.runs.listPending(), /authenticated/);
      assert.throws(
        () => notification.runs.decideWeixinBatch(ids, false),
        /authenticated/,
      );
      assert.throws(
        () => notification.runs.decideWeixinBatch([ids[0], ids[0]], true),
        /Invalid/,
      );
      results.push(notification.runs.decideWeixinBatch(ids, true));
      assert.throws(
        () => notification.runs.decideWeixinBatch(ids, true),
        /authenticated/,
      );
    } else {
      assert.throws(() => notification.runs.listPending(), /authenticated/);
      assert.throws(
        () => notification.runs.decideWeixinBatch(ids, true),
        /authenticated/,
      );
    }
  });
  const event = {
    channelId: "fixture",
    platform: "weixin",
    senderId: "bound",
    conversationId: "bound",
    isDefaultConversation: true,
    text: "/approve 4821 1 2",
    timestamp: new Date().toISOString(),
    messageId: "test",
  };
  await channels.channels.emitInbound(event);
  enabled = true;
  await unrelated.channels.emitInbound({ ...event, channelId: "untrusted" });
  await channels.channels.emitInbound({
    ...event,
    senderId: "other",
    conversationId: "other",
  });
  await channels.channels.emitInbound({
    ...event,
    isDefaultConversation: false,
  });
  await channels.channels.emitInbound({ ...event, messageId: undefined });
  await channels.channels.emitInbound({
    ...event,
    timestamp: new Date(Date.now() - 11 * 60_000).toISOString(),
  });
  for (const text of ["同意", "审批通过", "approve ABCDEFGH"])
    await channels.channels.emitInbound({ ...event, text });
  await channels.channels.emitInbound({
    ...event,
    text: "/approvals",
    messageId: "valid-list",
  });
  await channels.channels.emitInbound({
    ...event,
    messageId: "valid-decision",
  });
  assert.deepEqual(forwarded, ["同意", "审批通过", "approve ABCDEFGH"]);
  assert.deepEqual(reads, ["notification-center"]);
  assert.deepEqual(results, [
    queued,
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
