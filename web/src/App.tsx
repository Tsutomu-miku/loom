import {
  Box,
  ChevronRight,
  CircleDot,
  CreditCard,
  History,
  KeyRound,
  Menu,
  Moon,
  PanelRight,
  Play,
  Puzzle,
  RotateCw,
  Search,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { AuthGate, storeToken } from "./auth";
import { createApi, errorMessage } from "./api";
import type { Contract, Json, Run, Session, Tool, UiManifest } from "./api";
import { PluginsView } from "./plugins-view";
import { extensionUrl, findSlots, isLocalRoute, SlotMount } from "./slots";
import type { Contribution } from "./slots";
import { localizePack, useLocale } from "./locale";
import { toolPath, workspaceNavigation } from "./workspace-navigation";
import { useRun } from "./data";
import { asDraft, asInput, publicInput, SchemaForm } from "./forms";
import type { Draft } from "./forms";
import {
  Badge,
  Inspector,
  LogDrawer,
  ResultJson,
  ResultView,
  Skills,
  Tag,
} from "./panels";
import { Approvals, Catalog, Runs } from "./views";
import { CommandPalette, ConfirmDialog } from "./dialogs";
import type { Command } from "./dialogs";

type Page =
  | "home"
  | "catalog"
  | "runner"
  | "runs"
  | "approvals"
  | "plugins"
  | "extension";
type Route = {
  page: Page;
  tool?: string;
  action?: string;
  path?: string;
  run?: string;
};
type Theme = "dark" | "light";
const navigationIcons = { Box, CreditCard, History, Puzzle, ShieldCheck };
const appThemeKey = "nas-hub:theme";
const isMac = /Mac|iPhone|iPad/i.test(navigator.platform);
const mod = isMac ? "⌘" : "Ctrl+";

function readRoute(): Route {
  const [, page, tool, action] = location.pathname.split("/");
  if (page === "runs")
    return {
      page,
      run: /^run_[a-f0-9-]+$/i.test(tool ?? "") ? tool : undefined,
    };
  if (page === "approvals" || page === "plugins") return { page };
  if (page === "capabilities")
    return tool ? { page: "runner", tool, action } : { page: "catalog" };
  return page
    ? { page: "extension", path: location.pathname }
    : { page: "home" };
}
function readTheme(): Theme {
  try {
    return localStorage.getItem(appThemeKey) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export default function App() {
  const [session, setSession] = useState<Session>();
  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(appThemeKey, theme);
    } catch {
      /* Keep the current theme in memory. */
    }
  }, [theme]);
  const login = useCallback((value: Session) => setSession(value), []);
  const logout = useCallback(() => {
    storeToken();
    setSession(undefined);
  }, []);
  const toggleTheme = useCallback(
    () => setTheme((value) => (value === "light" ? "dark" : "light")),
    [],
  );
  return session ? (
    <Workbench
      session={session}
      logout={logout}
      theme={theme}
      toggleTheme={toggleTheme}
    />
  ) : (
    <AuthGate onSession={login} />
  );
}

