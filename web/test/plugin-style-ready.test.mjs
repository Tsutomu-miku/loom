import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "../../control-plane/dist/api.js";

test(
  "plugin UI waits for styles, reuses the loaded sheet, and gates legacy and shadow styles",
  { timeout: 35_000 },
  async (t) => {
    const data = await mkdtemp(join(tmpdir(), "loom-style-ready-"));
    const token = "fixture_styles_browser_administrator";
    const plugins = [];
    const cases = [
      ["styled-page", "ui", "style.css", "normal"],
      ["explicit-page", "ui", "extra.css", "explicit"],
      ["legacy-page", "ui", "fallback.css", "legacy"],
      ["shadow-page", "dist", "styles.css", "shadow"],
    ];
    for (const [id, dir, css, kind] of cases) {
      const source = join(data, id);
      await mkdir(join(source, dir), { recursive: true });
      const ui = {
        mode: "module",
        dir,
        entry: "entry.js",
        slots: [
          {
            slot: "sidebar.nav",
            id: id + ".nav",
            label: id,
            route: "/p/" + id,
            group: "工作台",
          },
          { slot: "page", id: id + ".page", label: id, route: "/p/" + id },
        ],
      };
      if (kind === "explicit") ui.styles = [css];
      if (kind === "legacy") ui.styles = [];
      await writeFile(
        join(source, "plugin.yaml"),
        JSON.stringify({
          api_version: "hub-plugin/v1",
          id,
          name: id,
          description: "Style gate fixture",
          version: "1.0.0",
          ui,
        }),
      );
      await writeFile(
        join(source, dir, css),
        `.fixture-probe { color: rgb(34, 68, 102); }`,
      );
      await writeFile(
        join(source, dir, ui.entry),
        `export function mount(node,sdk) {
      node.dataset.themeAtMount=sdk.theme;
      node.dataset.managed=String(sdk.stylesManaged);
      const off=sdk.onThemeChange(value=>node.dataset.observed=value);
      const target = "${kind}" === "shadow" ? node.attachShadow({ mode: "open" }) : node;
      if (["legacy","shadow"].includes("${kind}")) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = new URL("./${css}", import.meta.url).href;
        ("${kind}" === "shadow" ? target : document.head).append(link);
      }
      const child = document.createElement("p");
      child.className = "fixture-probe";
      child.textContent = "${id}";
      target.append(child);return off;
    }`,
      );
      plugins.push({ id, source, enabled: true });
    }
    const profile = join(data, "profile.yaml");
    await writeFile(
      profile,
      JSON.stringify({
        api_version: "hub-profile/v1",
        name: "style-ready",
        plugins,
      }),
    );
    const app = createServer({
      data,
      profile,
      tools: fileURLToPath(
        new URL("../../control-plane/test/fixtures/tools/", import.meta.url),
      ),
      web: fileURLToPath(new URL("../dist/", import.meta.url)),
      mock: false,
      toolConfig: {},
      identities: [
        { token, identity: { role: "human_admin", actor: "human:styles" } },
      ],
    });
    let browser;
    t.after(async () => {
      await browser?.close();
      await app.close();
      await rm(data, { recursive: true, force: true });
    });
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const headers = { Authorization: "Bearer " + token };
    const manifest = await (
      await fetch(origin + "/api/v1/ui/manifest", { headers })
    ).json();
    const ui = (id) => manifest.plugins.find((plugin) => plugin.id === id).ui;
    assert.match(
      ui("styled-page").style_urls[0],
      /style\.css\?v=[a-f0-9]{64}$/,
    );
    assert.match(ui("explicit-page").style_urls[0], /extra\.css\?v=/);
    assert.deepEqual(ui("legacy-page").style_urls, []);
    assert.equal(ui("shadow-page").style_target, "auto");
    browser = await chromium.launch({
      args: ["--disable-gpu", "--no-proxy-server"],
    });
    const page = await browser.newPage({
      colorScheme: "dark",
      viewport: { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(8000);
    await page.addInitScript((admin) => {
      sessionStorage.setItem("nas-hub:token", admin);
      window.requestIdleCallback = undefined;
      window.styleFixtureEntrances = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        const animation = animate.apply(this, args);
        if (this.matches("#content .plugin-mount")) {
          window.styleFixtureEntrances.push({
            plugin: this.dataset.loomPlugin,
            ready: this.dataset.ready,
            effects: this.getAnimations().map((item) =>
              item.effect.getTiming(),
            ),
          });
        }
        return animation;
      };
    }, token);
    const requested = new Map();
    const loading = new Map(
      cases.map(([id, , css]) => [
        `/api/v1/p/${id}/ui/${css}`,
        Promise.withResolvers(),
      ]),
    );
    await page.route(/\/ui\/[^?]+\.css(\?|$)/, async (route) => {
      const path = new URL(route.request().url()).pathname;
      requested.set(path, (requested.get(path) ?? 0) + 1);
      await loading.get(path)?.promise;
      await route.continue();
    });
    await page.goto(origin + "/capabilities");
    async function open(id) {
      await page.locator(`aside a.nav-row[href="/p/${id}"]`).click();
      await page.waitForURL(origin + "/p/" + id);
      return page.locator(`#content .plugin-mount[data-loom-plugin="${id}"]`);
    }
    const contract = (panel) =>
      panel.evaluate((node) => ({
        opacity: getComputedStyle(node).opacity,
        motion: node
          .getAnimations()
          .map((animation) => animation.effect.getTiming()),
      }));
    for (const [id, , css] of cases) {
      const path = "/api/v1/p/" + id + "/ui/" + css;
      const panel = await open(id);
      await panel.locator("xpath=../..").locator(".lm-skeleton").waitFor();
      assert.equal(await panel.getAttribute("data-ready"), "false", id);
      assert.equal((await contract(panel)).opacity, "0");
      loading.get(path).resolve();
      await panel
        .locator("xpath=../..")
        .locator(".lm-skeleton")
        .waitFor({ state: "hidden" });
      assert.equal(await panel.getAttribute("data-ready"), "true");
      assert.equal(
        await panel
          .locator(".fixture-probe")
          .evaluate((node) => getComputedStyle(node).color),
        "rgb(34, 68, 102)",
      );
      assert.ok(
        (
          await page.evaluate(
            (id) =>
              window.styleFixtureEntrances.find(
                (item) => item.plugin === id && item.ready === "true",
              )?.effects,
            id,
          )
        )?.some(
          (item) =>
            item.duration === 300 &&
            item.easing.startsWith("cubic-bezier(0.16"),
        ),
        id + " should start its motion once styles are ready",
      );
      await panel.evaluate(async (node) => {
        await Promise.all(
          node.getAnimations().map((animation) => animation.finished),
        );
      });
      assert.equal((await contract(panel)).opacity, "1");
      if (id === "styled-page") {
        assert.equal(await panel.getAttribute("data-managed"), "true");
        assert.equal(await panel.getAttribute("data-theme-at-mount"), "dark");
        const before = await panel.elementHandle();
        await page.emulateMedia({ colorScheme: "light" });
        await page.waitForSelector(
          '.plugin-mount[data-plugin-theme="light"][data-observed="light"]',
        );
        assert.ok(await before.evaluate((el) => el.isConnected));
        assert.equal(
          await panel
            .locator(".fixture-probe")
            .evaluate((el) =>
              getComputedStyle(el).getPropertyValue("--foreground").trim(),
            ),
          await page.evaluate(() =>
            getComputedStyle(document.documentElement)
              .getPropertyValue("--text-primary")
              .trim(),
          ),
        );
        const catalog = page.locator('aside a[href="/capabilities"]');
        const collapsed = catalog
          .locator("xpath=ancestor::nav")
          .locator('.sidebar-group-toggle[aria-expanded="false"]');
        if (await collapsed.count()) await collapsed.click();
        await catalog.click();
        const reused = await open(id);
        await reused.locator(".fixture-probe").waitFor();
        assert.equal(requested.get(path), 1);
        assert.equal(
          await page
            .locator(`head link[rel="stylesheet"][href*="${path}"]`)
            .count(),
          1,
        );
      }
    }
    assert.equal(
      await page
        .locator('head link[rel="stylesheet"][href*="/shadow-page/"]')
        .count(),
      0,
    );

    await page.setViewportSize({ width: 390, height: 844 });
    for (const colorScheme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme });
      await page.goto(origin + "/p/styled-page");
      await page
        .locator(
          '#content .plugin-mount[data-ready="true"][data-plugin-theme="' +
            colorScheme +
            '"] .fixture-probe',
        )
        .waitFor();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(origin + "/capabilities");
    const reduced = await open("styled-page");
    assert.deepEqual((await contract(reduced)).motion, []);
    await page.evaluate(
      async ({ token }) => {
        const response = await fetch("/api/v1/plugins/styled-page/toggle", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ enabled: false }),
        });
        if (!response.ok)
          throw new Error("Could not disable the fixture plugin");
      },
      { token },
    );
    await page.getByRole("button", { name: "刷新工具目录" }).click();
    await page
      .locator('head link[href*="/styled-page/"]')
      .waitFor({ state: "detached" });

    const retry = await browser.newPage();
    await retry.addInitScript((admin) => {
      sessionStorage.setItem("nas-hub:token", admin);
      window.requestIdleCallback = undefined;
    }, token);
    let stalled = true;
    await retry.route("**/extra.css?*", async (route) => {
      if (!stalled) return route.continue();
      await new Promise((resolve) => setTimeout(resolve, 2200));
      await route.abort().catch(() => {});
    });
    await retry.goto(origin + "/p/explicit-page");
    await retry.getByText(/插件样式加载失败/).waitFor();
    assert.equal(
      await retry.locator("#content .plugin-mount").getAttribute("data-ready"),
      "false",
    );
    stalled = false;
    await retry.getByRole("button", { name: "重试", exact: true }).click();
    await retry
      .locator('#content .plugin-mount[data-ready="true"] .fixture-probe')
      .waitFor();
  },
);
