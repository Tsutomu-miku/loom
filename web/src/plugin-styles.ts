import type { Plugin, UiManifest } from "./api";

export function pluginAssetBase(id: string, nodeId?: string) {
  const prefix = nodeId
    ? "/api/v1/nodes/" + encodeURIComponent(nodeId)
    : "/api/v1";
  return prefix + "/p/" + encodeURIComponent(id) + "/ui/";
}

function assetUrl(raw: string | undefined, id: string, nodeId?: string) {
  if (!raw?.startsWith(pluginAssetBase(id))) return undefined;
  const url = new URL(raw, location.origin);
  if (
    url.origin !== location.origin ||
    !url.pathname.startsWith(pluginAssetBase(id)) ||
    url.hash
  )
    return undefined;
  return nodeId
    ? new URL(
        pluginAssetBase(id, nodeId) +
          url.pathname.slice(pluginAssetBase(id).length) +
          url.search,
        location.origin,
      ).href
    : url.href;
}

export function pluginAssets(plugin: Plugin, nodeId?: string) {
  return {
    base: pluginAssetBase(plugin.id, nodeId),
    entry: assetUrl(plugin.ui?.entry_url, plugin.id, nodeId),
    styles: (plugin.ui?.style_urls ?? [])
      .map((url) => assetUrl(url, plugin.id, nodeId))
      .filter(
        (url): url is string => !!url && new URL(url).pathname.endsWith(".css"),
      ),
  };
}

const timeout = 2000;
const sheets = new Map<
  string,
  { link: HTMLLinkElement; ready: Promise<void>; stop: AbortController }
>();
const hints = new Map<
  string,
  { link: HTMLLinkElement; ready: Promise<void>; stop: AbortController }
>();
const legacy = new Map<HTMLLinkElement, { base: string; entry: string }>();

function awaitLink(link: HTMLLinkElement, signal: AbortSignal) {
  if (link.sheet) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(fail, timeout);
    function cleanup() {
      clearTimeout(timer);
      link.removeEventListener("load", done);
      link.removeEventListener("error", fail);
      signal.removeEventListener("abort", abort);
    }
    function done() {
      cleanup();
      resolve();
    }
    function fail() {
      cleanup();
      reject(new Error("插件样式加载失败"));
    }
    function abort() {
      cleanup();
      reject(signal.reason);
    }
    link.addEventListener("load", done);
    link.addEventListener("error", fail);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

function load(url: string, preload: boolean) {
  const cache = preload ? hints : sheets;
  const old = cache.get(url);
  if (old?.link.isConnected) return old.ready;
  const link = document.createElement("link");
  link.href = url;
  link.rel = preload ? "preload" : "stylesheet";
  if (preload) {
    link.as = "style";
    link.setAttribute("fetchpriority", "low");
  }
  const stop = new AbortController();
  const ready = awaitLink(link, stop.signal).catch((error: unknown) => {
    if (cache.get(url)?.link === link) cache.delete(url);
    link.remove();
    throw error;
  });
  cache.set(url, { link, ready, stop });
  document.head.append(link);
  return ready;
}

export function loadPluginStyles(urls: readonly string[], preload = false) {
  return Promise.all(urls.map((url) => load(url, preload)));
}

export function syncPluginStyles(
  local: UiManifest,
  nodes: readonly { node_id: string; ui_manifest: UiManifest }[],
) {
  const active = [
    ...local.plugins.map((plugin) => pluginAssets(plugin)),
    ...nodes.flatMap((item) =>
      item.ui_manifest.plugins.map((plugin) =>
        pluginAssets(plugin, item.node_id),
      ),
    ),
  ];
  const activeStyles = new Set(active.flatMap(({ styles }) => styles));
  const activeEntries = new Map(active.map(({ base, entry }) => [base, entry]));
  for (const cache of [sheets, hints]) {
    for (const [url, record] of cache) {
      if (activeStyles.has(url)) continue;
      cache.delete(url);
      record.stop.abort();
      record.link.remove();
    }
  }
  for (const [link, { base, entry }] of legacy) {
    if (link.isConnected && activeEntries.get(base) === entry) continue;
    legacy.delete(link);
    link.remove();
  }
}

export function preloadPluginStyles(manifest: UiManifest, nodeId?: string) {
  if (!window.requestIdleCallback) return;
  const idle = window.requestIdleCallback(() => {
    if (document.hidden) return;
    for (const plugin of manifest.plugins) {
      if (!plugin.ui.slots.some((slot) => slot.slot === "sidebar.nav"))
        continue;
      const { styles } = pluginAssets(plugin, nodeId);
      void loadPluginStyles(
        styles.filter((url) => !sheets.has(url) && !hints.has(url)),
        true,
      ).catch(() => {});
    }
  });
  return () => window.cancelIdleCallback(idle);
}

export function watchPluginStyles(
  base: string,
  entry: string,
  signal: AbortSignal,
) {
  for (const link of legacy.keys()) {
    if (!link.isConnected) legacy.delete(link);
  }
  const pending = new Map<HTMLLinkElement, Promise<void>>();
  function watch(link: HTMLLinkElement) {
    if (
      link.rel !== "stylesheet" ||
      !link.href ||
      pending.has(link) ||
      sheets.get(link.href)?.link === link
    )
      return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || !url.pathname.startsWith(base))
      return;
    const ready = awaitLink(link, signal);
    void ready.catch(() => {});
    pending.set(link, ready);
    if (link.getRootNode() === document) legacy.set(link, { base, entry });
  }
  function collect(records: MutationRecord[]) {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof HTMLLinkElement) watch(node);
  }
  const observer = new MutationObserver(collect);
  observer.observe(document.head, { childList: true });
  return {
    stop: () => observer.disconnect(),
    async ready(shadow: ShadowRoot | null, bundled: readonly string[]) {
      collect(observer.takeRecords());
      if (shadow) {
        const existing = [
          ...shadow.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
        ];
        for (const url of bundled) {
          if (
            existing.some(
              (link) => new URL(link.href).pathname === new URL(url).pathname,
            )
          )
            continue;
          const link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = url;
          watch(link);
          shadow.prepend(link);
        }
        for (const link of existing) watch(link);
      } else if (bundled.length) {
        await loadPluginStyles(bundled);
      }
      await Promise.all(pending.values());
    },
  };
}
