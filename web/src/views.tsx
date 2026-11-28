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
  api,
  all,
  version,
  onOpen,
}: {
  api: Api;
  all: Tool[];
  version: number;
  onOpen: (tool: Tool) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const [kind, setKind] = useState<Kind | "">("");
  const [tag, setTag] = useState("");
  const [result, setResult] = useState<Tool[]>();
  const [error, setError] = useState("");
  const hasFilters = Boolean(kind || keyword.trim() || tag);
  const tags = [...new Set(all.flatMap((tool) => tool.tags))].sort();
  useEffect(() => {
    if (!hasFilters) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api
        .catalog({ keyword: keyword.trim(), kind, tag }, controller.signal)
        .then((value) => {
          setResult(value);
          setError("");
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setError(errorMessage(error));
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, kind, keyword, tag, version, hasFilters]);
  const tools = hasFilters ? result : all;
  return (
    <>
      <div className="view-head">
        <h1>能力目录</h1>
        <p>管理托管工具，查看动作并发起运行。</p>
      </div>
      <div className="filter-bar">
        <label className="search-box">
          <Search size={14} />
          <input
            aria-label="搜索能力"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索名称、动作或标签"
          />
        </label>
        <div className="segment" aria-label="工具类型" role="group">
          {(["", ...kinds] as const).map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={kind === value}
              onClick={() => setKind(value)}
            >
              {value || "全部类型"}
            </button>
          ))}
        </div>
        <select
          aria-label="标签"
          value={tag}
          onChange={(event) => setTag(event.target.value)}
        >
          <option value="">全部标签</option>
          {tags.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </div>
      {error && hasFilters && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {tools === undefined ? (
        <div className="empty">正在筛选…</div>
      ) : tools.length ? (
        <ul className="records" aria-label="托管工具">
          {tools.map((tool) => {
            const url =
              tool.ui?.mode === "link" ? externalUrl(tool.ui.url) : undefined;
            return (
              <li key={tool.id} className="catalog-row">
                <button
                  className="record-main"
                  type="button"
                  disabled={!tool.actions.length}
                  onClick={() => onOpen(tool)}
                >
                  <Badge value={tool.status} />
                  <span className="record-identity">
                    <strong>{tool.name}</strong>
                    <span className="muted mono">{tool.id}</span>
                  </span>
                </button>
                <div className="record-meta">
                  {tool.kind && <Tag>{tool.kind}</Tag>}
                  <span className="mono">{tool.version}</span>
                  <span>{tool.actions.length} 个动作</span>
                  <span className="catalog-tags">
                    {tool.tags.map((item) => (
                      <Tag key={item}>{item}</Tag>
                    ))}
                  </span>
                  {url && (
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="icon-button"
                      title="打开工具"
                      aria-label={tool.ui?.label ?? "打开工具"}
                    >
                      <ExternalLink />
                    </a>
                  )}
                </div>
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
          没有符合条件的工具
        </div>
      )}
    </>
  );
}

export function Runs({
  api,
  tools,
  version,
  selected,
  onSelect,
}: {
  api: Api;
  tools: Tool[];
  version: number;
  selected?: string;
  onSelect: (run: Run) => void;
}) {
  const [status, setStatus] = useState("");
  const [tool, setTool] = useState("");
  const [offset, setOffset] = useState(0);
  const [runs, setRuns] = useState<Run[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      void api
        .runs({ status, tool, limit: pageSize, offset }, controller.signal)
        .then((value) => {
          setRuns(value);
          setError("");
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setError(errorMessage(error));
        });
    };
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api, status, tool, offset, version]);
  return (
    <>
      <div className="view-head">
        <h1>运行历史</h1>
        <p>选择记录，回放输出和执行日志。</p>
      </div>
      <div className="filter-bar">
        <select
          aria-label="运行状态"
          value={status}
          onChange={(event) => {
            setOffset(0);
            setStatus(event.target.value);
          }}
        >
          <option value="">全部状态</option>
          {statuses.map((value) => (
            <option key={value} value={value}>
              {statusLabel(value)}
            </option>
          ))}
        </select>
        <select
          aria-label="按工具筛选"
          value={tool}
          onChange={(event) => {
            setOffset(0);
            setTool(event.target.value);
          }}
        >
          <option value="">所有工具</option>
          {tools.map((value) => (
            <option key={value.id} value={value.id}>
              {value.name}
            </option>
          ))}
        </select>
        <div className="pagination">
          <button
            className="icon-button"
            type="button"
            title="上一页"
            aria-label="上一页"
            disabled={!offset}
            onClick={() => setOffset(offset - pageSize)}
          >
            <ChevronLeft />
          </button>
          <button
            className="icon-button"
            type="button"
            title="下一页"
            aria-label="下一页"
            disabled={runs?.length !== pageSize}
            onClick={() => setOffset(offset + pageSize)}
          >
            <ChevronRight />
          </button>
        </div>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {!runs ? (
        <div className="empty">正在读取运行记录…</div>
      ) : runs.length ? (
        <ul className="records" aria-label="运行记录">
          {runs.map((run) => (
            <li key={run.run_id}>
              <button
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
                  {run.dry_run && <Tag>dry_run</Tag>}
                  <span className="mono">{duration(run)}</span>
                  <span title={run.created_at}>{since(run.created_at)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty">
          <History />
          没有符合条件的运行记录
        </div>
      )}
    </>
  );
}

export function Approvals({
  runs,
  current,
  busy,
  onSelect,
  onDecide,
}: {
  runs: Run[];
  current?: string;
  busy: boolean;
  onSelect: (run: Run) => void;
  onDecide: (run: Run, decision: "approve" | "reject") => void;
}) {
  const pending = runs.find((run) => run.run_id === current) ?? runs[0];
  return (
    <>
      <div className="view-head">
        <h1>审批队列</h1>
        <p>审阅等待管理员确认的执行请求。</p>
      </div>
      {pending ? (
        <div className="approval-grid">
          <ul className="records" aria-label="待审批的运行">
            {runs.map((run) => (
              <li key={run.run_id}>
                <button
                  type="button"
                  className="approval-row"
                  aria-pressed={pending.run_id === run.run_id}
                  onClick={() => onSelect(run)}
                >
                  <strong className="mono">{run.action}</strong>
                  <span>
                    <Tag>{run.actor}</Tag>
                    <span>{since(run.created_at)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <section className="approval-detail" aria-label="审批详情">
            <header>
              <ShieldAlert size={15} />
              等待人工确认执行
              <Badge value={pending.risk} />
            </header>
            <div className="approval-body">
              <dl className="metadata">
                <dt>发起者</dt>
                <dd className="mono">{pending.actor}</dd>
                <dt>Run ID</dt>
                <dd className="mono break-all">{pending.run_id}</dd>
                <dt>工具包摘要</dt>
                <dd className="mono break-all">
                  {pending.package_revision
                    ? `sha256:${pending.package_revision}`
                    : "—"}
                </dd>
                <dt>理由</dt>
                <dd>{pending.reason || "—"}</dd>
              </dl>
              <h2>输入参数</h2>
              <JsonView data={pending.input} />
            </div>
            <footer>
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => onDecide(pending, "reject")}
              >
                Reject
              </button>
              <button
                className="primary"
                type="button"
                disabled={busy}
                onClick={() => onDecide(pending, "approve")}
              >
                Approve &amp; Execute
              </button>
            </footer>
          </section>
        </div>
      ) : (
        <div className="empty">
          <ShieldCheck />
          当前没有待审批的高风险请求
        </div>
      )}
    </>
  );
}
