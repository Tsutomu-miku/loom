import { Button, Input } from "./ui/controls";
import { DiagnosticsPanel } from "./diagnostics";
import { newerRun, reconcileRunRows } from "./run-rows";
import type { Device } from "./api";
import { NodeSelect } from "./nodes-view";
import { useLocale } from "./locale";
import {
  Box,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  History,
  Search,
  ShieldCheck,
  ShieldAlert,
} from "lucide-react";
import { useEffect, useState } from "react";
import { errorMessage } from "./api";
import type { Api, Kind, Run, Tool } from "./api";
import { duration, since } from "./data";
import { Badge, JsonView, Tag, statusLabel } from "./panels";

export const kinds = ["script", "service", "adapter"] as const;
const kindNames: Record<Kind, string> = {
  script: "脚本",
  service: "服务",
  adapter: "适配器",
};
const statuses = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "timed_out",
  "pending_approval",
  "rejected",
] as const;
const pageSize = 25;
function externalUrl(value: string | undefined) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    )
      return url.href;
  } catch {
    /* Ignore links that are not absolute HTTP(S) URLs. */
  }
}

export function Catalog({
  all,
  nodes,
  nodeId,
  onOpen,
  onManage,
  hasPluginPage,
  onOpenPlugin,
  onSkills,
  localize,
}: {
  all: Tool[];
  nodes: Device[];
  nodeId?: string;
  onOpen: (tool: Tool, action?: string) => void;
  onManage: () => void;
  hasPluginPage: (tool: Tool) => boolean;
  onOpenPlugin: (tool: Tool) => void;
  onSkills: (tool: Tool) => void;
  localize: (text: string, toolId: string) => string;
}) {
  const { t, locale } = useLocale();
  const [keyword, setKeyword] = useState("");
  const [kind, setKind] = useState<Kind | "">("");
  const [tag, setTag] = useState("");
  const [device, setDevice] = useState(nodeId ?? "");
  const search = keyword.trim().toLowerCase();
  const tags = [...new Set(all.flatMap((tool) => tool.tags))].sort();
  const tools = all.filter(
    (tool) =>
      (!kind || tool.kind === kind) &&
      (!device || device === (tool.node_id ?? "local")) &&
      (!tag || tool.tags.includes(tag)) &&
      (!search ||
        [
          tool.id,
          tool.name,
          tool.description ?? "",
          ...tool.tags,
          ...tool.actions.flatMap((action) => [
            action.id,
            action.fqn,
            action.name,
            action.description,
          ]),
        ].some((term) =>
          [term, localize(term, tool.id)].some((label) =>
            label.toLowerCase().includes(search),
          ),
        )),
  );
  const unconfigured = !all.some((tool) => tool.status === "loaded");
  return (
    <>
      <div className="view-head">
        <h1>{t("能力目录")}</h1>
        <p>{t("管理托管工具，查看动作并发起运行。")}</p>
      </div>
      <div className="filter-bar">
        {nodes.some((node) => node.kind === "remote") && (
          <NodeSelect all nodes={nodes} value={device} onChange={setDevice} />
        )}
        <label className="search-box">
          <Search size={14} />
          <Input
            aria-label={t("搜索能力")}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={t("搜索名称、动作或标签")}
          />
        </label>
        <div className="segment" aria-label={t("工具类型")} role="group">
          {(["", ...kinds] as const).map((value) => (
            <Button
              variant="custom"
              type="button"
              key={value}
              aria-pressed={kind === value}
              onClick={() => setKind(value)}
            >
              {t(value ? kindNames[value] : "全部类型")}
            </Button>
          ))}
        </div>
        <select
          aria-label={t("标签")}
          value={tag}
          onChange={(event) => setTag(event.target.value)}
        >
          <option value="">{t("全部标签")}</option>
          {tags.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </div>
      {unconfigured && !!tools.length && (
        <Button
          variant="custom"
          className="button"
          type="button"
          onClick={onManage}
        >
          {t("前往插件管理启用插件包")}
        </Button>
      )}
      {tools.length ? (
        <ul className="records" aria-label={t("已安装能力")}>
          {tools.map((tool) => {
            const url =
              tool.ui?.mode === "link" ? externalUrl(tool.ui.url) : undefined;
            return (
              <li
                key={`${tool.node_id ?? "local"}/${tool.id}`}
                className="catalog-row"
              >
                <Button
                  variant="custom"
                  className="record-main"
                  type="button"
                  disabled={!tool.actions.length}
                  onClick={() => onOpen(tool)}
                >
                  <Badge value={tool.status} />
                  <span className="record-identity">
                    <strong>{localize(tool.name, tool.id)}</strong>
                    <span className="muted mono">{tool.id}</span>
                  </span>
                </Button>
                <div className="record-meta">
                  {tool.kind && <Tag>{t(kindNames[tool.kind])}</Tag>}
                  {(nodes.length > 1 ||
                    (tool.node_id && tool.node_id !== "local")) && (
                    <Tag>{tool.node_id ?? "local"}</Tag>
                  )}
                  <span className="mono">{tool.version}</span>
                  <span>
                    {locale === "en"
                      ? `${tool.actions.length} ${tool.actions.length === 1 ? "action" : "actions"}`
                      : `${tool.actions.length} 个动作`}
                  </span>
                  <span className="catalog-tags">
                    {tool.tags.map((item) => (
                      <Tag key={item}>{item}</Tag>
                    ))}
                  </span>
                  {hasPluginPage(tool) && (
                    <Button
                      variant="custom"
                      type="button"
                      className="lm-btn lm-btn-sm"
                      onClick={() => onOpenPlugin(tool)}
                    >
                      {t("打开插件页面")} <ExternalLink size={14} />
                    </Button>
                  )}
                  {tool.status === "loaded" &&
                    !!tool.actions.length &&
                    !!tool.skills?.length && (
                      <Button
                        variant="custom"
                        type="button"
                        className="lm-btn lm-btn-sm"
                        onClick={() => onSkills(tool)}
                      >
                        {t("能力说明书")} · {tool.skills.length}
                      </Button>
                    )}
                  {url && (
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="icon-button"
                      title={t("打开工具")}
                      aria-label={
                        tool.ui?.label
                          ? localize(tool.ui.label, tool.id)
                          : t("打开工具")
                      }
                    >
                      <ExternalLink />
                    </a>
                  )}
                </div>
                {!!tool.actions.length && (
                  <div className="catalog-actions">
                    {tool.actions.map((action) => (
                      <Button
                        variant="custom"
                        type="button"
                        className="button"
                        key={action.id}
                        onClick={() => onOpen(tool, action.id)}
                      >
                        {localize(action.name, tool.id)}
                      </Button>
                    ))}
                  </div>
                )}
                {!!tool.errors.length && (
                  <ul className="catalog-errors">
                    {tool.errors.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="empty">
          <Box />
          {t(unconfigured ? "当前没有启用的工具" : "没有符合条件的工具")}
          {unconfigured && (
            <Button
              variant="custom"
              className="button"
              type="button"
              onClick={onManage}
            >
              {t("前往插件管理启用插件包")}
            </Button>
          )}
        </div>
      )}
    </>
  );
}

export function Runs({
  api,
  tools,
  nodes,
  nodeId,
  version,
  selected,
  liveRun,
  onSelect,
  localize,
}: {
  api: Api;
  tools: Tool[];
  nodes: Device[];
  nodeId?: string;
  version: number;
  selected?: string;
  liveRun?: Run;
  onSelect: (run: Run) => void;
  localize: (text: string, toolId: string) => string;
}) {
  const { t, locale } = useLocale();
  const [status, setStatus] = useState("");
  const [tool, setTool] = useState("");
  const [device, setDevice] = useState(nodeId ?? "");
  const [offset, setOffset] = useState(0);
  const [loaded, setRuns] = useState<Run[]>();
  const visibleRun =
    !device || device === (liveRun?.node_id ?? "local") ? liveRun : undefined;
  const runs = reconcileRunRows(loaded, visibleRun, status);
  useEffect(() => {
    if (
      visibleRun &&
      ["succeeded", "failed", "timed_out", "rejected"].includes(
        visibleRun.status,
      )
    )
      setRuns((rows) => reconcileRunRows(rows, visibleRun, status));
  }, [visibleRun, status]);
  const [error, setError] = useState("");
  const executing =
    liveRun?.status === "queued" || liveRun?.status === "running";
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let fast = executing;
    const refresh = async () => {
      try {
        const value = await api.runs(
          { status, tool, node_id: device, limit: pageSize, offset },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setRuns((rows) => {
          const previous = new Map(rows?.map((row) => [row.run_id, row]));
          return value
            .map((row) => newerRun(previous.get(row.run_id), row))
            .filter((row) => !status || row.status === status);
        });
        setError("");
        fast =
          executing ||
          value.some(
            (run) => run.status === "queued" || run.status === "running",
          );
      } catch (error: unknown) {
        if (!controller.signal.aborted) setError(errorMessage(error));
      } finally {
        if (!controller.signal.aborted)
          timer = setTimeout(() => void refresh(), fast ? 1500 : 5000);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, status, tool, device, offset, version, executing]);
  return (
    <>
      <div className="view-head">
        <h1>{t("运行记录")}</h1>
        <p>{t("选择记录，回放输出和执行日志。")}</p>
      </div>
      <DiagnosticsPanel api={api} />
      <div className="filter-bar">
        {nodes.some((node) => node.kind === "remote") && (
          <NodeSelect
            all
            nodes={nodes}
            value={device}
            onChange={(value) => {
              setOffset(0);
              setDevice(value);
            }}
          />
        )}
        <select
          aria-label={t("运行状态")}
          value={status}
          onChange={(event) => {
            setOffset(0);
            setStatus(event.target.value);
          }}
        >
          <option value="">{t("全部状态")}</option>
          {statuses.map((value) => (
            <option key={value} value={value}>
              {statusLabel(value, t)}
            </option>
          ))}
        </select>
        <select
          aria-label={t("按工具筛选")}
          value={tool}
          onChange={(event) => {
            setOffset(0);
            setTool(event.target.value);
          }}
        >
          <option value="">{t("所有工具")}</option>
          {[...new Map(tools.map((value) => [value.id, value])).values()].map(
            (value) => (
              <option key={value.id} value={value.id}>
                {localize(value.name, value.id)}
              </option>
            ),
          )}
        </select>
        <div className="pagination">
          <Button
            variant="custom"
            className="icon-button"
            type="button"
            title={t("上一页")}
            aria-label={t("上一页")}
            disabled={!offset}
            onClick={() => setOffset(offset - pageSize)}
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="custom"
            className="icon-button"
            type="button"
            title={t("下一页")}
            aria-label={t("下一页")}
            disabled={runs?.length !== pageSize}
            onClick={() => setOffset(offset + pageSize)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {t(error)}
        </p>
      )}
      {!runs ? (
        <div className="empty">{t("正在读取运行记录…")}</div>
      ) : runs.length ? (
        <ul className="records" aria-label={t("运行记录")}>
          {runs.map((run) => (
            <li key={run.run_id}>
              <Button
                variant="custom"
                type="button"
                className="run-row"
                aria-pressed={run.run_id === selected}
                onClick={() => onSelect(run)}
              >
                <Badge value={run.status} />
                <span className="record-identity">
                  <strong className="mono">{run.action}</strong>
                  <span className="mono muted" title={run.run_id}>
                    {run.run_id.slice(0, 16)}
                  </span>
                </span>
                <span className="record-meta">
                  <Tag>{run.actor}</Tag>
                  {run.node_id && run.node_id !== "local" && (
                    <Tag>{run.node_id}</Tag>
                  )}
                  {run.dry_run && <Tag>{t("预演")}</Tag>}
                  <span className="mono">{duration(run)}</span>
                  <span title={run.created_at}>
                    {since(run.created_at, locale)}
                  </span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty">
          <History />
          {t("没有符合条件的运行记录")}
        </div>
      )}
    </>
  );
}

export function Approvals({
  nodes,
  runs,
  current,
  busy,
  onSelect,
  onDecide,
}: {
  nodes: Device[];
  runs: Run[];
  current?: string;
  busy: boolean;
  onSelect: (run: Run) => void;
  onDecide: (run: Run, decision: "approve" | "reject") => void;
}) {
  const { t, locale } = useLocale();
  const pending = runs.find((run) => run.run_id === current);
  function device(run: Run) {
    const id = run.node_id || "local";
    const name =
      run.node_name ||
      nodes.find((node) => node.id === id)?.name ||
      (id === "local" ? t("本机") : id);
    return name === id ? id : name + " · " + id;
  }
  return (
    <>
      <div className="view-head">
        <h1>{t("审批队列")}</h1>
        <p>{t("审阅等待管理员确认的执行请求。")}</p>
      </div>
      {runs.length ? (
        <div className="approval-grid">
          <ul className="records" aria-label={t("待审批的运行")}>
            {runs.map((run) => (
              <li key={run.run_id}>
                <Button
                  variant="custom"
                  type="button"
                  className="approval-row"
                  aria-pressed={pending?.run_id === run.run_id}
                  onClick={() => onSelect(run)}
                >
                  <strong className="mono">{run.action}</strong>
                  <span>
                    <Tag>{run.actor}</Tag>
                    <Tag>{device(run)}</Tag>
                    <span>{since(run.created_at, locale)}</span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
          {pending ? (
            <section
              key={pending.run_id}
              className="approval-detail"
              aria-label={t("审批详情")}
            >
              <header>
                <ShieldAlert size={15} />
                {t("等待人工确认执行")}
                <Badge value={pending.risk} />
              </header>
              <div className="approval-body">
                <dl className="metadata">
                  <dt>{t("发起者")}</dt>
                  <dd className="mono">{pending.actor}</dd>
                  <dt>{t("目标设备")}</dt>
                  <dd className="mono break-all">{device(pending)}</dd>
                  <dt>Run ID</dt>
                  <dd className="mono break-all">{pending.run_id}</dd>
                  <dt>{t("工具包摘要")}</dt>
                  <dd className="mono break-all">
                    {pending.package_revision
                      ? `sha256:${pending.package_revision}`
                      : "—"}
                  </dd>
                  <dt>{t("理由")}</dt>
                  <dd>{pending.reason || "—"}</dd>
                </dl>
                <h2>{t("输入参数")}</h2>
                <JsonView data={pending.input} />
              </div>
              <footer>
                <Button
                  variant="custom"
                  className="button"
                  type="button"
                  disabled={busy}
                  onClick={() => onDecide(pending, "reject")}
                >
                  {t("拒绝")}
                </Button>
                <Button
                  variant="custom"
                  className="primary"
                  type="button"
                  disabled={busy}
                  onClick={() => onDecide(pending, "approve")}
                >
                  {t("批准并执行")}
                </Button>
              </footer>
            </section>
          ) : (
            <div className="empty">{t("请选择待审批的请求")}</div>
          )}
        </div>
      ) : (
        <div className="empty">
          <ShieldCheck />
          {t("当前没有待审批的高风险请求")}
        </div>
      )}
    </>
  );
}
