import assert from "node:assert/strict";
import test from "node:test";
import { ContributionRegistry } from "../dist/kernel/registry.js";

function plugin(registry, id) {
  return registry.begin(
    { id, directory: "/plugin", config: {} },
    { kv: {}, dataDir: "/data" },
  );
}

test("summaries isolate slow and broken contributors and sanitise cards", async () => {
  const registry = new ContributionRegistry();
  const author = plugin(registry, "contributor"),
    dash = plugin(registry, "dashboard");
  author.ctx.registerSecret("known-secret-123");
  let slowSignal;
  const unregister = author.ctx.registerSummary({
    id: "slow",
    collect({ signal }) {
      slowSignal = signal;
      return new Promise(() => {});
    },
  });
  author.ctx.registerSummary({
    id: "broken",
    collect() {
      throw Error("secret text");
    },
  });
  author.ctx.registerSummary({
    id: "friendly",
    order: 1,
    collect({ locale }) {
      assert.equal(locale, "en");
      return {
        title: "OK " + "known-secret-123",
        status: "ok",
        route: "/p/report",
        metrics: Array.from({ length: 8 }, () => ({
          label: "Access",
          value: "Bearer example-carrier",
        })),
        items: [
          "//external.test",
          "/%2fexternal.test",
          "/\\evil.test",
          "/../safe",
          "/p/report",
        ].map((route) => ({ label: "Item", route })),
        updatedAt: "2026-11-29T00:00:00.000Z",
      };
    },
  });
  assert.throws(
    () => author.ctx.registerSummary({ id: "slow", collect() {} }),
    /already registered/,
  );
  assert.throws(
    () => author.ctx.registerSummary({ id: "../unsafe", collect() {} }),
    /Invalid/,
  );
  author.seal();
  const [card, extra] = await dash.ctx.summaries.collect({
    locale: "en",
    timeoutMs: 15,
  });
  assert.equal(extra, undefined);
  assert.equal(slowSignal.aborted, true);
  assert.equal(card.pluginId, "contributor");
  assert.equal(card.title, "OK [REDACTED]");
  assert.equal(card.route, "/p/report");
  assert.equal(card.metrics.length, 6);
  assert.equal(card.metrics[0].value, "Bearer [REDACTED]");
  assert.deepEqual(
    card.items.map((item) => item.route),
    [undefined, undefined, undefined, undefined, "/p/report"],
  );
  unregister();
  await registry.dispose("contributor");
  assert.deepEqual(await dash.ctx.summaries.collect(), []);
});

test("plugins can register and withdraw runtime summaries until disposal", async () => {
  const registry = new ContributionRegistry();
  const contributor = plugin(registry, "connector");
  const dash = plugin(registry, "dashboard");
  contributor.seal();
  const collect = async () => ({
    title: "Mihomo",
    status: "ok",
    metrics: [],
    updatedAt: new Date().toISOString(),
  });
  const unregister = contributor.ctx.registerSummary({
    id: "service",
    collect,
  });
  assert.equal((await dash.ctx.summaries.collect())[0].title, "Mihomo");
  unregister();
  assert.deepEqual(await dash.ctx.summaries.collect(), []);
  contributor.ctx.registerSummary({ id: "service", collect });
  await registry.dispose("connector");
  assert.deepEqual(await dash.ctx.summaries.collect(), []);
  assert.throws(
    () => contributor.ctx.registerSummary({ id: "late", collect }),
    /Invalid summary/,
  );
});

test("summary collection is parallel and in-flight disposal aborts the contribution", async () => {
  const registry = new ContributionRegistry();
  const slow = plugin(registry, "slow"),
    fast = plugin(registry, "fast");
  const make = (title) => ({
    title,
    status: "ok",
    metrics: [],
    updatedAt: new Date().toISOString(),
  });
  let first, second, signal;
  const began = new Promise((resolve) => {
    first = resolve;
  });
  const parallel = new Promise((resolve) => {
    second = resolve;
  });
  slow.ctx.registerSummary({
    id: "card",
    async collect(options) {
      signal = options.signal;
      first();
      await parallel;
      return make("disposed");
    },
  });
  fast.ctx.registerSummary({
    id: "card",
    collect() {
      second();
      return make("available");
    },
  });
  const result = fast.ctx.summaries.collect();
  await began;
  await parallel;
  await registry.dispose("slow");
  assert.equal(signal.aborted, true);
  assert.deepEqual(
    (await result).map((card) => card.title),
    ["available"],
  );
});