function Workbench({
  session,
  logout,
  theme,
  toggleTheme,
}: {
  session: Session;
  logout: () => void;
  theme: Theme;
  toggleTheme: () => void;
}) {
  const { locale, t, toggleLocale } = useLocale();
  const api = useMemo(
    () => createApi(session.token, logout),
    [session, logout],
  );
  const [route, setRoute] = useState<Route>(readRoute);
  const [tools, setTools] = useState<Tool[]>();
  const [manifest, setManifest] = useState<UiManifest>();
  const [approvalRows, setApprovalRows] = useState<Run[]>([]);
  const [selected, setSelected] = useState<{ id: string; action: string }>();
  const [runnerSelection, setRunnerSelection] = useState<{
    id: string;
    action: string;
  }>();
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [runsVersion, setRunsVersion] = useState(0);
  const [contract, setContract] = useState<Contract>();
  const [runnerContract, setRunnerContract] = useState<Contract>();
  const [draft, setDraft] = useState<Draft>({});
  const [dryRun, setDryRun] = useState(false);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [palette, setPalette] = useState(false);
  const [inspectorPreferences, setInspectorPreferences] = useState<
    Partial<Record<Page, boolean>>
  >({});
  const [logRevision, setLogRevision] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<Json>();
  const [health, setHealth] = useState<boolean>();
  const notify = useCallback((message: string) => setToast(message), []);
  function changeLanguage() {
    setToast("");
    toggleLocale();
  }
  const refreshRuns = useCallback(
    () => setRunsVersion((number) => number + 1),
    [],
  );

  useEffect(() => {
    const onPop = () => setRoute(readRoute());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 2400);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const controller = new AbortController();
    const check = () => {
      void fetch("/health", { signal: controller.signal, cache: "no-store" })
        .then((response) => setHealth(response.ok))
        .catch(() => {
          if (!controller.signal.aborted) setHealth(false);
        });
    };
    check();
    const timer = setInterval(check, 15000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void api
      .catalog(undefined, controller.signal)
      .then(setTools)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(error));
      });
    return () => controller.abort();
  }, [api]);
  useEffect(() => {
    const controller = new AbortController();
    const check = () => {
      void api
        .runs({ status: "pending_approval", limit: 100 }, controller.signal)
        .then(setApprovalRows)
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setError(errorMessage(error));
        });
    };
    check();
    const timer = setInterval(check, 5000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api, runsVersion]);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      void api
        .manifest(controller.signal)
        .then(setManifest)
        .catch((failure: unknown) => {
          if (!controller.signal.aborted) setError(errorMessage(failure));
        });
    };
    load();
    const timer = setInterval(load, 20 * 60 * 1000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api]);
  const refreshWorkspace = useCallback(async () => {
    const [nextManifest, nextTools] = await Promise.all([
      api.manifest(),
      api.catalog(),
    ]);
    setManifest(nextManifest);
    setTools(nextTools);
    setCatalogVersion((version) => version + 1);
  }, [api]);
  const go = useCallback((path: string) => {
    if (path !== location.pathname) history.pushState({}, "", path);
    setRoute(readRoute());
    setNavOpen(false);
    setError("");
    setConfirmation(undefined);
  }, []);
  const openTool = (tool: Tool, action?: string) =>
    go(toolPath(tool.id, action ?? tool.actions[0]?.id));
  const pages = findSlots(manifest, "page");
  const businessPlugins = new Set(
    pages
      .filter(({ plugin }) => !plugin.builtin && plugin.ui.mode !== "none")
      .map(({ plugin }) => plugin.id),
  );
  const homeTools = manifest
    ? tools?.filter((tool) => !businessPlugins.has(tool.id))
    : undefined;
  const homeTool =
    homeTools?.find(
      (item) =>
        item.status === "loaded" &&
        item.actions.some((candidate) => candidate.risk === "read"),
    ) ??
    homeTools?.find((item) => item.status === "loaded" && item.actions.length);
  const page: Exclude<Page, "home"> =
    route.page === "home" ? (homeTool ? "runner" : "catalog") : route.page;
  const tool =
    route.page === "home"
      ? homeTool
      : tools?.find((item) => item.id === route.tool);
  const action =
    tool?.actions.find((item) => item.id === route.action) ??
    (!route.action
      ? ((route.page === "home"
          ? tool?.actions.find((item) => item.risk === "read")
          : undefined) ?? tool?.actions[0])
      : undefined);
  const runnerAction = page === "runner" ? action?.fqn : undefined;
  const showRunChrome = page === "runs" || !!runnerAction;
  const inspector =
    showRunChrome && (inspectorPreferences[page] ?? window.innerWidth >= 1024);
  const setInspector = (open: boolean) =>
    setInspectorPreferences((settings) => ({ ...settings, [page]: open }));
  const activeApproval =
    approvalRows.find((run) => run.run_id === selected?.id) ?? approvalRows[0];
  const inspected =
    page === "runner"
      ? runnerSelection?.action === runnerAction
        ? runnerSelection
        : undefined
      : page === "approvals"
        ? activeApproval && {
            id: activeApproval.run_id,
            action: activeApproval.action,
          }
        : page === "runs"
          ? selected
          : undefined;
  const inspectedId =
    page === "runs" ? (route.run ?? inspected?.id) : inspected?.id;
  const active = useRun(api, inspectedId, refreshRuns);
  const activeRun =
    active?.run ?? (page === "approvals" ? activeApproval : undefined);
  const contractFqn =
    page === "runner"
      ? runnerAction
      : route.run
        ? activeRun?.action
        : inspected?.action;
  const activeContract = contract?.fqn === contractFqn ? contract : undefined;
  const composing =
    runnerContract?.fqn === runnerAction ? runnerContract : undefined;
  const currentInput = composing ? asInput(composing, draft) : undefined;

  useEffect(() => {
    if (page === "runner" || !contractFqn) return;
    const controller = new AbortController();
    void api
      .contract(contractFqn, controller.signal)
      .then(setContract)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(error));
      });
    return () => controller.abort();
  }, [api, contractFqn, catalogVersion, page]);
  useEffect(() => {
    if (!runnerAction) return;
    const controller = new AbortController();
    setFormErrors({});
    void api
      .contract(runnerAction, controller.signal)
      .then((value) => {
        setRunnerContract(value);
        setDraft(asDraft(value));
        setDryRun(value.supports_dry_run === true && value.risk !== "read");
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(error));
      });
    void api
      .runs({ action: runnerAction, limit: 1 }, controller.signal)
      .then((rows) => {
        const newest = rows[0];
        if (newest)
          setRunnerSelection((current) =>
            current?.action === runnerAction
              ? current
              : { id: newest.run_id, action: newest.action },
          );
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(error));
      });
    return () => controller.abort();
  }, [api, runnerAction, catalogVersion]);

  async function reload() {
    if (reloading) return;
    setReloading(true);
    setError("");
    try {
      await api.reload();
      await refreshWorkspace();
      notify("工具目录已刷新");
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setReloading(false);
    }
  }
  function selectRun(run: Run) {
    setSelected({ id: run.run_id, action: run.action });
    setLogRevision((revision) => revision + 1);
    if (page === "runs") go(`/runs/${run.run_id}`);
  }
  async function decide(run: Run, action: "approve" | "reject") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await api.decide(run.run_id, action);
      setApprovalRows((rows) =>
        rows.filter((row) => row.run_id !== run.run_id),
      );
      selectRun(updated);
      refreshRuns();
      notify(action === "approve" ? "已批准执行" : "已拒绝请求");
      if (action === "approve") go("/runs");
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  const canRun =
    !!composing &&
    composing.status === "loaded" &&
    composing.execution_type !== "http" &&
    !busy;
  async function invoke(input: Json, confirmed = false) {
    if (!canRun || !composing) return;
    setBusy(true);
    setError("");
    try {
      const run = await api.invoke(
        composing.fqn,
        input,
        dryRun,
        undefined,
        confirmed,
      );
      setRunnerSelection({ id: run.run_id, action: run.action });
      setLogRevision((revision) => revision + 1);
      refreshRuns();
      if (run.status === "pending_approval") {
        setApprovalRows((rows) =>
          rows.some((item) => item.run_id === run.run_id)
            ? rows
            : [run, ...rows],
        );
        notify("已加入审批队列");
      } else notify("已提交运行");
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canRun || !currentInput || !composing) return;
    setFormErrors(currentInput.errors);
    if (Object.keys(currentInput.errors).length) return;
    if (composing.risk === "confirm" && !dryRun)
      setConfirmation(currentInput.input);
    else void invoke(currentInput.input);
  }

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (event.isComposing || !(event.metaKey || event.ctrlKey)) return;
      if (
        event.key.toLowerCase() === "k" &&
        !document.querySelector("dialog[open]")
      ) {
        event.preventDefault();
        setPalette(true);
      } else if (
        event.key === "Enter" &&
        page === "runner" &&
        !document.querySelector("dialog[open]")
      ) {
        event.preventDefault();
        document.querySelector<HTMLFormElement>("#run-action")?.requestSubmit();
      }
    }
    window.addEventListener("keydown", shortcuts);
    return () => window.removeEventListener("keydown", shortcuts);
  }, [page]);

  const { installed, system } = workspaceNavigation(manifest, tools, locale, t);
  const packTerms = (text: string, toolId: string) =>
    localizePack(
      locale,
      text,
      manifest?.packs.find((pack) => pack.plugins.includes(toolId)),
      manifest?.plugins.find((plugin) => plugin.id === toolId),
    );
  const languageLabel = locale === "en" ? "Switch to Chinese" : t("切换为英文");
  const actionLabel =
    action && tool ? packTerms(action.name, tool.id) : undefined;
  const submitLabel = busy
    ? t("提交中…")
    : dryRun
      ? t("试跑预演")
      : composing?.risk === "confirm"
        ? t("申请执行（需确认）")
        : [t("执行"), actionLabel].filter(Boolean).join(" · ");
  const extensionPage = pages.find(({ slot }) => slot.route === route.path);
  const extensionTool =
    extensionPage &&
    tools?.find(
      (item) =>
        item.id === extensionPage.plugin.id &&
        item.status === "loaded" &&
        item.actions.length > 0,
    );
  const pluginRoute = (id: string) =>
    pages.find(
      ({ plugin, slot }) => plugin.id === id && isLocalRoute(slot.route),
    )?.slot.route;
  const slotMount = (entry: Contribution, payload?: unknown) => (
    <SlotMount
      key={`${entry.plugin.id}/${entry.slot.id}`}
      contribution={entry}
      api={api}
      navigate={go}
      notify={notify}
      onInvoke={refreshRuns}
      sessionMode={session.mode}
      theme={theme}
      payload={payload}
    />
  );
  const commands: Command[] = [
    ...findSlots(manifest, "command").flatMap(({ slot, plugin }) => {
      const path = slot.route;
      const remote = plugin.ui.mode === "link" && extensionUrl(plugin.ui.url);
      if (isLocalRoute(path))
        return [
          {
            label: plugin.builtin
              ? t(slot.label)
              : packTerms(slot.label, plugin.id),
            kind: t("视图"),
            execute: () => go(path),
          },
        ];
      if (remote)
        return [
          {
            label: packTerms(slot.label, plugin.id),
            kind: t("插件"),
            execute: () => window.open(remote, "_blank", "noopener,noreferrer"),
          },
        ];
      return [];
    }),
    ...(tools ?? [])
      .filter((tool) => !businessPlugins.has(tool.id))
      .flatMap((tool) =>
        tool.actions.map((item) => ({
          label: `${packTerms(item.name, tool.id)} · ${item.fqn}`,
          kind: item.risk,
          execute: () => openTool(tool, item.id),
        })),
      ),
    {
      label: t("刷新目录"),
      kind: t("命令"),
      execute: () => void reload(),
    },
    {
      label: t("切换深浅主题"),
      kind: t("命令"),
      execute: toggleTheme,
    },
  ];
  commands.push({
    label: languageLabel,
    kind: t("命令"),
    execute: changeLanguage,
  });
  const pageHref =
    page === "catalog" || page === "runner" ? "/capabilities" : `/${page}`;
  const pageName = extensionPage
    ? packTerms(extensionPage.slot.label, extensionPage.plugin.id)
    : (system.find((item) => item.href === pageHref)?.label ?? t("工作台"));
  function navRow(item: (typeof system)[number]) {
    const Icon =
      item.icon && Object.hasOwn(navigationIcons, item.icon)
        ? navigationIcons[item.icon as keyof typeof navigationIcons]
        : Box;
    const active =
      !item.external &&
      (item.tool
        ? page === "runner" && item.tool === tool?.id
        : item.href === "/capabilities"
          ? page === "catalog"
          : location.pathname === item.href);
    return (
      <a
        href={item.href}
        key={item.id}
        className="nav-row"
        aria-label={item.label}
        aria-current={active ? "page" : undefined}
        target={item.external ? "_blank" : undefined}
        rel={item.external ? "noreferrer" : undefined}
        onClick={(event) => {
          if (
            item.external ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          go(item.href);
        }}
      >
        <Icon size={15} /> <span>{item.label}</span>
        {item.href === "/capabilities" && tools && (
          <span className="nav-count">{tools.length}</span>
        )}
        {item.href === "/approvals" && approvalRows.length > 0 && (
          <span className="nav-count pending">{approvalRows.length}</span>
        )}
      </a>
    );
  }
  const renderResult = (run: Run | undefined) => {
    const replacement =
      run?.result &&
      findSlots(manifest, "result.renderer").find(
        ({ slot }) => slot.id === run.action,
      );
    const schema = (page === "runner" ? composing : activeContract)
      ?.output_schema;
    return replacement ? (
      <>
        {slotMount(replacement, run)}
        <details className="lm-card capability-skills">
          <summary>{t("完整结果 JSON")}</summary>
          <ResultJson result={run.result} />
        </details>
      </>
    ) : (
      <ResultView
        run={run}
        schema={schema}
        localize={(text) => (run ? packTerms(text, run.tool_id) : text)}
      />
    );
  };
  return (
    <div className="workspace">
      {navOpen && (
        <button
          type="button"
          className="mobile-scrim"
          aria-label={t("关闭导航菜单")}
          onClick={() => setNavOpen(false)}
        />
      )}
      <aside
        className={`sidebar ${navOpen ? "sidebar-open" : ""}`}
        aria-label={t("工作区导航")}
      >
        <div className="brand">
          <a
            href="/"
            className="brand-link"
            onClick={(event) => {
              event.preventDefault();
              go("/");
            }}
          >
            <span className="brand-mark">
              <Box size={13} strokeWidth={2} />
            </span>{" "}
            {manifest?.profile.title ?? "Loom"}
          </a>
          <span
            className="node-state"
            title={
              health === true
                ? t("控制面在线")
                : health === false
                  ? t("控制面不可用")
                  : t("检查中")
            }
          >
            <span
              className={`dot ${health === true ? "online" : health === false ? "offline" : ""}`}
            />
            {t(session.mode === "mock" ? "本地演示" : "控制面")}
          </span>
        </div>
        <button
          className="sidebar-search"
          type="button"
          onClick={() => {
            setNavOpen(false);
            setPalette(true);
          }}
        >
          <Search size={14} /> <span>{t("搜索或执行")}</span>
          <kbd>{mod}K</kbd>
        </button>
        <div className="sidebar-scroll">
          {!!installed.length && (
            <div
              className="installed-nav"
              role="group"
              aria-label={t("已安装插件")}
            >
              {installed.map((group) => (
                <nav key={group.key} aria-label={group.label}>
                  <h2 className="eyebrow">{group.label}</h2>
                  {group.items.map(navRow)}
                </nav>
              ))}
            </div>
          )}
          <nav className="system-nav" aria-label={t("工作台系统")}>
            <h2 className="eyebrow">{t("工作台系统")}</h2>
            {system.map(navRow)}
          </nav>
        </div>
        <footer className="sidebar-footer">
          <span className="user">
            <span className="user-mark">H</span> {t("管理员")}
          </span>
          <button
            className="icon-button locale-toggle"
            type="button"
            title={languageLabel}
            aria-label={languageLabel}
            onClick={changeLanguage}
          >
            {locale === "en" ? "中" : "EN"}
          </button>
          <button
            className="icon-button"
            type="button"
            title={t("切换深浅主题")}
            aria-label={t("切换深浅主题")}
            onClick={toggleTheme}
          >
            {theme === "dark" ? <Sun /> : <Moon />}
          </button>
          <button
            className="icon-button"
            type="button"
            title={t("退出或更换 Token")}
            aria-label={t("退出或更换 Token")}
            onClick={logout}
          >
            <KeyRound />
          </button>
        </footer>
      </aside>

      <div className="workbench">
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="icon-button mobile-nav"
              type="button"
              aria-label={t("打开导航菜单")}
              onClick={() => setNavOpen(!navOpen)}
            >
              <Menu />
            </button>
            <button
              type="button"
              className="crumb-button"
              onClick={() =>
                go(page === "runner" ? "/capabilities" : location.pathname)
              }
            >
              {pageName}
            </button>
            {page === "runner" && tool && (
              <>
                <ChevronRight aria-hidden="true" />
                <span className="crumb-tool mono">
                  {packTerms(tool.name, tool.id)}
                </span>
              </>
            )}
            {page === "runner" && action && (
              <>
                <ChevronRight aria-hidden="true" />
                <strong className="mono">{actionLabel}</strong>
              </>
            )}
          </div>
          <div className="top-actions">
            {extensionTool && (
              <button
                className="lm-btn lm-btn-sm"
                type="button"
                onClick={() => go(toolPath(extensionTool.id))}
              >
                {t("能力")} · {extensionTool.actions.length}
              </button>
            )}
            {findSlots(manifest, "topbar.widget").map((entry) =>
              slotMount(entry),
            )}
            <span className="environment tag">
              <CircleDot size={11} />{" "}
              {t(session.mode === "mock" ? "离线演示" : "控制面")}
            </span>
            <button
              className="icon-button"
              type="button"
              disabled={reloading}
              title={t("刷新工具目录")}
              aria-label={t("刷新工具目录")}
              onClick={() => void reload()}
            >
              <RotateCw className={reloading ? "animate-spin" : ""} />
            </button>
            {showRunChrome && (
              <button
                className="icon-button"
                type="button"
                aria-pressed={inspector}
                title={t("切换检查器")}
                aria-label={t("切换检查器")}
                onClick={() => setInspector(!inspector)}
              >
                <PanelRight />
              </button>
            )}
          </div>
        </header>
        <div className={`work-area ${inspector ? "has-inspector" : ""}`}>
          <div className="stage-col">
            <main
              className={
                page === "extension" && extensionPage?.slot.layout === "full"
                  ? "stage stage--full"
                  : "stage"
              }
              id="content"
            >
              {error && (
                <div className="notice error" role="alert">
                  {t(error)}
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t("关闭提示")}
                    onClick={() => setError("")}
                  >
                    <X />
                  </button>
                </div>
              )}
              {manifest?.error && (
                <p className="notice error" role="alert">
                  {manifest.error}
                </p>
              )}
              {page === "plugins" ? (
                <PluginsView
                  api={api}
                  revision={manifest?.revision ?? ""}
                  refresh={refreshWorkspace}
                  notify={notify}
                />
              ) : page === "extension" ? (
                extensionPage ? (
                  slotMount(extensionPage)
                ) : (
                  <div className="empty">
                    {t(manifest ? "此页面未启用" : "正在读取插件…")}
                    {manifest && (
                      <button
                        type="button"
                        className="button"
                        onClick={() => go("/plugins")}
                      >
                        {t("打开插件管理")}
                      </button>
                    )}
                  </div>
                )
              ) : !tools ? (
                <div className="empty">{t("正在读取工具目录…")}</div>
              ) : page === "catalog" ? (
                <Catalog
                  all={tools}
                  onOpen={openTool}
                  onManage={() => go("/plugins")}
                  onOpenPlugin={(id) => {
                    const path = pluginRoute(id);
                    if (path) go(path);
                  }}
                  hasPluginPage={(id) => Boolean(pluginRoute(id))}
                  onSkills={(id) => go(toolPath(id))}
                  localize={packTerms}
                />
              ) : page === "runs" ? (
                <>
                  <Runs
                    api={api}
                    tools={tools}
                    version={runsVersion}
                    selected={inspectedId}
                    liveRun={activeRun}
                    onSelect={selectRun}
                    localize={packTerms}
                  />
                  {active?.run && (
                    <div className="history-result">
                      {renderResult(active.run)}
                    </div>
                  )}
                </>
              ) : page === "approvals" ? (
                <Approvals
                  runs={approvalRows}
                  current={activeApproval?.run_id}
                  busy={busy}
                  onSelect={selectRun}
                  onDecide={(run, decision) => void decide(run, decision)}
                />
              ) : !tool || !action ? (
                <div className="empty">
                  <Box />
                  {t("找不到此工具或动作")}
                  <button
                    className="button"
                    type="button"
                    onClick={() => go("/capabilities")}
                  >
                    {t("返回能力目录")}
                  </button>
                </div>
              ) : (
                <form id="run-action" onSubmit={submit} noValidate>
                  {tool.actions.length > 1 && (
                    <div className="action-tabs" aria-label={t("动作")}>
                      {tool.actions.map((item) => (
                        <button
                          type="button"
                          aria-pressed={action.id === item.id}
                          onClick={() => openTool(tool, item.id)}
                          key={item.id}
                        >
                          {packTerms(item.name, tool.id)}
                          <Badge value={item.risk} />
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="view-head lm-page-head">
                    <div>
                      <h1>
                        {actionLabel} <Badge value={action.risk} />
                        {tool.version && <Tag>v{tool.version}</Tag>}
                      </h1>
                      <p>{packTerms(action.description, tool.id)}</p>
                    </div>
                    {pluginRoute(tool.id) && (
                      <button
                        type="button"
                        className="lm-btn lm-btn-sm"
                        onClick={() => go(pluginRoute(tool.id)!)}
                      >
                        {t("打开插件页面")} ↗
                      </button>
                    )}
                  </div>
                  {composing ? (
                    <>
                      <Skills
                        skills={composing.skills}
                        expanded={!route.action || undefined}
                      />
                      {composing.status !== "loaded" ? (
                        <p className="notice">{t("工具已停用")}</p>
                      ) : composing.execution_type === "http" ? (
                        <p className="notice">
                          {t("当前运行器未启用 HTTP 动作")}
                        </p>
                      ) : null}
                      <SchemaForm
                        contract={composing}
                        localize={(text) => packTerms(text, tool.id)}
                        submit={
                          <button
                            className="primary run-button"
                            type="submit"
                            disabled={!canRun}
                          >
                            <Play size={13} />
                            <span>{submitLabel}</span>
                            <kbd>{isMac ? "⌘↵" : "Ctrl+Enter"}</kbd>
                          </button>
                        }
                        draft={draft}
                        dryRun={dryRun}
                        errors={formErrors}
                        onDryRun={setDryRun}
                        onChange={(key, value) =>
                          setDraft({ ...draft, [key]: value })
                        }
                        onPreset={(input) => {
                          setDraft(asDraft(composing, input));
                          setFormErrors({});
                        }}
                      />
                      {renderResult(activeRun)}
                    </>
                  ) : (
                    <div className="empty">{t("正在读取动作契约…")}</div>
                  )}
                </form>
              )}
            </main>
            {showRunChrome && (
              <LogDrawer
                key={page}
                expandRevision={logRevision}
                run={activeRun}
                logs={active?.logs ?? []}
                streaming={active?.signal}
                error={active?.error}
                onNotice={notify}
              />
            )}
          </div>
          {inspector && (
            <>
              <button
                type="button"
                className="inspector-scrim"
                aria-label={t("关闭检查器")}
                onClick={() => setInspector(false)}
              />
              <Inspector
                run={activeRun}
                contract={page === "runner" ? composing : activeContract}
                input={currentInput?.input}
                dryRun={
                  page === "runner" ? dryRun : (activeRun?.dry_run ?? false)
                }
                onClose={() => setInspector(false)}
                onNotice={notify}
                extensions={findSlots(manifest, "inspector.section").map(
                  (entry) => slotMount(entry, activeRun ?? composing),
                )}
              />
            </>
          )}
        </div>
      </div>
      {palette && (
        <CommandPalette commands={commands} onClose={() => setPalette(false)} />
      )}
      {confirmation && (
        <ConfirmDialog
          title={t("确认提交高风险动作")}
          details={t("请核对参数。确认后立即执行。")}
          input={publicInput(confirmation, composing?.input_schema)}
          onClose={() => setConfirmation(undefined)}
          onConfirm={() => {
            setConfirmation(undefined);
            void invoke(confirmation, true);
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {t(toast)}
        </div>
      )}
    </div>
  );
}
