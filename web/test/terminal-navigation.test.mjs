import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "../../control-plane/dist/api.js";

test(
  "the original PTY finishes a command while the terminal page is hidden",
  {
    skip: process.platform === "win32",
    timeout: 30_000,
  },
  async (t) => {
    const data = await mkdtemp(join(tmpdir(), "loom-terminal-browser-"));
    const admin = "fixture_browser_terminal_0123456789";
    const app = createServer({
      data,
      tools: fileURLToPath(
        new URL("../../control-plane/test/fixtures/tools/", import.meta.url),
      ),
      web: fileURLToPath(new URL("../dist/", import.meta.url)),
      mock: false,
      terminal: true,
      toolConfig: {},
      identities: [
        {
          token: admin,
          identity: { actor: "human:browser", role: "human_admin" },
        },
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
    const context = await browser.newContext();
    await context.addInitScript((token) => {
      if (window === top && location.protocol === "http:") {
        sessionStorage.setItem("nas-hub:token", token);
        localStorage.setItem("nas-hub:theme", "light");
      }
    }, admin);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    async function navigateTo(path) {
      const link = page.locator(`aside a[href="${path}"]`).first();
      const collapsed = link
        .locator("xpath=ancestor::nav")
        .locator('.sidebar-group-toggle[aria-expanded="false"]');
      if (await collapsed.count()) await collapsed.click();
      await link.click();
    }
    const violations = [];
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        /Content Security Policy/.test(message.text())
      )
        violations.push(message.text());
    });
    await page.goto(origin + "/terminal");
    const frameSelector = 'iframe[src="/terminal-frame.html"]';
    const frame = page.frameLocator(frameSelector);
    await frame.locator("#terminal-device").waitFor();
    const terminalFrame = page
      .frames()
      .find((candidate) => candidate.url().endsWith("/terminal-frame.html"));
    assert.ok(terminalFrame);
    assert.equal(
      await frame.locator("html").getAttribute("data-theme"),
      "light",
    );
    const terminalSocket = page.waitForEvent("websocket", {
      predicate: (socket) => socket.url().endsWith("/api/v1/terminal/connect"),
    });
    await frame.getByRole("button", { name: "连接终端", exact: true }).click();
    const socket = await terminalSocket;
    await frame.getByText("已连接", { exact: true }).waitFor();
    const input = frame.locator(".xterm-helper-textarea");
    await input.focus();
    const completed = socket.waitForEvent("framereceived", {
      predicate: ({ payload }) => String(payload).includes("qa-keep-done"),
    });
    const release = join(data, "continue");
    const quotedRelease = "'" + release.replaceAll("'", "'\\''") + "'";
    await page.keyboard.insertText(
      `while [ ! -f ${quotedRelease} ]; do sleep 0.1; done; printf 'qa-keep-%s\\n' done`,
    );
    await page.keyboard.press("Enter");
    await navigateTo("/settings");
    await page.locator('.settings-menu a[href="/plugins"]').click();
    await page.waitForURL(origin + "/plugins");
    await page.locator(frameSelector).waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "切换深浅主题" }).click();
    await page.locator(".locale-toggle").click();
    await terminalFrame.waitForFunction(
      () =>
        document.documentElement.dataset.theme === "dark" &&
        document.documentElement.lang === "en",
    );
    await writeFile(release, "");
    await completed;
    assert.equal(socket.isClosed(), false);
    await navigateTo("/terminal");
    await page.locator(frameSelector).waitFor({ state: "visible" });
    await frame.getByText("Connected", { exact: true }).waitFor();
    assert.equal(
      page
        .frames()
        .find((candidate) => candidate.url().endsWith("/terminal-frame.html")),
      terminalFrame,
    );
    await terminalFrame.waitForFunction(() =>
      [...document.querySelectorAll(".xterm-rows > div")].some((row) =>
        row.textContent.includes("qa-keep-done"),
      ),
    );
    await input.focus();
    await page.keyboard.insertText("exit 17");
    await page.keyboard.press("Enter");
    await frame.getByText("17", { exact: false }).first().waitFor();
    const audit = (await readFile(join(data, "terminal-audit.ndjson"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      audit.map(({ event, exit_code }) => [event, exit_code]),
      [
        ["opened", null],
        ["closed", 17],
      ],
    );
    assert.deepEqual(violations, []);
  },
);
