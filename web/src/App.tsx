import { Button } from "./ui/controls";
import { Overview } from "./overview";
import { quickFind } from "./quick-find";
import type { Feedback } from "./slots";
import {
  ArrowUpRight,
  Activity,
  Bell,
  Bot,
  Box,
  Brain,
  ChevronRight,
  CircleDot,
  Clock,
  Cpu,
  CreditCard,
  Folder,
  Globe,
  History,
  Home,
  KeyRound,
  LayoutDashboard,
  ListTodo,
  Menu,
  PanelLeft,
  MessageSquare,
  Moon,
  PanelRight,
  Pin,
  PinOff,
  Play,
  Plug,
  Puzzle,
  Radio,
  RotateCw,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FormEvent } from "react";
import { AuthGate, storeToken } from "./auth";
import { maintainProxySession, revokeProxySession } from "./gateway-session";
import { LoomBrand } from "./brand";
import { createApi, errorMessage } from "./api";
import type {
  Contract,
  Device,
  Json,
  Run,
  Session,
  Tool,
  UiManifest,
} from "./api";
import { PluginsView } from "./plugins-view";
import { extensionUrl, findSlots, isLocalRoute, SlotMount } from "./slots";
import type { Contribution } from "./slots";
import { localizePack, useLocale } from "./locale";
import {
  groupCollapsed,
  loadSidebar,
  nodePath,
  saveSidebar,
  systemGroup,
  toolPath,
  unifiedNavigation,
} from "./workspace-navigation";
import type { NavItem } from "./workspace-navigation";
import { Devices, NodeSelect } from "./nodes-view";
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
import { playPageEntrance } from "./motion";
import { preloadPluginStyles, syncPluginStyles } from "./plugin-styles";
import type { Command } from "./dialogs";

type Page =
  | "overview"
  | "inbox"
  | "home"
  | "settings"
  | "catalog"
  | "runner"
  | "runs"
  | "approvals"
  | "plugins"
  | "nodes"
  | "extension";
type Route = {
  page: Page;
  tool?: string;
  action?: string;
  path?: string;
  run?: string;
  nodeId?: string;
};
type Theme = "dark" | "light";
const navigationIcons = {
  Activity,
  Bell,
  Bot,
  Box,
  Brain,
  Clock,
  Cpu,
  CreditCard,
  Folder,
  Globe,
  History,
  Home,
  LayoutDashboard,
  ListTodo,
  MessageSquare,
  Plug,
  Puzzle,
  Radio,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wrench,
};
const appThemeKey = "nas-hub:theme";
const mobileNavigationQuery = "(max-width: 767px)";
const isMac = /Mac|iPhone|iPad/i.test(navigator.platform);
const mod = isMac ? "Cmd+" : "Ctrl+";

function PageLoading({ label }: { label: string }) {
  return (
    <div className="empty stage-placeholder" role="status">
      <span className="lm-skeleton" aria-hidden="true" />
      {label}
    </div>
  );
}

function readRoute(): Route {
  const [, page, tool, action] = location.pathname.split("/");
  const validNode = (id: string | null | undefined) =>
    id && id !== "local" && /^[a-z][a-z0-9-]{1,48}$/.test(id) ? id : undefined;
  const nodeId = validNode(new URLSearchParams(location.search).get("node"));
  if (page === "n" && validNode(tool))
    return {
      page: "extension",
      nodeId: tool,
      path: location.pathname.slice(3 + tool!.length),
    };
  if (page === "runs")
    return {
      page,
      run: /^run_[a-f0-9-]+$/i.test(tool ?? "") ? tool : undefined,
      nodeId,
    };
  if (page === "overview" || page === "inbox") return { page };
  if (page === "settings") return { page };
  if (page === "plugins") return { page, nodeId };
  if (page === "approvals" || page === "nodes") return { page };
  if (page === "capabilities")
    return tool
      ? { page: "runner", tool, action, nodeId }
      : { page: "catalog", nodeId };
  return page
    ? { page: "extension", path: location.pathname }
    : { page: "home" };
}
type Mode = Theme | "system";
function readTheme(): Mode {
  try {
    const mode = localStorage.getItem(appThemeKey);
    if (mode === "dark" || mode === "light") return mode;
  } catch {
    /* storage unavailable */
  }
  return "system";
}

