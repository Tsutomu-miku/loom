import { useEffect, useMemo, useRef, useState } from "react";
import type {
  Api,
  Json,
  Plugin,
  PluginRequest,
  Run,
  Session,
  SlotName,
  UiContribution,
  UiManifest,
  UiSlot,
} from "./api";
import { errorMessage } from "./api";
import { proxyBrowserId } from "./gateway-session";
import { useLocale } from "./locale";
import type { Locale } from "./locale";
import {
  loadPluginStyles,
  pluginAssets,
  watchPluginStyles,
} from "./plugin-styles";
import { playPageEntrance } from "./motion";

export interface Contribution {
  plugin: Plugin & { ui: UiContribution };
  slot: UiSlot;
}

export function findSlots(
  manifest: UiManifest | undefined,
  name: SlotName,
): Contribution[] {
  return (manifest?.plugins ?? [])
    .flatMap((plugin) =>
      plugin.ui.slots
        .filter(({ slot }) => slot === name)
        .map((slot) => ({ plugin, slot })),
    )
    .sort((a, b) => (a.slot.order ?? 100) - (b.slot.order ?? 100));
}

export function extensionUrl(raw: string | undefined) {
  try {
    const url = new URL(raw ?? "");
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

export function isLocalRoute(route: string | undefined): route is string {
  return (
    !!route &&
    /^\/(?!\/)[a-zA-Z0-9_./-]*$/.test(route) &&
    !route.split("/").some((part) => part === "." || part === "..")
  );
}

export type Feedback = {
  tone?: "success" | "info" | "warn" | "error";
  undo?: () => void;
};
type Theme = "dark" | "light";

interface MountContext {
  readonly theme: Theme;
  onThemeChange(callback: (theme: Theme) => void): () => void;
  readonly locale: Locale;
  readonly mode: Session["mode"];
  readonly embedded: boolean;
  readonly stylesManaged: boolean;
  onLocaleChange(callback: (locale: Locale) => void): () => void;
  apiResponse(
    path: string,
    options?: PluginRequest,
    signal?: AbortSignal,
  ): Promise<Response>;
  apiFetch(path: string, options?: PluginRequest): Promise<unknown>;
  openProxyApp(slug: string): Promise<void>;
  invokeAction(
    fqn: string,
    input: Json,
    dryRun?: boolean,
    confirmed?: boolean,
  ): ReturnType<Api["invoke"]>;
  recentRuns(): Promise<Run[]>;
  getRun(runId: string): Promise<Run>;
  getRunLogs(runId: string): Promise<Run>;
  toast(message: string, options?: Feedback): void;
  setToolbar(element: HTMLElement): void;
  navigate(path: string): void;
  signal: AbortSignal;
  payload?: unknown;
}
type Mount = (
  node: HTMLElement,
  context: MountContext,
) => void | (() => void) | Promise<void | (() => void)>;

export function SlotMount({
  contribution,
  embedded = false,
  api,
  navigate,
  notify,
  payload,
  onInvoke,
  sessionMode,
  theme,
  nodeId,
}: {
  contribution: Contribution;
  embedded?: boolean;
  api: Api;
  navigate(path: string): void;
  notify(message: string, options?: Feedback): void;
  payload?: unknown;
  onInvoke(): void;
  sessionMode: Session["mode"];
  theme: Theme;
  nodeId?: string;
}) {
  const { plugin, slot } = contribution;
  const { locale, t } = useLocale();
  const id = plugin.id;
  const { mode, url, style_target } = plugin.ui;
  const { base, entry, styles: declaredStyles } = pluginAssets(plugin, nodeId);
  const styleKey = JSON.stringify(declaredStyles);
  const styles = useMemo(() => JSON.parse(styleKey) as string[], [styleKey]);
  const bundled = style_target === "auto";
  const isPage = slot.slot === "page";
  const exportName = slot.export ?? "mount";
  const container = useRef<HTMLDivElement>(null);
  const [failure, setFailure] = useState("");
  const [showLoading, setShowLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const currentTheme = useRef(theme);
  const themeListeners = useRef(new Set<(theme: Theme) => void>());
  useEffect(() => {
    currentTheme.current = theme;
    for (const listener of themeListeners.current) {
      try {
        listener(theme);
      } catch (error) {
        setFailure(errorMessage(error));
      }
    }
  }, [theme]);
  const currentLocale = useRef(locale);
  const localeListeners = useRef(new Set<(locale: Locale) => void>());
  useEffect(() => {
    currentLocale.current = locale;
    for (const listener of localeListeners.current) {
      try {
        listener(locale);
      } catch (error) {
        setFailure(errorMessage(error));
      }
    }
  }, [locale]);
  useEffect(() => {
    if (mode !== "module") return;
    const host = container.current;
    if (!host || !entry) {
      setFailure("插件入口无效");
      return;
    }
    const owner = new AbortController();
    const listeners = localeListeners.current;
    const subscriptions = new Set<(language: Locale) => void>();
    const themes = themeListeners.current;
    const themeSubscriptions = new Set<(theme: Theme) => void>();
    let dispose: (() => void) | undefined;
    let stopEntrance: (() => void) | undefined;
    const stylesDuringMount = watchPluginStyles(base, entry, owner.signal);
    const node = document.createElement("div");
    node.className = "plugin-mount";
    node.dataset.loomPlugin = id;
    if (embedded) node.dataset.embedded = "true";
    node.dataset.ready = "false";
    node.inert = true;
    host.replaceChildren(node);
    setFailure("");
    setShowLoading(false);
    const loading = isPage
      ? window.setTimeout(() => setShowLoading(true), 120)
      : undefined;
    void (async () => {
      const [exports] = await Promise.all([
        import(/* @vite-ignore */ entry) as Promise<Record<string, unknown>>,
        loadPluginStyles(styles, bundled),
      ]);
      if (owner.signal.aborted) return;
      const mount = exports[exportName];
      if (typeof mount !== "function")
        throw new Error("插件未提供所声明的挂载函数");
      const cleanup = await (mount as Mount)(node, {
        get locale() {
          return currentLocale.current;
        },
        setToolbar(element) {
          if (!isPage || owner.signal.aborted) return;
          const host = document.getElementById("plugin-toolbar");
          if (!host) return;
          host.replaceChildren(element);
          owner.signal.addEventListener("abort", () => element.remove(), {
            once: true,
          });
        },
        mode: sessionMode,
        embedded,
        stylesManaged: styles.length > 0 && !bundled,
        get theme() {
          return currentTheme.current;
        },
        onThemeChange(callback) {
          if (!owner.signal.aborted) {
            themes.add(callback);
            themeSubscriptions.add(callback);
          }
          return () => {
            themes.delete(callback);
            themeSubscriptions.delete(callback);
          };
        },
        onLocaleChange(callback) {
          const listener = (language: Locale) => callback(language);
          if (!owner.signal.aborted) {
            listeners.add(listener);
            subscriptions.add(listener);
          }
          return () => {
            subscriptions.delete(listener);
            listeners.delete(listener);
          };
        },
        apiResponse: (path, options, signal) =>
          api.pluginResponse(
            id,
            path,
            options,
            signal ? AbortSignal.any([owner.signal, signal]) : owner.signal,
            nodeId,
          ),
        apiFetch: (path, options) =>
          api.pluginFetch(id, path, options, owner.signal, nodeId),
        async openProxyApp(slug) {
          const popup = window.open("about:blank", "_blank");
          if (!popup) throw new Error("Popup blocked");
          popup.opener = null;
          try {
            const { entry, ticket } = await api.proxyPortTicket(
              slug,
              proxyBrowserId(),
              owner.signal,
            );
            const destination = new URL(
              "/.well-known/loom-proxy-ticket",
              entry,
            );
            if (
              destination.protocol !== "https:" ||
              !/^[a-f0-9]{64}$/.test(ticket)
            )
              throw new Error("Invalid proxy ticket");
            destination.searchParams.set("ticket", ticket);
            popup.location.replace(destination.href);
          } catch (error) {
            popup.close();
            throw error;
          }
        },
        invokeAction: async (fqn, input, dryRun = false, confirmed = false) => {
          const run = await api.invoke(
            fqn,
            input,
            dryRun,
            undefined,
            confirmed,
            nodeId ?? "local",
          );
          onInvoke();
          return run;
        },
        recentRuns: () =>
          api.runs(
            { tool: id, limit: 10, node_id: nodeId ?? "local" },
            owner.signal,
          ),
        getRun: async (runId) => {
          const run = await api.run(runId, false, owner.signal);
          if (
            run.tool_id !== id ||
            (run.node_id ?? "local") !== (nodeId ?? "local")
          )
            throw new Error("Run belongs to another plugin");
          return run;
        },
        getRunLogs: async (runId) => {
          const run = await api.run(runId, true, owner.signal);
          if (
            run.tool_id !== id ||
            (run.node_id ?? "local") !== (nodeId ?? "local")
          )
            throw new Error("Run belongs to another plugin");
          return run;
        },
        toast: notify,
        navigate: (path) => {
          if (!isLocalRoute(path)) return;
          if (nodeId && path.startsWith("/p/"))
            navigate(`/n/${encodeURIComponent(nodeId)}${path}`);
          else if (
            nodeId &&
            (path === "/capabilities" || path.startsWith("/capabilities/"))
          )
            navigate(path + "?node=" + encodeURIComponent(nodeId));
          else navigate(path);
        },
        signal: owner.signal,
        payload,
      });
      if (typeof cleanup === "function") {
        if (owner.signal.aborted) cleanup();
        else dispose = cleanup;
      }
      if (owner.signal.aborted) return;
      await stylesDuringMount.ready(node.shadowRoot, bundled ? styles : []);
      if (owner.signal.aborted) return;
      node.dataset.ready = "true";
      node.inert = false;
      if (isPage) stopEntrance = playPageEntrance(node);
    })()
      .catch((error: unknown) => {
        if (!owner.signal.aborted) setFailure(errorMessage(error));
      })
      .finally(() => {
        clearTimeout(loading);
        stylesDuringMount.stop();
        if (!owner.signal.aborted) setShowLoading(false);
      });
    return () => {
      owner.abort();
      clearTimeout(loading);
      stopEntrance?.();
      stylesDuringMount.stop();
      for (const listener of subscriptions) listeners.delete(listener);
      subscriptions.clear();
      for (const listener of themeSubscriptions) themes.delete(listener);
      themeSubscriptions.clear();
      try {
        dispose?.();
      } catch (error) {
        notify(errorMessage(error));
      } finally {
        node.remove();
      }
    };
  }, [
    api,
    attempt,
    base,
    bundled,
    embedded,
    entry,
    exportName,
    id,
    isPage,
    mode,
    nodeId,
    navigate,
    notify,
    onInvoke,
    payload,
    sessionMode,
    styles,
  ]);

  const remote = extensionUrl(url);
  if (mode === "embed" && remote) {
    return (
      <iframe
        className="plugin-frame"
        title={slot.label}
        src={remote}
        sandbox="allow-forms allow-scripts"
        referrerPolicy="no-referrer"
      />
    );
  }
  if (mode === "link" && remote) {
    return (
      <a className="button" href={remote} target="_blank" rel="noreferrer">
        {slot.label}
      </a>
    );
  }
  if (mode !== "module") return null;
  return (
    <div
      className={
        slot.layout === "full" ? "plugin-slot plugin-slot--full" : "plugin-slot"
      }
    >
      <div className="plugin-slot-content" ref={container} />
      {showLoading && !failure && (
        <div className="plugin-slot-loading" role="status">
          <span className="lm-skeleton" aria-hidden="true" />
          {t("正在加载插件界面…")}
        </div>
      )}
      {failure && (
        <div className="plugin-slot-loading" role="status">
          {t(slot.label)} · {t(failure)}
          <button
            type="button"
            className="lm-btn lm-btn-sm"
            onClick={() => setAttempt((value) => value + 1)}
          >
            {t("重试")}
          </button>
        </div>
      )}
    </div>
  );
}
