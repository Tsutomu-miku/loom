import {
  Box,
  ChevronRight,
  CircleDot,
  History,
  KeyRound,
  Menu,
  Moon,
  PanelRight,
  Play,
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
import type { Contract, Json, Run, Session, Tool } from "./api";
import { useRun } from "./data";
import { asDraft, asInput, publicInput, SchemaForm } from "./forms";
import type { Draft } from "./forms";
import { Badge, Inspector, LogDrawer, ResultView, Tag } from "./panels";
import { Approvals, Catalog, Runs } from "./views";
import { CommandPalette, ConfirmDialog } from "./dialogs";
import type { Command } from "./dialogs";

type Page = "home" | "catalog" | "runner" | "runs" | "approvals";
type Route = { page: Page; tool?: string; action?: string };
type Theme = "dark" | "light";
const appThemeKey = "nas-hub:theme";
const isMac = /Mac|iPhone|iPad/i.test(navigator.platform);
const mod = isMac ? "⌘" : "Ctrl+";

function readRoute(): Route {
  const [, page, tool, action] = location.pathname.split("/");
  if (page === "runs" || page === "approvals") return { page };
  if (page === "capabilities")
    return tool ? { page: "runner", tool, action } : { page: "catalog" };
  return { page: "home" };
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
  const api = useMemo(
    () => createApi(session.token, logout),
    [session, logout],
  );
  const [route, setRoute] = useState<Route>(readRoute);
  const [tools, setTools] = useState<Tool[]>();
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
  const [inspector, setInspector] = useState(() => window.innerWidth >= 1024);
  const [navOpen, setNavOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<Json>();
  const [health, setHealth] = useState<boolean>();
  const notify = useCallback((message: string) => setToast(message), []);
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
  }, [api, catalogVersion]);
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
  function go(path: string) {
    if (path !== location.pathname) history.pushState({}, "", path);
    setRoute(readRoute());
    setNavOpen(false);
    setError("");
    setConfirmation(undefined);
  }
  const toolPath = (tool: string, action?: string) =>
    `/capabilities/${tool}${action ? `/${action}` : ""}`;
  const openTool = (tool: Tool, action?: string) =>
    go(toolPath(tool.id, action ?? tool.actions[0]?.id));
  const homeTool =
    tools?.find(
      (item) =>
        item.status === "loaded" &&
        item.actions.some((candidate) => candidate.risk === "read"),
    ) ?? tools?.find((item) => item.status === "loaded" && item.actions.length);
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
        : selected;
  const active = useRun(api, inspected?.id, refreshRuns);
  const activeRun =
    active?.run ?? (page === "approvals" ? activeApproval : undefined);
  const contractFqn = page === "runner" ? runnerAction : inspected?.action;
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
      setCatalogVersion((number) => number + 1);
      notify("工具目录已刷新");
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setReloading(false);
    }
  }
  function selectRun(run: Run) {
    setSelected({ id: run.run_id, action: run.action });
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
    composing.execution_type === "command" &&
    !busy;
  async function invoke(input: Json) {
    if (!canRun || !composing) return;
    setBusy(true);
    setError("");
    try {
      const run = await api.invoke(composing.fqn, input, dryRun);
      setRunnerSelection({ id: run.run_id, action: run.action });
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

  const commands: Command[] = [
    {
      label: "打开能力目录 · Capabilities",
      kind: "视图",
      execute: () => go("/capabilities"),
    },
    { label: "打开运行历史 · Runs", kind: "视图", execute: () => go("/runs") },
    {
      label: "打开审批队列 · Approvals",
      kind: "视图",
      execute: () => go("/approvals"),
    },
    ...(tools ?? []).flatMap((tool) =>
      tool.actions.map((item) => ({
        label: `${item.name} · ${item.fqn}`,
        kind: item.risk,
        execute: () => openTool(tool, item.id),
      })),
    ),
    {
      label: "刷新目录 · Reload Catalog",
      kind: "命令",
      execute: () => void reload(),
    },
    {
      label: "切换深浅主题 · Toggle Theme",
      kind: "命令",
      execute: toggleTheme,
    },
  ];
  const navigation = [
    {
      name: "Capabilities",
      label: "能力目录",
      path: "/capabilities",
      icon: Box,
      active: page === "catalog" || page === "runner",
    },
    {
      name: "Runs",
      label: "运行历史",
      path: "/runs",
      icon: History,
      active: page === "runs",
    },
    {
      name: "Approvals",
      label: "审批队列",
      path: "/approvals",
      icon: ShieldCheck,
      active: page === "approvals",
    },
  ];
  const pageName =
    page === "runs"
      ? "Runs"
      : page === "approvals"
        ? "Approvals"
        : "Capabilities";
  return (
    <div className="workspace">
      {navOpen && (
        <button
          type="button"
          className="mobile-scrim"
          aria-label="关闭导航菜单"
          onClick={() => setNavOpen(false)}
        />
      )}
      <aside
        className={`sidebar ${navOpen ? "sidebar-open" : ""}`}
        aria-label="工作区导航"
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
            nas-hub
          </a>
          <span
            className="node-state"
            title={
              health === true
                ? "控制面在线"
                : health === false
                  ? "控制面不可用"
                  : "检查中"
            }
          >
            <span
              className={`dot ${health === true ? "online" : health === false ? "offline" : ""}`}
            />
            {session.mode === "mock" ? "Local Demo" : "Control Plane"}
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
          <Search size={14} /> <span>搜索或执行</span>
          <kbd>{mod}K</kbd>
        </button>
        <div className="sidebar-scroll">
          <nav aria-label="主要视图">
            <h2 className="eyebrow">Workspace</h2>
            {navigation.map(({ name, label, path, icon: Icon, active }) => (
              <a
                href={path}
                key={path}
                aria-label={label}
                aria-current={active ? "page" : undefined}
                className="nav-row"
                onClick={(event) => {
                  event.preventDefault();
                  go(path);
                }}
              >
                <Icon size={15} /> <span>{name}</span>
                {path === "/capabilities" && tools && (
                  <span className="nav-count">{tools.length}</span>
                )}
                {path === "/approvals" && approvalRows.length > 0 && (
                  <span className="nav-count pending">
                    {approvalRows.length}
                  </span>
                )}
              </a>
            ))}
          </nav>
          <nav aria-label="托管工具">
            <h2 className="eyebrow">Hosted Tools</h2>
            {(tools ?? []).map((item) => (
              <button
                className="nav-row"
                type="button"
                key={item.id}
                disabled={!item.actions.length}
                onClick={() => openTool(item)}
                aria-current={
                  page === "runner" && item.id === tool?.id ? "page" : undefined
                }
                title={item.name}
              >
                <span
                  className={`dot ${item.status === "loaded" ? "online" : item.status === "invalid" ? "offline" : ""}`}
                />
                <span className="mono">{item.id}</span>
              </button>
            ))}
          </nav>
        </div>
        <footer className="sidebar-footer">
          <span className="user">
            <span className="user-mark">H</span> Human Admin
          </span>
          <button
            className="icon-button"
            type="button"
            title="切换深浅主题"
            aria-label="切换深浅主题"
            onClick={toggleTheme}
          >
            {theme === "dark" ? <Sun /> : <Moon />}
          </button>
          <button
            className="icon-button"
            type="button"
            title="退出或更换 Token"
            aria-label="退出或更换 Token"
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
              aria-label="打开导航菜单"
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
                <span className="crumb-tool mono">{tool.id}</span>
              </>
            )}
            {page === "runner" && action && (
              <>
                <ChevronRight aria-hidden="true" />
                <strong className="mono">{action.id}</strong>
              </>
            )}
          </div>
          <div className="top-actions">
            {session.mode === "mock" && (
              <span className="environment tag">
                <CircleDot size={11} /> Offline Mock
              </span>
            )}
            <button
              className="icon-button top-search"
              type="button"
              aria-label="打开命令面板"
              title="打开命令面板"
              onClick={() => setPalette(true)}
            >
              <Search />
            </button>
            <button
              className="icon-button"
              type="button"
              disabled={reloading}
              title="刷新工具目录"
              aria-label="刷新工具目录"
              onClick={() => void reload()}
            >
              <RotateCw className={reloading ? "animate-spin" : ""} />
            </button>
            <button
              className="icon-button"
              type="button"
              aria-pressed={inspector}
              title="切换检查器"
              aria-label="切换检查器"
              onClick={() => setInspector(!inspector)}
            >
              <PanelRight />
            </button>
            {page === "runner" && (
              <button
                className="primary run-button"
                type="submit"
                disabled={!canRun}
                form="run-action"
              >
                <Play size={13} />{" "}
                <span>{busy ? "提交中…" : "Run Action"}</span>
                <kbd>{isMac ? "⌘↵" : "Ctrl+Enter"}</kbd>
              </button>
            )}
          </div>
        </header>
        <div className={`work-area ${inspector ? "has-inspector" : ""}`}>
          <div className="stage-col">
            <main className="stage" id="content">
              {error && (
                <div className="notice error" role="alert">
                  {error}
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="关闭提示"
                    onClick={() => setError("")}
                  >
                    <X />
                  </button>
                </div>
              )}
              {!tools ? (
                <div className="empty">正在读取工具目录…</div>
              ) : page === "catalog" ? (
                <Catalog
                  api={api}
                  all={tools}
                  version={catalogVersion}
                  onOpen={openTool}
                />
              ) : page === "runs" ? (
                <>
                  <Runs
                    api={api}
                    tools={tools}
                    version={runsVersion}
                    selected={selected?.id}
                    onSelect={selectRun}
                  />
                  {active?.run && (
                    <div className="history-result">
                      <ResultView run={active.run} />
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
                  找不到此工具或动作
                  <button
                    className="button"
                    type="button"
                    onClick={() => go("/capabilities")}
                  >
                    返回能力目录
                  </button>
                </div>
              ) : (
                <form id="run-action" onSubmit={submit} noValidate>
                  {tool.actions.length > 1 && (
                    <div className="action-tabs" aria-label="动作">
                      {tool.actions.map((item) => (
                        <button
                          type="button"
                          aria-pressed={action.id === item.id}
                          onClick={() => openTool(tool, item.id)}
                          key={item.id}
                        >
                          {item.name}
                          <Badge value={item.risk} />
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="view-head">
                    <h1>
                      {action.name} <Badge value={action.risk} />
                      {tool.version && <Tag>v{tool.version}</Tag>}
                    </h1>
                    <p>{action.description}</p>
                  </div>
                  {composing ? (
                    <>
                      {composing.status !== "loaded" ? (
                        <p className="notice">工具已停用</p>
                      ) : composing.execution_type !== "command" ? (
                        <p className="notice">此版本支持命令型动作执行</p>
                      ) : null}
                      <SchemaForm
                        contract={composing}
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
                      <ResultView run={activeRun} />
                    </>
                  ) : (
                    <div className="empty">正在读取动作契约…</div>
                  )}
                </form>
              )}
            </main>
            <LogDrawer
              run={activeRun}
              logs={active?.logs ?? []}
              streaming={active?.signal}
              error={active?.error}
              onNotice={notify}
            />
          </div>
          {inspector && (
            <>
              <button
                type="button"
                className="inspector-scrim"
                aria-label="关闭检查器"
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
          title="确认提交高风险动作"
          details="请核对参数。该动作须经管理员审批后执行。"
          input={publicInput(confirmation, composing?.input_schema)}
          onClose={() => setConfirmation(undefined)}
          onConfirm={() => {
            setConfirmation(undefined);
            void invoke(confirmation);
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
