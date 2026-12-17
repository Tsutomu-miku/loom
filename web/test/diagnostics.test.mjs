// Only the local fixture and intercepted responses are used.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "../../control-plane/dist/api.js";
test(
  "admin can find a delivery by the short reference without polling while collapsed",
  { timeout: 30000 },
  async (t) => {
    const data = await mkdtemp(join(tmpdir(), "loom-diagnostics-"));
    const token = "fixture_diagnostics_admin";
    const app = createServer({
      data,
      tools: fileURLToPath(
        new URL("../../control-plane/test/fixtures/tools/", import.meta.url),
      ),
      web: fileURLToPath(new URL("../dist/", import.meta.url)),
      mock: true,
      toolConfig: {},
      identities: [
        { token, identity: { actor: "human:demo", role: "human_admin" } },
      ],
    });
    let browser;
    t.after(async () => {
      await browser?.close();
      await app.close();
      await rm(data, { recursive: true, force: true });
    });
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    browser = await chromium.launch({
      args: ["--no-proxy-server", "--disable-gpu"],
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.addInitScript(
      (value) => sessionStorage.setItem("nas-hub:token", value),
      token,
    );
    let reads = 0;
    await page.route("**/api/v1/diagnostics", (route) => {
      reads++;
      return route.fulfill({
        json: {
          failures: [
            {
              event: "channel.send_failed",
              ts: "2026-10-01T00:00:00Z",
              plugin: "notification-center",
              deliveryId: "0beef123-0000-4000-8000-000000000000",
              contextAgeSeconds: 87500,
              code: "weixin_rejected_ret_-2",
            },
            {
              event: "run.failed",
              ts: "2026-10-01T00:01:00Z",
              operation: "demo",
            },
          ],
        },
      });
    });
    await page.goto(origin + "/runs");
    const panel = page.locator(".diagnostics");
    await panel.waitFor();
    assert.equal(reads, 0);
    await panel.locator("summary").click();
    await panel.getByText("run.failed").waitFor();
    await panel.locator("input").fill("#0beef123");
    await panel.getByText("run.failed").waitFor({ state: "hidden" });
    assert.match(await panel.innerText(), /weixin_rejected_ret_-2/);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await panel.locator("button").click();
    await panel.getByText("channel.send_failed").waitFor();
    assert.equal(reads, 2);
  },
);
