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
  "refresh cannot redirect a focused approval to another node",
  { timeout: 30000 },
  async (t) => {
    const data = await mkdtemp(join(tmpdir(), "loom-approval-selection-"));
    const token = "fixture_approval_selection_admin";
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
    function run(id, host) {
      return {
        run_id: "run_00000000-0000-4000-8000-00000000000" + id,
        action: "ops.restart",
        node_id: host,
        node_name: host,
        risk: "confirm",
        input: { service: "demo" },
        actor: "agent:demo",
        status: "pending_approval",
        created_at: new Date().toISOString(),
        logs: [],
      };
    }
    const a = run(1, "fixture-nas"),
      b = run(2, "fixture-cloud");
    let list = [a];
    const decisions = [];
    await page.route("**/api/v1/runs**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({
        json: path.endsWith("/runs") ? list : path.includes(a.run_id) ? a : b,
      });
    });
    await page.route("**/api/v1/approvals/**", (route) => {
      decisions.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 409, json: { error: "fixture_only" } });
    });
    await page.goto(origin + "/approvals");
    const detail = page.locator(".approval-detail");
    await detail.getByText(a.run_id).waitFor();
    await detail.locator("button.primary").focus();
    list = [b, a];
    await page.locator(".approval-row").nth(1).waitFor();
    await detail.getByText("fixture-nas").waitFor();
    await page.locator(".approval-row").getByText("fixture-cloud").waitFor();
    const focused = await detail
      .locator("button.primary")
      .evaluate((node) => document.activeElement === node);
    if (focused) {
      const next = page
        .waitForRequest((r) => r.url().includes("/api/v1/approvals/"), {
          timeout: 1500,
        })
        .catch(() => null);
      await page.keyboard.press("Enter");
      const req = await next;
      if (req)
        assert.equal(
          new URL(req.url()).pathname,
          "/api/v1/approvals/" + a.run_id + "/approve",
        );
    }
    await detail.locator("button.primary").focus();
    list = [b];
    await detail.waitFor({ state: "detached" });
    await page.keyboard.press("Enter");
    await page.locator(".approval-row").click();
    await detail.getByText(b.run_id).waitFor();
    assert.ok(decisions.every((path) => !path.includes(b.run_id)));
  },
);
