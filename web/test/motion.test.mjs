import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "../../control-plane/dist/api.js";

test(
  "workbench motion follows navigation and respects reduced motion",
  { timeout: 30_000 },
  async (t) => {
    const data = await mkdtemp(join(tmpdir(), "loom-motion-"));
    const token = "fixture_workbench_motion_admin";
    const app = createServer({
      data,
      tools: fileURLToPath(
        new URL("../../control-plane/test/fixtures/tools/", import.meta.url),
      ),
      web: fileURLToPath(new URL("../dist/", import.meta.url)),
      mock: false,
      toolConfig: {},
      identities: [
        { token, identity: { actor: "human:browser", role: "human_admin" } },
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
      args: ["--disable-gpu", "--no-proxy-server"],
    });
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      reducedMotion: "no-preference",
    });
    page.setDefaultTimeout(7_000);
    await page.addInitScript((admin) => {
      sessionStorage.setItem("nas-hub:token", admin);
      window.stageEntrances = 0;
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        if (this.id === "content") window.stageEntrances++;
        return animate.apply(this, args);
      };
    }, token);
    await page.goto(origin);
    await page.locator(".overview").waitFor();
    await page.locator(".mobile-tabs button").nth(-2).click();
    await page.locator(".inbox-tabs").waitFor();
    await page.goto(origin + "/capabilities");
    const drawer = page.locator(".sidebar");
    const trigger = page.locator(".mobile-nav");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(
      () => document.documentElement.dataset.theme === "dark",
    );
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForFunction(
      () => document.documentElement.dataset.theme === "light",
    );
    assert.ok((await trigger.boundingBox()).height >= 44);
    await page.locator(".mobile-tabs button").last().click();
    await drawer.locator('a[href="/settings"]').click();
    await page.locator(".preferences [aria-pressed=true]").waitFor();
    await page.goto(origin + "/capabilities");
    const duration = (locator) =>
      locator.evaluate((node) => getComputedStyle(node).transitionDuration);
    assert.equal(await drawer.getAttribute("inert"), "");
    await trigger.click();
    assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    assert.match(await duration(drawer), /0.3s/);
    assert.equal(await page.locator(".workbench").getAttribute("inert"), "");
    assert.equal(
      await drawer.evaluate((node) => node === document.activeElement),
      true,
    );
    await page.keyboard.press("Escape");
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    await page.waitForFunction(() =>
      document.activeElement?.classList.contains("mobile-nav"),
    );
    const before = await page.evaluate(() => window.stageEntrances);
    await trigger.click();
    const runs = drawer.locator('a[href="/runs"]').first();
    const group = runs.locator("xpath=ancestor::nav");
    const toggle = group.locator(
      '.sidebar-group-toggle[aria-expanded="false"]',
    );
    if (await toggle.count()) await toggle.click();
    await runs.click();
    await page.waitForURL(origin + "/runs");
    await page.waitForFunction(
      (count) => window.stageEntrances === count + 1,
      before,
    );
    const inspector = page.locator(".inspector");
    await page.getByRole("button", { name: "切换检查器" }).click();
    assert.equal(
      await inspector.evaluate(
        (node) => getComputedStyle(node).animationTimingFunction,
      ),
      "cubic-bezier(0.16, 1, 0.3, 1)",
    );
    await page
      .locator(".inspector-scrim")
      .click({ position: { x: 10, y: 10 } });
    const terminal = page.locator(".terminal");
    await page.locator(".terminal-collapse").click();
    assert.equal(await duration(terminal), "0.3s");
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector(".terminal")).height === "33px",
    );
    const refresh = page.getByRole("button", { name: "刷新工具目录" });
    await refresh.click();
    await refresh.waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.stageEntrances), before + 1);

    await page.keyboard.press("Control+k");
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    assert.equal(
      await dialog.evaluate((node) => getComputedStyle(node).animationDuration),
      "0.3s",
    );
    assert.equal(
      await dialog.evaluate(
        (node) => getComputedStyle(node, "::backdrop").backdropFilter,
      ),
      "blur(4px)",
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await duration(terminal), "0s");
    await trigger.click();
    assert.equal(await duration(drawer), "0s");
    await drawer.locator('a[href="/capabilities"]').first().click();
    await page.waitForURL(origin + "/capabilities");
    assert.equal(await page.evaluate(() => window.stageEntrances), before + 1);
    await page.keyboard.press("Control+k");
    await dialog.waitFor();
    assert.equal(
      await dialog.evaluate((node) => getComputedStyle(node).animationName),
      "none",
    );
  },
);