export default function App() {
  const [session, setSession] = useState<Session>();
  const [mode, setTheme] = useState<Mode>(readTheme);
  const media = useMemo(
    () => window.matchMedia("(prefers-color-scheme: dark)"),
    [],
  );
  const [dark, setDark] = useState(media.matches);
  useLayoutEffect(() => {
    const update = () => setDark(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, [media]);
  const theme = mode === "system" ? (dark ? "dark" : "light") : mode;
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(appThemeKey, mode);
    } catch {
      /* Keep the current theme in memory. */
    }
  }, [theme, mode]);
  const login = useCallback((value: Session) => setSession(value), []);
  useEffect(
    () => (session ? maintainProxySession(session.token) : undefined),
    [session],
  );
  const logout = useCallback(() => {
    if (session) revokeProxySession(session.token);
    storeToken();
    setSession(undefined);
  }, [session]);
  const toggleTheme = useCallback(
    () =>
      setTheme((value) =>
        value === "light" ? "dark" : value === "dark" ? "system" : "light",
      ),
    [],
  );
  return session ? (
    <Workbench
      session={session}
      logout={logout}
      theme={theme}
      mode={mode}
      setTheme={setTheme}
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
  mode,
  setTheme,
}: {
  session: Session;
  logout: () => void;
  theme: Theme;
  toggleTheme: () => void;
  mode: Mode;
  setTheme: (mode: Mode) => void;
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
  const decidedApprovals = useRef(new Set<string>());
  const [nodes, setNodes] = useState<Device[]>([]);
  const [remoteManifests, setRemoteManifests] = useState<
    Awaited<ReturnType<typeof api.nodeManifests>>
  >([]);
  const managementApi = useMemo(
    () => createApi(session.token, logout, route.nodeId),
    [session.token, logout, route.nodeId],
  );
  const [selected, setSelected] = useState<{
    id: string;
    action: string;
    nodeId?: string;
  }>();
  const [runnerSelection, setRunnerSelection] = useState<{
    id: string;
    action: string;
    nodeId?: string;
  }>();
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [runsVersion, setRunsVersion] = useState(0);
  const [contract, setContract] = useState<Contract>();
  const [runnerContract, setRunnerContract] = useState<Contract>();
  const [draft, setDraft] = useState<Draft>({});
  const [dryRun, setDryRun] = useState(false);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [toast, setToast] = useState<Feedback & { message: string }>();
  const [busy, setBusy] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [palette, setPalette] = useState(false);
  const [inspectorPreferences, setInspectorPreferences] = useState<
    Partial<Record<Page, boolean>>
  >({});
  const [logRevision, setLogRevision] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const [mobile, setMobile] = useState(
    () => matchMedia(mobileNavigationQuery).matches,
  );
  const sidebarPanel = useRef<HTMLElement>(null);
  const navToggle = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const stage = useRef<HTMLElement>(null);
  const topbar = useRef<HTMLElement>(null);
  useEffect(() => {
    topbar.current?.toggleAttribute(
      "data-scrolled",
      (stage.current?.scrollTop ?? 0) > 4,
    );
  }, [location.pathname]);
  const [compactNav, setCompactNav] = useState(false);
  const viewKey = JSON.stringify([
    route.page,
    route.path,
    route.nodeId,
    route.tool,
    route.action,
    route.run,
  ]);
  useEffect(() => {
    const query = matchMedia(mobileNavigationQuery);
    function update() {
      setMobile(query.matches);
      if (!query.matches) setNavOpen(false);
    }
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useLayoutEffect(() => {
    if (mobile && navOpen) {
      opened.current = true;
      sidebarPanel.current?.focus({ preventScroll: true });
      function closeOnEscape(event: KeyboardEvent) {
        if (event.key === "Escape") setNavOpen(false);
      }
      window.addEventListener("keydown", closeOnEscape);
      return () => window.removeEventListener("keydown", closeOnEscape);
    }
    if (opened.current && mobile)
      navToggle.current?.focus({ preventScroll: true });
    opened.current = false;
  }, [mobile, navOpen]);
  const [sidebar, setSidebar] = useState(loadSidebar);
  useEffect(() => saveSidebar(sidebar), [sidebar]);
  const [visitedFrames, setVisitedFrames] = useState<string[]>([]);
  const builtinFrames = useRef(new Map<string, HTMLIFrameElement>());
  const syncBuiltinFrame = useCallback(
    (frame: HTMLIFrameElement) => {
      frame.contentWindow?.postMessage(
        {
          type: "loom:builtin-session",
          token: session.token,
          theme,
          locale,
        },
        location.origin,
      );
    },
    [session.token, theme, locale],
  );
  useEffect(() => {
    for (const frame of builtinFrames.current.values()) syncBuiltinFrame(frame);
  }, [syncBuiltinFrame]);
  const [confirmation, setConfirmation] = useState<Json>();
  const [health, setHealth] = useState<boolean>();
  const notify = useCallback(
    (message: string, options: Feedback = {}) =>
      setToast({ tone: "info", ...options, message }),
    [],
  );
  function changeLanguage() {
    setToast(undefined);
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
    if (!toast || toast.tone === "error" || toast.undo) return;
    const timer = setTimeout(() => setToast(undefined), 5000);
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
  const refreshNodes = useCallback(async () => {
    setNodes(await api.nodes());
  }, [api]);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      void api
        .nodes(controller.signal)
        .then(setNodes)
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 5000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api]);
  const onlineNodeIds = nodes
    .filter((node) => node.kind === "remote" && node.status === "online")
    .map((node) => node.id)
    .join(",");
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      void api
        .catalog(undefined, controller.signal)
        .then(setTools)
        .catch(() => {});
    };
    load();
    const timer = onlineNodeIds ? setInterval(load, 5000) : undefined;
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api, onlineNodeIds]);
  const remoteNode = nodes.find((node) => node.id === route.nodeId);
  useEffect(() => {
    if (!onlineNodeIds) return;
    const controller = new AbortController();
    const load = () =>
      void api
        .nodeManifests(controller.signal)
        .then(setRemoteManifests)
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setError(errorMessage(error));
        });
    load();
    const timer = setInterval(load, 5000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api, onlineNodeIds]);
  useEffect(() => {
    const controller = new AbortController();
    const check = () => {
      void api
        .runs({ status: "pending_approval", limit: 100 }, controller.signal)
        .then((rows) => {
          if (!controller.signal.aborted)
            setApprovalRows(
              rows.filter((row) => !decidedApprovals.current.has(row.run_id)),
            );
        })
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
    const [nextManifest, nextTools, nextRemote] = await Promise.all([
      api.manifest(),
      api.catalog(),
      api.nodeManifests(),
    ]);
    setManifest(nextManifest);
    setTools(nextTools);
    setRemoteManifests(nextRemote);
    setCatalogVersion((version) => version + 1);
  }, [api]);
  const [recent, setRecent] = useState<string[]>([]);
  const go = useCallback((path: string) => {
    if (path !== location.pathname + location.search)
      history.pushState({}, "", path);
    setRecent((previous) =>
      [
        location.pathname,
        ...previous.filter((p) => p !== location.pathname),
      ].slice(0, 5),
    );
    setRoute(readRoute());
    setNavOpen(false);
    setError("");
    setConfirmation(undefined);
  }, []);
  const home = manifest ? "/overview" : undefined;
  useEffect(() => {
    if (route.page !== "home" || !home) return;
    history.replaceState(history.state, "", home);
    setRoute(readRoute());
  }, [route.page, home]);
  const changeNode = (id: string) =>
    go(id === "local" ? (home ?? "/") : `/n/${id}`);
  const openTool = (tool: Tool, action?: string) =>
    go(toolPath(tool.id, action ?? tool.actions[0]?.id, tool.node_id));
  const activeManifest = route.nodeId
    ? remoteNode?.status === "online"
      ? remoteManifests.find((node) => node.node_id === route.nodeId)
          ?.ui_manifest
      : undefined
    : manifest;
  const pages = findSlots(activeManifest, "page");
  const businessPlugins = new Set(
    pages
      .filter(({ plugin }) => !plugin.builtin && plugin.ui.mode !== "none")
      .map(({ plugin }) => plugin.id),
  );
  const page: Exclude<Page, "home"> =
    route.page === "home" ? "extension" : route.page;
  const tool = tools?.find(
    (item) =>
      item.id === route.tool &&
      (item.node_id ?? "local") === (route.nodeId ?? "local"),
  );
  const action =
    tool?.actions.find((item) => item.id === route.action) ??
    (!route.action ? tool?.actions[0] : undefined);
  const runnerAction = page === "runner" ? action?.fqn : undefined;
  const runnerNode = tool?.node_id ?? "local";
  const showRunChrome = page === "runs" || !!runnerAction;
  const inspector =
    showRunChrome && (inspectorPreferences[page] ?? window.innerWidth >= 1024);
  const setInspector = (open: boolean) =>
    setInspectorPreferences((settings) => ({ ...settings, [page]: open }));
  // undefined selects once on entry. A removed request requires an explicit new selection.
  const [approvalId, setApprovalId] = useState<string | null>();
  useEffect(() => {
    if (page !== "approvals") setApprovalId(undefined);
    else if (approvalId === undefined) setApprovalId(approvalRows[0]?.run_id);
    else if (
      approvalId &&
      !approvalRows.some((row) => row.run_id === approvalId)
    )
      setApprovalId(null);
  }, [approvalId, approvalRows, page]);
  const activeApproval = approvalRows.find((run) => run.run_id === approvalId);
  const inspected =
    page === "runner"
      ? runnerSelection &&
        runnerSelection.action === runnerAction &&
        (runnerSelection.nodeId ?? "local") === runnerNode
        ? runnerSelection
        : undefined
      : page === "approvals"
        ? activeApproval && {
            id: activeApproval.run_id,
            action: activeApproval.action,
            nodeId: activeApproval.node_id,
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
  const contractNode =
    page === "runner"
      ? runnerNode
      : (activeRun?.node_id ?? inspected?.nodeId ?? "local");
  const activeContract =
    contract?.fqn === contractFqn &&
    (contract?.node_id ?? "local") === contractNode
      ? contract
      : undefined;
  const composing =
    runnerContract?.fqn === runnerAction &&
    (runnerContract?.node_id ?? "local") === runnerNode
      ? runnerContract
      : undefined;
  const currentInput = composing ? asInput(composing, draft) : undefined;

  useEffect(() => {
    if (page === "runner" || !contractFqn) return;
    const controller = new AbortController();
    void api
      .contract(contractFqn, controller.signal, contractNode)
      .then(setContract)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(error));
      });
    return () => controller.abort();
  }, [api, contractFqn, contractNode, catalogVersion, page]);
  useEffect(() => {
    if (!runnerAction) return;
    const controller = new AbortController();
    setFormErrors({});
    void api
      .contract(runnerAction, controller.signal, runnerNode)
      .then((value) => {
        setRunnerContract(value);
        setDraft(asDraft(value));
        setDryRun(value.supports_dry_run === true && value.risk !== "read");
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(error));
      });
    void api
      .runs(
        { action: runnerAction, limit: 1, node_id: runnerNode },
        controller.signal,
      )
      .then((rows) => {
        const newest = rows[0];
        if (newest)
          setRunnerSelection((current) =>
            current?.action === runnerAction &&
            (current.nodeId ?? "local") === runnerNode
              ? current
              : {
                  id: newest.run_id,
                  action: newest.action,
                  nodeId: newest.node_id,
                },
          );
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(error));
      });
    return () => controller.abort();
  }, [api, runnerAction, runnerNode, catalogVersion]);

  async function reload() {
    if (reloading) return;
    setReloading(true);
    setError("");
    try {
      await api.reload();
      await refreshWorkspace();
      notify("工具目录已刷新", { tone: "success" });
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setReloading(false);
    }
  }
  function selectRun(run: Run) {
    setSelected({ id: run.run_id, action: run.action, nodeId: run.node_id });
    setLogRevision((revision) => revision + 1);
    if (page === "runs") go(`/runs/${run.run_id}`);
  }
  async function decide(run: Run, action: "approve" | "reject") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await api.decide(run.run_id, action);
      decidedApprovals.current.add(run.run_id);
      setApprovalRows((rows) =>
        rows.filter((row) => row.run_id !== run.run_id),
      );
      selectRun(updated);
      refreshRuns();
      notify(action === "approve" ? "已批准执行" : "已拒绝请求");
      if (action === "approve") go("/runs/" + updated.run_id);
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
        composing.node_id ?? "local",
      );
      setRunnerSelection({
        id: run.run_id,
        action: run.action,
        nodeId: run.node_id,
      });
      setLogRevision((revision) => revision + 1);
      refreshRuns();
      if (run.status === "pending_approval") {
        setApprovalRows((rows) =>
          rows.some((item) => item.run_id === run.run_id)
            ? rows
            : [run, ...rows],
        );
        notify("已加入审批队列", { tone: "success" });
      } else notify("已提交运行", { tone: "success" });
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

  const onlineManifests = remoteManifests.filter((item) =>
    onlineNodeIds.split(",").includes(item.node_id),
  );
  const { system, installed } = unifiedNavigation(
    manifest,
    onlineManifests,
    tools,
    locale,
    t,
  );
  const packTerms = (text: string, toolId: string) =>
    localizePack(
      locale,
      text,
      activeManifest?.packs.find((pack) => pack.plugins.includes(toolId)),
      activeManifest?.plugins.find((plugin) => plugin.id === toolId),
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
  const awaitsPlugin =
    route.page === "home" ||
    (page === "extension" &&
      (!activeManifest || extensionPage?.plugin.ui.mode === "module"));
  useLayoutEffect(() => {
    if (stage.current && !awaitsPlugin) return playPageEntrance(stage.current);
  }, [viewKey, awaitsPlugin]);
  useEffect(() => {
    if (manifest) syncPluginStyles(manifest, remoteManifests);
  }, [manifest, remoteManifests]);
  useEffect(() => {
    if (!manifest) return;
    const cancel = [
      preloadPluginStyles(manifest),
      ...remoteManifests.map(({ node_id, ui_manifest }) =>
        preloadPluginStyles(ui_manifest, node_id),
      ),
    ];
    return () => cancel.forEach((stop) => stop?.());
  }, [manifest, remoteManifests]);
  const frameUrl = (entry: Contribution | undefined) => {
    const url = entry?.plugin.ui.url;
    return entry?.plugin.builtin &&
      entry.plugin.ui.mode === "embed" &&
      typeof url === "string" &&
      /^\/[a-z0-9-]+\.html$/.test(url)
      ? url
      : undefined;
  };
  const activeFrame = route.nodeId ? undefined : frameUrl(extensionPage);
  useEffect(() => {
    if (activeFrame)
      setVisitedFrames((current) =>
        current.includes(activeFrame) ? current : [...current, activeFrame],
      );
  }, [activeFrame]);
  const frames = findSlots(manifest, "page").filter((entry) => {
    const url = frameUrl(entry);
    return url && (url === activeFrame || visitedFrames.includes(url));
  });
  const extensionTool =
    extensionPage &&
    tools?.find(
      (item) =>
        item.id === extensionPage.plugin.id &&
        (item.node_id ?? "local") === (route.nodeId ?? "local") &&
        item.status === "loaded" &&
        item.actions.length > 0,
    );
  const pluginRoute = (id: string) => {
    const path = pages.find(
      ({ plugin, slot }) => plugin.id === id && isLocalRoute(slot.route),
    )?.slot.route;
    return path && nodePath(path, route.nodeId);
  };
  const slotMount = (
    entry: Contribution,
    payload?: unknown,
    nodeId?: string,
  ) => (
    <SlotMount
      key={`${nodeId ?? "local"}/${entry.plugin.id}/${entry.slot.id}/${entry.slot.slot === "page" ? location.search : ""}`}
      contribution={entry}
      embedded={inSettings && entry.slot.slot === "page"}
      api={api}
      navigate={go}
      notify={notify}
      onInvoke={refreshRuns}
      sessionMode={session.mode}
      theme={theme}
      payload={payload}
      nodeId={nodeId}
    />
  );
  const settingsEntry: NavItem = {
    id: "settings",
    label: t("设置"),
    href: "/settings",
    icon: "Settings",
  };
  const overviewEntry = {
    id: "overview",
    label: t("总览"),
    href: "/overview",
    icon: "Home",
  };
  const inboxEntry = {
    id: "inbox",
    label: t("收件箱"),
    href: "/inbox",
    icon: "Bell",
  };
  const allItems: NavItem[] = [
    overviewEntry,
    inboxEntry,
    ...installed.flatMap((g) => g.items),
    ...system,
    settingsEntry,
  ];
  const configuration = (item: NavItem) =>
    [
      "ai-engines",
      "channels",
      "connectors",
      "email-context",
      "mail-context",
      "mail-source",
      "host-ops",
      "study-memory",
      "/plugins",
      "/nodes",
    ].includes(item.id.split(":").at(-1)!);
  const settingsItems = allItems.filter(configuration);
  const inSettings =
    page === "settings" ||
    settingsItems.some((i) => i.href === location.pathname);
  const localItems = installed
    .flatMap((g) => g.items)
    .filter((i) => !configuration(i) && !i.nodeId);
  const secondary = installed
    .flatMap((g) => g.items)
    .filter((i) => !configuration(i) && i.nodeId);
  const bot = localItems.find((i) => i.id === "loom-bot");
  const inbox = pages.find(
    (entry) => entry.plugin.id === "notification-center",
  );
  const primary = [
    overviewEntry,
    ...(bot ? [bot] : []),
    inboxEntry,
    ...localItems.filter(
      (item) => item !== bot && item.id !== "notification-center",
    ),
  ];
  const inboxTabs = (
    <nav className="lm-segmented inbox-tabs" aria-label={t("收件箱")}>
      <Button
        variant="custom"
        aria-pressed={page === "inbox"}
        onClick={() => go("/inbox")}
      >
        {t("通知")}
      </Button>
      <Button
        variant="custom"
        aria-pressed={page === "approvals"}
        onClick={() => go("/approvals")}
      >
        {t("待审批")} · {approvalRows.length}
      </Button>
    </nav>
  );
  const commands: Command[] = [
    ...[overviewEntry, inboxEntry].map((item) => ({
      label: item.label,
      kind: t("视图"),
      execute: () => go(item.href),
    })),
    ...recent.flatMap((href) => {
      const item = allItems.find((i) => i.href === href && !i.external);
      return item
        ? [{ label: item.label, kind: t("最近访问"), execute: () => go(href) }]
        : [];
    }),
    {
      label: settingsEntry.label,
      kind: t("视图"),
      execute: () => go("/settings"),
    },
    ...(extensionTool
      ? [
          {
            label: t("能力") + " · " + extensionTool.name,
            kind: t("视图"),
            execute: () =>
              go(toolPath(extensionTool.id, undefined, extensionTool.node_id)),
          },
        ]
      : []),
    ...installed.flatMap((group) =>
      group.items
        .filter((item) => !item.tool)
        .map((item) => ({
          label: item.nodeName
            ? item.label + " · " + item.nodeName
            : item.label,
          kind: t("插件"),
          execute: () => {
            if (item.external)
              window.open(item.href, "_blank", "noopener,noreferrer");
            else go(item.href);
          },
        })),
    ),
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
      .filter(
        (tool) =>
          (tool.node_id && tool.node_id !== "local") ||
          !businessPlugins.has(tool.id),
      )
      .flatMap((tool) =>
        tool.actions.map((item) => ({
          label: [
            packTerms(item.name, tool.id),
            item.fqn,
            tool.node_id && tool.node_id !== "local"
              ? (tool.node_name ?? tool.node_id)
              : undefined,
          ]
            .filter(Boolean)
            .join(" · "),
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
  const pageName =
    page === "overview"
      ? overviewEntry.label
      : page === "inbox"
        ? inboxEntry.label
        : page === "settings"
          ? settingsEntry.label
          : extensionPage
            ? packTerms(extensionPage.slot.label, extensionPage.plugin.id)
            : (system.find((item) => item.href === pageHref)?.label ??
              t("工作台"));
  function navActive(item: NavItem) {
    return (
      !item.external &&
      (item.tool
        ? page === "runner" &&
          item.tool === tool?.id &&
          (item.nodeId ?? "local") === runnerNode
        : item.href === "/capabilities"
          ? page === "catalog"
          : item.href === "/runs"
            ? page === "runs"
            : location.pathname === item.href)
    );
  }
  function navRow(item: NavItem) {
    const Icon =
      item.icon && Object.hasOwn(navigationIcons, item.icon)
        ? navigationIcons[item.icon as keyof typeof navigationIcons]
        : Box;
    const active =
      navActive(item) ||
      (item.id === "inbox" && page === "approvals") ||
      (item.id === "settings" && inSettings);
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
        {item.nodeName && (
          <span className="nav-node-badge" title={item.nodeName}>
            {item.nodeName}
          </span>
        )}
        {item.href === "/capabilities" && tools && (
          <span className="nav-count">{tools.length}</span>
        )}
        {(item.href === "/approvals" || item.href === "/inbox") &&
          approvalRows.length > 0 && (
            <span className="nav-count pending">{approvalRows.length}</span>
          )}
      </a>
    );
  }
  function sidebarRow(item: NavItem) {
    const pinned = sidebar.pinned.includes(item.href);
    const label = t(pinned ? "取消置顶" : "置顶到常用");
    return (
      <div className="sidebar-nav-item" key={item.id}>
        {navRow(item)}
        <Button
          variant="custom"
          type="button"
          className="sidebar-pin"
          aria-pressed={pinned}
          aria-label={label + " · " + item.label}
          title={label}
          onClick={() =>
            setSidebar((current) => ({
              ...current,
              pinned: current.pinned.includes(item.href)
                ? current.pinned.filter((href) => href !== item.href)
                : [...current.pinned, item.href],
            }))
          }
        >
          {pinned ? <PinOff size={13} /> : <Pin size={13} />}
        </Button>
      </div>
    );
  }
  function sidebarGroup(key: string, label: string, items: NavItem[]) {
    const collapsed = groupCollapsed(key, sidebar);
    const always = (item: NavItem) =>
      navActive(item) ||
      ((item.href === "/approvals" || item.href === "/inbox") &&
        approvalRows.length > 0);
    const id = "loom-sidebar-" + encodeURIComponent(key);
    return (
      <nav className="sidebar-group" key={key} aria-label={label}>
        <h2 className="eyebrow">
          <Button
            variant="custom"
            type="button"
            className="sidebar-group-toggle"
            aria-expanded={!collapsed}
            aria-controls={id}
            onClick={() =>
              setSidebar((current) => ({
                ...current,
                groups: {
                  ...current.groups,
                  [key]: !groupCollapsed(key, current),
                },
              }))
            }
          >
            {label}
            <ChevronRight size={13} aria-hidden="true" />
          </Button>
        </h2>
        <div id={id}>
          {items.map((item) => {
            const hidden = collapsed && !always(item);
            return (
              <div
                key={item.id}
                className="sidebar-group-entry"
                data-collapsed={hidden}
                inert={hidden}
              >
                {sidebarRow(item)}
              </div>
            );
          })}
        </div>
      </nav>
    );
  }
  const availablePins = new Map(
    [...installed.flatMap((group) => group.items), ...system].map((item) => [
      item.href,
      item,
    ]),
  );
  const favorites = sidebar.pinned.flatMap((href) => {
    const item = availablePins.get(href);
    return item ? [item] : [];
  });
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
    <div className="workspace" data-compact={!mobile && compactNav}>
      <Button
        variant="custom"
        type="button"
        className={navOpen ? "mobile-scrim is-open" : "mobile-scrim"}
        aria-label={t("关闭导航菜单")}
        inert={!navOpen}
        tabIndex={-1}
        onClick={() => setNavOpen(false)}
      />
      <aside
        id="workspace-sidebar"
        ref={sidebarPanel}
        tabIndex={-1}
        inert={mobile ? !navOpen : compactNav}
        className={`sidebar ${navOpen ? "sidebar-open" : ""}`}
        aria-label={t("工作区导航")}
      >
        <div className="brand">
          <a
            href={home ?? "/"}
            className="brand-link"
            onClick={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              event.preventDefault();
              go(home ?? "/");
            }}
          >
            <LoomBrand title={manifest?.profile.title} />
          </a>
          <span
            className="node-state"
            role="img"
            aria-label={
              health === true
                ? t("控制面在线")
                : health === false
                  ? t("控制面不可用")
                  : t("检查中")
            }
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
          </span>
        </div>
        <Button
          variant="custom"
          className="sidebar-search"
          type="button"
          onClick={() => {
            setNavOpen(false);
            setPalette(true);
          }}
        >
          <Search size={14} /> <span>{t("搜索或执行")}</span>
          <kbd>{mod}K</kbd>
        </Button>
        <div className="sidebar-scroll">
          {favorites.length > 0 && (
            <nav className="sidebar-favorites" aria-label={t("常用")}>
              <h2 className="eyebrow">{t("常用")}</h2>
              {favorites.map(sidebarRow)}
            </nav>
          )}
          {primary.length > 0 && sidebarGroup("main", t("工作台"), primary)}
          {secondary.length > 0 &&
            sidebarGroup("remote", t("远程设备"), secondary)}
          {sidebarGroup(
            systemGroup,
            t("系统工具"),
            system.filter((i) => !configuration(i) && i.href !== "/approvals"),
          )}
          {navRow(settingsEntry)}
        </div>
        <footer className="sidebar-footer">
          <span className="user">
            <span className="user-mark">
              <ShieldCheck size={13} aria-hidden="true" />
            </span>{" "}
            {t("管理员")}
          </span>
          <Button
            variant="custom"
            className="icon-button locale-toggle"
            type="button"
            title={languageLabel}
            aria-label={languageLabel}
            onClick={changeLanguage}
          >
            {locale === "en" ? "中" : "EN"}
          </Button>
          <Button
            variant="custom"
            className="icon-button"
            type="button"
            title={t(
              mode === "system"
                ? "跟随系统"
                : mode === "dark"
                  ? "深色"
                  : "浅色",
            )}
            data-mode={mode}
            aria-label={t("切换深浅主题")}
            onClick={toggleTheme}
          >
            {mode === "system" ? (
              <Settings />
            ) : theme === "dark" ? (
              <Sun />
            ) : (
              <Moon />
            )}
          </Button>
          <Button
            variant="custom"
            className="icon-button"
            type="button"
            title={t("退出或更换 Token")}
            aria-label={t("退出或更换 Token")}
            onClick={logout}
          >
            <KeyRound />
          </Button>
        </footer>
      </aside>

      <div className="workbench" inert={mobile && navOpen}>
        <header ref={topbar} className="topbar">
          <div className="breadcrumb">
            {!mobile && (
              <Button
                variant="custom"
                className="icon-button sidebar-toggle"
                aria-controls="workspace-sidebar"
                aria-expanded={!compactNav}
                aria-label={locale === "en" ? "Toggle sidebar" : "切换侧边栏"}
                onClick={() => setCompactNav((v) => !v)}
              >
                <PanelLeft size={17} />
              </Button>
            )}
            <Button
              variant="custom"
              ref={navToggle}
              className="icon-button mobile-nav"
              type="button"
              aria-label={t("打开导航菜单")}
              aria-controls="workspace-sidebar"
              aria-expanded={navOpen}
              onClick={() => setNavOpen(!navOpen)}
            >
              <Menu />
            </Button>
            <Button
              variant="custom"
              type="button"
              className="crumb-button"
              onClick={() =>
                go(page === "runner" ? "/capabilities" : location.pathname)
              }
            >
              {pageName}
            </Button>
            {page === "extension" && remoteNode && (
              <span className="nav-node-badge">{remoteNode.name}</span>
            )}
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
            <div id="plugin-toolbar" />
            {findSlots(manifest, "topbar.widget").map((entry) =>
              slotMount(entry),
            )}
            {session.mode === "mock" && (
              <span className="environment tag">
                <CircleDot size={11} aria-hidden="true" /> {t("离线演示")}
              </span>
            )}
            <Button
              variant="custom"
              className="icon-button"
              type="button"
              disabled={reloading}
              title={t("刷新工具目录")}
              aria-label={t("刷新工具目录")}
              onClick={() => void reload()}
            >
              <RotateCw className={reloading ? "refresh-active" : ""} />
            </Button>
            {showRunChrome && (
              <Button
                variant="custom"
                className="icon-button"
                type="button"
                aria-pressed={inspector}
                title={t("切换检查器")}
                aria-label={t("切换检查器")}
                onClick={() => setInspector(!inspector)}
              >
                <PanelRight />
              </Button>
            )}
          </div>
        </header>
        <div className={`work-area ${inspector ? "has-inspector" : ""}`}>
          <div className={"stage-col" + (inSettings ? " with-settings" : "")}>
            {inSettings && (
              <nav className="settings-menu" aria-label={t("设置")}>
                <h2>{t("设置")}</h2>
                {navRow({ ...settingsEntry, label: t("外观与语言") })}
                {settingsItems.map(navRow)}
              </nav>
            )}
            <main
              className={
                page === "extension" && extensionPage?.slot.layout === "full"
                  ? "stage stage--full"
                  : "stage"
              }
              id="content"
              ref={stage}
              onScroll={(e) =>
                topbar.current?.toggleAttribute(
                  "data-scrolled",
                  e.currentTarget.scrollTop > 4,
                )
              }
            >
              {inSettings && extensionPage && (
                <h1 className="lm-title settings-title">{pageName}</h1>
              )}
              {error && (
                <div className="notice error" role="alert">
                  {t(error)}
                  <Button
                    variant="custom"
                    type="button"
                    className="icon-button"
                    aria-label={t("关闭提示")}
                    onClick={() => setError("")}
                  >
                    <X />
                  </Button>
                </div>
              )}
              {manifest?.error && (
                <p className="notice error" role="alert">
                  {manifest.error}
                </p>
              )}
              {frames.map((entry) => {
                const url = frameUrl(entry)!;
                return (
                  <iframe
                    key={url}
                    src={url}
                    title={t(entry.slot.label)}
                    className="plugin-frame plugin-frame--builtin"
                    hidden={url !== activeFrame}
                    referrerPolicy="no-referrer"
                    ref={(frame) => {
                      if (frame) builtinFrames.current.set(url, frame);
                      else builtinFrames.current.delete(url);
                    }}
                    onLoad={(event) => syncBuiltinFrame(event.currentTarget)}
                  />
                );
              })}
              {page === "overview" ? (
                <Overview
                  api={api}
                  nodes={nodes}
                  count={approvalRows.length}
                  first={approvalRows[0]?.action}
                  dashboard={
                    localItems.find((i) => i.id === "nas-dashboard")?.href
                  }
                  bot={bot}
                  notifications={!!inbox}
                  links={
                    favorites.length
                      ? favorites
                      : localItems
                          .filter(
                            (i) =>
                              i !== bot &&
                              ![
                                "nas-dashboard",
                                "notification-center",
                              ].includes(i.id),
                          )
                          .slice(0, 6)
                  }
                  go={go}
                />
              ) : page === "inbox" ? (
                <>
                  {inboxTabs}
                  {inbox ? (
                    slotMount(inbox)
                  ) : (
                    <div className="lm-empty">
                      {t("通知中心未启用")}
                      <Button onClick={() => go("/plugins")}>
                        {t("插件管理")}
                      </Button>
                    </div>
                  )}
                </>
              ) : page === "settings" ? (
                <section className="preferences">
                  <h1>{t("外观与语言")}</h1>
                  <div className="lm-card">
                    <h2>{t("外观")}</h2>
                    <div className="lm-segmented">
                      {(["system", "light", "dark"] as const).map((value) => (
                        <Button
                          variant="custom"
                          key={value}
                          data-choice={value}
                          aria-pressed={value === mode}
                          onClick={() => setTheme(value)}
                        >
                          <span aria-hidden="true" className="theme-sample">
                            <i />
                            <i />
                          </span>
                          {t(
                            { system: "跟随系统", light: "浅色", dark: "深色" }[
                              value
                            ],
                          )}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <div className="lm-card language-row">
                    <h2>{t("语言")}</h2>
                    <Button onClick={changeLanguage}>{languageLabel}</Button>
                  </div>
                </section>
              ) : page === "nodes" ? (
                <Devices
                  api={api}
                  nodes={nodes}
                  refresh={refreshNodes}
                  view={(id) => go("/plugins?node=" + encodeURIComponent(id))}
                  capabilities={(id) => go(nodePath("/capabilities", id))}
                />
              ) : page === "plugins" ? (
                <PluginsView
                  api={managementApi}
                  deviceKey={route.nodeId ?? "local"}
                  deviceSelector={
                    nodes.some((node) => node.kind === "remote") && (
                      <NodeSelect
                        nodes={nodes}
                        value={route.nodeId ?? "local"}
                        target
                        onChange={(id) =>
                          go(
                            id === "local"
                              ? "/plugins"
                              : "/plugins?node=" + encodeURIComponent(id),
                          )
                        }
                      />
                    )
                  }
                  deviceName={
                    route.nodeId
                      ? (remoteNode?.name ?? route.nodeId)
                      : t("本机")
                  }
                  revision={
                    (activeManifest?.revision ?? "") + ":" + catalogVersion
                  }
                  refresh={refreshWorkspace}
                  notify={notify}
                />
              ) : page === "extension" ? (
                activeFrame ? null : extensionPage ? (
                  slotMount(extensionPage, undefined, route.nodeId)
                ) : route.nodeId ? (
                  <section className="lm-page">
                    <header className="lm-page-head">
                      <div>
                        <h1 className="lm-title">
                          {remoteNode?.name ?? route.nodeId}
                        </h1>
                        <p className="lm-subtitle">
                          {t("当前设备")} · {route.nodeId}
                        </p>
                      </div>
                      <Button onClick={() => changeNode("local")}>
                        {t("返回本机")}
                      </Button>
                    </header>
                    {remoteNode?.status === "offline" && (
                      <p className="lm-banner is-warn">
                        {t("该设备当前离线。")}
                      </p>
                    )}
                    {remoteNode?.status === "online" && !activeManifest && (
                      <p className="lm-subtitle">{t("正在读取插件…")}</p>
                    )}
                    {activeManifest && (
                      <div className="lm-actions">
                        {installed.flatMap(({ items }) =>
                          items
                            .filter((item) => item.nodeId === route.nodeId)
                            .map(navRow),
                        )}
                        <Button
                          onClick={() =>
                            go(nodePath("/capabilities", route.nodeId))
                          }
                        >
                          {t("能力目录")}
                        </Button>
                      </div>
                    )}
                  </section>
                ) : (
                  <div className="empty">
                    {t(manifest ? "此页面未启用" : "正在读取插件…")}
                    {manifest && (
                      <Button
                        variant="custom"
                        type="button"
                        className="button"
                        onClick={() => go("/plugins")}
                      >
                        {t("打开插件管理")}
                      </Button>
                    )}
                  </div>
                )
              ) : !tools ? (
                <PageLoading label={t("正在读取工具目录…")} />
              ) : page === "catalog" ? (
                <Catalog
                  key={route.nodeId ?? "all"}
                  all={tools}
                  nodes={nodes}
                  nodeId={route.nodeId}
                  onOpen={openTool}
                  onManage={() => go("/plugins")}
                  onOpenPlugin={(tool) => {
                    const path = pluginRoute(tool.id);
                    if (path) go(path);
                  }}
                  hasPluginPage={(tool) =>
                    (tool.node_id ?? "local") === (route.nodeId ?? "local") &&
                    Boolean(pluginRoute(tool.id))
                  }
                  onSkills={(tool) =>
                    go(toolPath(tool.id, undefined, tool.node_id))
                  }
                  localize={packTerms}
                />
              ) : page === "runs" ? (
                <>
                  <Runs
                    key={route.nodeId ?? "all"}
                    api={api}
                    tools={tools}
                    nodes={nodes}
                    nodeId={route.nodeId}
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
                <>
                  {inboxTabs}
                  <Approvals
                    runs={approvalRows}
                    current={activeApproval?.run_id}
                    busy={busy}
                    nodes={nodes}
                    onSelect={(run) => setApprovalId(run.run_id)}
                    onDecide={(run, decision) => void decide(run, decision)}
                  />
                </>
              ) : !tool || !action ? (
                <div className="empty">
                  <Box />
                  {t("找不到此工具或动作")}
                  <Button
                    variant="custom"
                    className="button"
                    type="button"
                    onClick={() => go("/capabilities")}
                  >
                    {t("返回能力目录")}
                  </Button>
                </div>
              ) : (
                <form id="run-action" onSubmit={submit} noValidate>
                  {tool.actions.length > 1 && (
                    <div className="action-tabs" aria-label={t("动作")}>
                      {tool.actions.map((item) => (
                        <Button
                          variant="custom"
                          type="button"
                          aria-pressed={action.id === item.id}
                          onClick={() => openTool(tool, item.id)}
                          key={item.id}
                        >
                          {packTerms(item.name, tool.id)}
                          <Badge value={item.risk} />
                        </Button>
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
                      <Button
                        variant="custom"
                        type="button"
                        className="lm-btn lm-btn-sm"
                        onClick={() => go(pluginRoute(tool.id)!)}
                      >
                        {t("打开插件页面")} <ArrowUpRight size={14} />
                      </Button>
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
                          <Button
                            variant="custom"
                            className="primary run-button"
                            type="submit"
                            disabled={!canRun}
                          >
                            <Play size={13} />
                            <span>{submitLabel}</span>
                            <kbd>{isMac ? "Cmd+Enter" : "Ctrl+Enter"}</kbd>
                          </Button>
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
                    <PageLoading label={t("正在读取动作契约…")} />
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
              <Button
                variant="custom"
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
      {mobile && !navOpen && (
        <nav className="mobile-tabs" aria-label={t("快捷导航")}>
          <Button
            variant="custom"
            onClick={() => go(home ?? "/")}
            aria-pressed={location.pathname === home}
          >
            <Home />
            {t("总览")}
          </Button>
          {bot && (
            <Button
              variant="custom"
              onClick={() => go(bot.href)}
              aria-pressed={navActive(bot)}
            >
              <Bot />
              {t("对话")}
            </Button>
          )}
          <Button
            variant="custom"
            onClick={() => go("/inbox")}
            aria-pressed={page === "inbox" || page === "approvals"}
          >
            <Bell />
            {t("收件箱")}
            {approvalRows.length > 0 && " · " + approvalRows.length}
          </Button>
          <Button variant="custom" onClick={() => setNavOpen(true)}>
            <Menu />
            {t("更多")}
          </Button>
        </nav>
      )}
      {palette && (
        <CommandPalette
          search={(q, signal) => quickFind(api, allItems, q, signal, go)}
          commands={commands}
          onClose={() => setPalette(false)}
        />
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
        <div
          className="toast"
          data-tone={toast.tone}
          role={toast.tone === "error" ? "alert" : "status"}
        >
          {t(toast.message)}
          {toast.undo && (
            <Button
              onClick={() => {
                setToast(undefined);
                toast.undo?.();
              }}
            >
              {t("撤销")}
            </Button>
          )}
          <Button
            variant="custom"
            className="icon-button"
            aria-label={t("关闭")}
            onClick={() => setToast(undefined)}
          >
            <X />
          </Button>
        </div>
      )}
    </div>
  );
}
