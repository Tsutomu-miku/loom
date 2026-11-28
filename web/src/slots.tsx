import { useEffect, useRef, useState } from "react";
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
import { useLocale } from "./locale";
import type { Locale } from "./locale";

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

interface MountContext {
  readonly locale: Locale;
  readonly mode: Session["mode"];
  onLocaleChange(callback: (locale: Locale) => void): () => void;
  apiResponse(
    path: string,
    options?: PluginRequest,
    signal?: AbortSignal,
  ): Promise<Response>;
  apiFetch(path: string, options?: PluginRequest): Promise<unknown>;
  invokeAction(
    fqn: string,
    input: Json,
    dryRun?: boolean,
    confirmed?: boolean,
  ): ReturnType<Api["invoke"]>;
  recentRuns(): Promise<Run[]>;
  getRun(runId: string): Promise<Run>;
  getRunLogs(runId: string): Promise<Run>;
  toast(message: string): void;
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
  api,
  navigate,
  notify,
  payload,
  onInvoke,
  sessionMode,
}: {
  contribution: Contribution;
  api: Api;
  navigate(path: string): void;
  notify(message: string): void;
  payload?: unknown;
  onInvoke(): void;
  sessionMode: Session["mode"];
}) {
  const { plugin, slot } = contribution;
  const { locale, t } = useLocale();
  const id = plugin.id;
  const { entry_url: entry, mode, url } = plugin.ui;
  const exportName = slot.export ?? "mount";
  const container = useRef<HTMLDivElement>(null);
  const [failure, setFailure] = useState("");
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
    const base = `/api/v1/p/${encodeURIComponent(id)}/ui/`;
    if (
      !host ||
      !entry?.startsWith(base) ||
      !new URL(entry, location.origin).pathname.startsWith(base)
    ) {
      setFailure("插件入口无效");
      return;
    }
    const owner = new AbortController();
    const listeners = localeListeners.current;
    const subscriptions = new Set<(language: Locale) => void>();
    let dispose: (() => void) | undefined;
    const node = document.createElement("div");
    host.replaceChildren(node);
    setFailure("");
    void (async () => {
      const exports = (await import(/* @vite-ignore */ entry)) as Record<
        string,
        unknown
      >;
      if (owner.signal.aborted) return;
      const mount = exports[exportName];
      if (typeof mount !== "function")
        throw new Error("插件未提供所声明的挂载函数");
      const cleanup = await (mount as Mount)(node, {
        get locale() {
          return currentLocale.current;
        },
        mode: sessionMode,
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
          ),
        apiFetch: (path, options) =>
          api.pluginFetch(id, path, options, owner.signal),
        invokeAction: async (fqn, input, dryRun = false, confirmed = false) => {
          const run = await api.invoke(
            fqn,
            input,
            dryRun,
            undefined,
            confirmed,
          );
          onInvoke();
          return run;
        },
        recentRuns: () => api.runs({ tool: id, limit: 10 }, owner.signal),
        getRun: async (runId) => {
          const run = await api.run(runId, false, owner.signal);
          if (run.tool_id !== id)
            throw new Error("Run belongs to another plugin");
          return run;
        },
        getRunLogs: async (runId) => {
          const run = await api.run(runId, true, owner.signal);
          if (run.tool_id !== id)
            throw new Error("Run belongs to another plugin");
          return run;
        },
        toast: notify,
        navigate: (path) => {
          if (isLocalRoute(path)) navigate(path);
        },
        signal: owner.signal,
        payload,
      });
      if (typeof cleanup === "function") {
        if (owner.signal.aborted) cleanup();
        else dispose = cleanup;
      }
    })().catch((error: unknown) => {
      if (!owner.signal.aborted) setFailure(errorMessage(error));
    });
    return () => {
      owner.abort();
      for (const listener of subscriptions) listeners.delete(listener);
      subscriptions.clear();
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
    entry,
    exportName,
    id,
    mode,
    navigate,
    notify,
    onInvoke,
    payload,
    sessionMode,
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
    <div className="plugin-slot">
      <div ref={container} />
      {failure && (
        <span className="muted" role="status">
          {t(slot.label)} · {t(failure)}
        </span>
      )}
    </div>
  );
}
