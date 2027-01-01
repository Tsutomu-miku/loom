import { Button } from "./ui/controls";
import { useLocale } from "./locale";
import {
  Braces,
  ChevronDown,
  Copy,
  Maximize2,
  Minimize2,
  PanelRightClose,
  SquareTerminal,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { isRecord } from "./api";
import type { Contract, Json, LogEntry, Run, Schema } from "./api";
import { duration } from "./data";
import { publicInput } from "./forms";

const labels: Record<string, [string, string]> = {
  loaded: ["ok", "可用"],
  disabled: ["neutral", "已停用"],
  invalid: ["danger", "清单无效"],
  queued: ["info", "排队中"],
  running: ["info", "运行中"],
  pending_approval: ["warn", "待审批"],
  succeeded: ["ok", "已成功"],
  failed: ["danger", "失败"],
  timed_out: ["danger", "已超时"],
  rejected: ["danger", "已拒绝"],
  read: ["neutral", "只读"],
  write: ["info", "写入"],
  confirm: ["danger", "需确认"],
  update_available: ["warn", "有更新"],
  up_to_date: ["ok", "已是最新"],
  protected: ["info", "受保护 · 已跳过"],
  unknown: ["warn", "未知"],
  pinned: ["neutral", "已锁定"],
  not_tagged: ["neutral", "无标签"],
  local_only: ["neutral", "本地镜像"],
};
export const statusLabel = (value: string, t: (text: string) => string) =>
  t(Object.hasOwn(labels, value) ? labels[value]![1] : value);
export function Badge({ value }: { value: string }) {
  const { t } = useLocale();
  const tone = Object.hasOwn(labels, value) ? labels[value]![0] : "neutral";
  return (
    <span className={`badge ${tone}`}>
      <span className={value === "running" ? "dot lm-status-live" : "dot"} />
      {statusLabel(value, t)}
    </span>
  );
}
export function Tag({ children }: { children: ReactNode }) {
  return <span className="tag mono">{children}</span>;
}
export async function copyText(text: string) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* The clipboard may require explicit browser permission. */
    }
  }
  const previous = document.activeElement;
  const field = document.createElement("textarea");
  field.className = "clipboard-buffer";
  field.value = text;
  field.readOnly = true;
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus();
  }
}
export const jsonText = (data: unknown) => JSON.stringify(data, null, 2);
export function JsonView({ data }: { data: unknown }) {
  const raw = jsonText(data) ?? "";
  // Tokenize JSON into React text nodes to keep server data inert.
  const pieces = raw.split(
    /("(?:[^"\\]|\\.)*"(?:\s*:)?|\btrue\b|\bfalse\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
  );
  return (
    <pre className="json mono">
      {pieces.map((piece, index) =>
        index % 2 ? (
          <span
            className={
              piece.endsWith(":")
                ? "json-key"
                : piece.startsWith('"')
                  ? "json-string"
                  : "json-value"
            }
            key={index}
          >
            {piece}
          </span>
        ) : (
          piece
        ),
      )}
    </pre>
  );
}

export function Skills({
  skills,
  expanded,
}: {
  skills: Contract["skills"];
  expanded?: boolean;
}) {
  const { t } = useLocale();
  if (!skills?.length) return null;
  return (
    <details className="lm-card capability-skills" open={expanded}>
      <summary>
        {t("能力说明书")} · {skills.length}
      </summary>
      {skills.map(({ path, text }) => (
        <details key={path} open={skills.length === 1}>
          <summary className="mono">{path}</summary>
          <pre className="capability-markdown">{text}</pre>
        </details>
      ))}
    </details>
  );
}

export function ResultJson({ result }: { result: unknown }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState("");
  return (
    <>
      <div className="lm-actions">
        <Button
          variant="custom"
          type="button"
          className="lm-btn lm-btn-sm"
          onClick={() =>
            void copyText(jsonText(result) ?? "").then((ok) =>
              setCopied(t(ok ? "已复制" : "浏览器未授予剪贴板权限")),
            )
          }
        >
          {t("复制 JSON")}
        </Button>
        <span role="status">{copied}</span>
      </div>
      <JsonView data={result} />
    </>
  );
}

const fieldLabel = (schema: Schema | undefined, value: string) =>
  schema?.properties?.[value]?.title ?? value.replaceAll("_", " ");
function resultTable(data: Json, depth = 0): [string, Json[]] | undefined {
  const entries = Object.entries(data);
  for (const [key, value] of entries)
    if (Array.isArray(value) && value.length && value.every(isRecord))
      return [key, value];
  if (depth < 3) {
    for (const key of ["data", "body", "result"]) {
      const value = data[key];
      if (!isRecord(value)) continue;
      const nested = resultTable(value, depth + 1);
      if (nested) return nested;
    }
  }
  const empty = entries.find(
    ([, value]) => Array.isArray(value) && !value.length,
  );
  return empty ? [empty[0], []] : undefined;
}
function cell(name: string, value: unknown) {
  if (name === "status" && typeof value === "string")
    return <Badge value={value} />;
  if (value === null || value === undefined)
    return <span className="muted">—</span>;
  if (typeof value === "string") return <span className="mono">{value}</span>;
  return <span className="mono">{JSON.stringify(value)}</span>;
}

export function ResultView({
  run,
  schema,
  localize,
}: {
  run: Run | undefined;
  schema?: Schema;
  localize: (value: string) => string;
}) {
  const { t } = useLocale();
  const [output, setOutput] = useState<"table" | "json">("table");
  const [filter, setFilter] = useState("");
  if (!run)
    return (
      <div className="empty">
        <Braces />
        {t("运行后将在这里显示结果。")}
      </div>
    );
  if (!run.result)
    return (
      <div className="empty">
        <Braces />
        {statusLabel(run.status, t)}
        <span>{t("执行进度可在底部日志查看。")}</span>
      </div>
    );
  const data = run.result.data ?? {};
  const table = resultTable(data);
  const records = table?.[1];
  const recordSchema = table
    ? schema?.properties?.[table[0]]?.items
    : undefined;
  const cols = records
    ? Array.from(new Set(records.flatMap((record) => Object.keys(record))))
    : [];
  const preferred = Object.keys(recordSchema?.properties ?? {});
  const columns = [
    ...preferred.filter((key) => cols.includes(key)),
    ...cols.filter((key) => !preferred.includes(key)),
  ];
  const states = [
    ...new Set(
      records?.flatMap((row) =>
        typeof row.status === "string" ? [row.status] : [],
      ),
    ),
  ];
  const rows = records?.filter(
    (row) => !filter || !states.includes(filter) || row.status === filter,
  );
  const metrics = Object.entries(data).filter(
    ([, value]) => typeof value === "number" || typeof value === "boolean",
  );
  return (
    <section className="result-section" aria-label={t("运行结果")}>
      <div className="kpi-strip">
        <div className="kpis">
          {metrics.map(([name, value]) => (
            <div key={name}>
              <span>{localize(fieldLabel(schema, name))}</span>
              <strong>{String(value)}</strong>
            </div>
          ))}
          <div>
            <span>{t("耗时")}</span>
            <strong className="mono">{duration(run)}</strong>
          </div>
        </div>
        <div className="result-controls">
          {output === "table" && states.length > 0 && (
            <select
              aria-label={t("结果状态")}
              value={states.includes(filter) ? filter : ""}
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="">{t("全部状态")}</option>
              {states.map((status) => (
                <option key={status} value={status}>
                  {statusLabel(status, t)}
                </option>
              ))}
            </select>
          )}
          <div className="segment" aria-label={t("结果格式")} role="group">
            <Button
              variant="custom"
              type="button"
              aria-pressed={output === "table"}
              onClick={() => setOutput("table")}
            >
              {t("表格")}
            </Button>
            <Button
              variant="custom"
              type="button"
              aria-pressed={output === "json"}
              onClick={() => setOutput("json")}
            >
              JSON
            </Button>
          </div>
        </div>
      </div>
      <p className="result-summary">{localize(run.result.summary)}</p>
      {output === "table" && records ? (
        <div className="table-wrap">
          {columns.length ? (
            <table>
              <thead>
                <tr>
                  {columns.map((key) => (
                    <th key={key} scope="col">
                      {localize(fieldLabel(recordSchema, key))}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows?.map((row, index) => (
                  <tr key={index}>
                    {columns.map((key) => (
                      <td key={key}>{cell(key, row[key])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="empty condensed">{t("没有结果项")}</p>
          )}
        </div>
      ) : output === "table" ? (
        <dl className="lm-card capability-result-fields">
          {Object.entries(data).map(([name, value]) => (
            <div key={name}>
              <dt>{localize(fieldLabel(schema, name))}</dt>
              <dd>{cell(name, value)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <ResultJson result={run.result} />
      )}
      {run.result.warnings?.map((warning, index) => (
        <p className="warning" key={index}>
          {warning}
        </p>
      ))}
    </section>
  );
}

export function Inspector({
  run,
  contract,
  input,
  dryRun,
  onClose,
  onNotice,
  extensions,
}: {
  run?: Run;
  contract?: Contract;
  input?: Json;
  dryRun: boolean;
  onClose: () => void;
  onNotice: (text: string) => void;
  extensions?: ReactNode;
}) {
  const { t } = useLocale();
  const parityInput = input
    ? publicInput(input, contract?.input_schema)
    : run?.input;
  const cli = contract
    ? `nas-hub run ${contract.fqn} --input '${JSON.stringify(parityInput ?? {}).replaceAll("'", "'\\''")}'${dryRun ? " --dry-run" : ""} --json`
    : undefined;
  const [parity, setParity] = useState<"cli" | "mcp">("cli");
  const mcp = contract
    ? jsonText({
        name: "invoke_action",
        arguments: {
          fqn: contract.fqn,
          input: parityInput ?? {},
          dry_run: dryRun,
        },
      })
    : undefined;
  const command = parity === "cli" ? cli : mcp;
  const copy = async (value: string) =>
    onNotice((await copyText(value)) ? "已复制" : "浏览器未授予剪贴板权限");
  return (
    <aside className="inspector" aria-label={t("检查器")}>
      <div className="inspector-top">
        <strong>{t("检查器")}</strong>
        <Button
          variant="custom"
          className="icon-button"
          type="button"
          title={t("隐藏检查器")}
          aria-label={t("隐藏检查器")}
          onClick={onClose}
        >
          <PanelRightClose />
        </Button>
      </div>
      <section>
        <h2>{t("运行元数据")}</h2>
        {run ? (
          <dl className="metadata">
            <dt>{t("状态")}</dt>
            <dd>
              <Badge value={run.status} />
            </dd>
            <dt>Run ID</dt>
            <dd className="copy-row">
              <code title={run.run_id}>{run.run_id}</code>
              <Button
                variant="custom"
                className="icon-button tight"
                type="button"
                title={t("复制 Run ID")}
                aria-label={t("复制 Run ID")}
                onClick={() => void copy(run.run_id)}
              >
                <Copy />
              </Button>
            </dd>
            <dt>{t("发起者")}</dt>
            <dd className="mono">{run.actor}</dd>
            <dt>{t("模式")}</dt>
            <dd>
              <Tag>{t(run.dry_run ? "预演" : "正式执行")}</Tag>
            </dd>
            <dt>{t("耗时")}</dt>
            <dd className="mono">{duration(run)}</dd>
            {run.approved_by && (
              <>
                <dt>{t("批准人")}</dt>
                <dd className="mono">{run.approved_by}</dd>
              </>
            )}
          </dl>
        ) : (
          <p className="muted">{t("尚未选择运行记录")}</p>
        )}
      </section>
      <section>
        <h2>{t("动作契约")}</h2>
        {contract ? (
          <dl className="metadata">
            <dt>{t("动作")}</dt>
            <dd className="mono break-all">{contract.fqn}</dd>
            <dt>{t("风险")}</dt>
            <dd>
              <Badge value={contract.risk} />
            </dd>
            <dt>{t("超时")}</dt>
            <dd className="mono">{contract.timeout_seconds ?? 300} s</dd>
            <dt>{t("并发键")}</dt>
            <dd className="mono break-all">
              {contract.concurrency_key ?? "—"}
            </dd>
            <dt>{t("并发策略")}</dt>
            <dd className="mono">{contract.concurrency_policy ?? "queue"}</dd>
          </dl>
        ) : (
          <p className="muted">{t("选择动作后查看契约")}</p>
        )}
      </section>
      {command && (
        <section>
          <div className="inspector-tools">
            <h2>{t("CLI / MCP 对等调用")}</h2>
            <Button
              variant="custom"
              className="icon-button tight"
              aria-label={t("复制调用命令")}
              title={t("复制调用命令")}
              type="button"
              onClick={() => void copy(command)}
            >
              <Copy />
            </Button>
          </div>
          <div className="segment" aria-label={t("调用方式")} role="group">
            <Button
              variant="custom"
              type="button"
              aria-pressed={parity === "cli"}
              onClick={() => setParity("cli")}
            >
              CLI
            </Button>
            <Button
              variant="custom"
              type="button"
              aria-pressed={parity === "mcp"}
              onClick={() => setParity("mcp")}
            >
              MCP
            </Button>
          </div>
          <pre className="command mono">{command}</pre>
        </section>
      )}
      {extensions}
    </aside>
  );
}

type DrawerSize = "normal" | "expanded" | "collapsed";
export function LogDrawer({
  run,
  logs,
  streaming,
  expandRevision,
  error,
  onNotice,
}: {
  run?: Run;
  logs: LogEntry[];
  streaming?: string;
  expandRevision: number;
  error?: string;
  onNotice: (text: string) => void;
}) {
  const { t, locale } = useLocale();
  const [stream, setStream] = useState<"all" | LogEntry["stream"]>("all");
  const [size, setSize] = useState<DrawerSize>("normal");
  const [scroll, setScroll] = useState(true);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setSize((previous) => (previous === "collapsed" ? "normal" : previous));
  }, [expandRevision]);
  const filtered = logs.filter(
    (log) => stream === "all" || stream === log.stream,
  );
  useEffect(() => {
    if (scroll && viewport.current)
      viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [logs, scroll, size, stream]);
  return (
    <section className={`terminal terminal-${size}`} aria-label={t("实时日志")}>
      <div className="terminal-bar">
        <div className="terminal-side">
          <SquareTerminal size={14} />
          <strong>{t("执行日志")}</strong>
          {streaming && run?.status !== "pending_approval" ? (
            <span className="terminal-state">
              <span className="dot lm-status-live" />
              {t(
                streaming === "Reconnecting"
                  ? "断线重连"
                  : streaming === "Connecting"
                    ? "连接中"
                    : "实时",
              )}
            </span>
          ) : run ? (
            <Badge value={run.status} />
          ) : null}
          <div
            className="terminal-filter"
            role="group"
            aria-label={t("日志流筛选")}
          >
            {(["all", "stdout", "stderr"] as const).map((name) => (
              <Button
                variant="custom"
                type="button"
                key={name}
                aria-pressed={stream === name}
                className="mono"
                onClick={() => setStream(name)}
              >
                {name === "all" ? t("全部") : name}
              </Button>
            ))}
          </div>
        </div>
        <div className="terminal-side">
          <span className="terminal-redacted">{t("已脱敏")}</span>
          <span className="mono terminal-count">
            {locale === "en"
              ? `${filtered.length} ${filtered.length === 1 ? "line" : "lines"}`
              : `${filtered.length} 行`}
          </span>
          <Button
            variant="custom"
            className="terminal-option"
            type="button"
            aria-pressed={scroll}
            onClick={() => setScroll(!scroll)}
            title={t("自动滚动")}
          >
            {t("自动")}
          </Button>
          <Button
            variant="custom"
            className="icon-button tight"
            type="button"
            title={t("复制日志")}
            aria-label={t("复制日志")}
            disabled={!filtered.length}
            onClick={() =>
              void copyText(
                filtered
                  .map(
                    (entry) => `${entry.ts} ${entry.stream} ${entry.message}`,
                  )
                  .join("\n"),
              ).then((ok) =>
                onNotice(ok ? "已复制日志" : "浏览器未授予剪贴板权限"),
              )
            }
          >
            <Copy />
          </Button>
          <Button
            variant="custom"
            className="icon-button tight"
            type="button"
            title={t(size === "expanded" ? "恢复高度" : "展开日志")}
            aria-label={t(size === "expanded" ? "恢复高度" : "展开日志")}
            onClick={() => setSize(size === "expanded" ? "normal" : "expanded")}
          >
            {size === "expanded" ? <Minimize2 /> : <Maximize2 />}
          </Button>
          <Button
            variant="custom"
            className="icon-button tight terminal-collapse"
            type="button"
            title={t(size === "collapsed" ? "显示日志" : "折叠日志")}
            aria-label={t(size === "collapsed" ? "显示日志" : "折叠日志")}
            aria-expanded={size !== "collapsed"}
            onClick={() =>
              setSize(size === "collapsed" ? "normal" : "collapsed")
            }
          >
            <ChevronDown />
          </Button>
        </div>
      </div>
      {size !== "collapsed" && (
        <div
          className="terminal-body mono"
          ref={viewport}
          role="log"
          aria-live="off"
        >
          {error ? (
            <p className="terminal-error">{error}</p>
          ) : filtered.length ? (
            filtered.map((log, index) => (
              <div className="log-row" key={index}>
                <span className="log-time">{log.ts.slice(11, 23)}</span>
                <span className={`log-stream ${log.stream}`}>{log.stream}</span>
                <span>{log.message}</span>
              </div>
            ))
          ) : (
            <p className="terminal-empty">
              {t(run ? "当前筛选下暂无日志" : "选择一条运行记录以查看日志")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
