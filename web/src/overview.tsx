import { Button, Input } from "./ui/controls";
import { useEffect, useState } from "react";
import {
  Inbox,
  ShieldCheck,
  ArrowUpRight,
  Sparkles,
  Server,
  Activity,
  Boxes,
  Workflow,
  Clock,
  BookOpen,
  ArrowUp,
  LayoutGrid,
  Bell,
  Search,
} from "lucide-react";
import { useLocale } from "./locale";
import type { Api, Device } from "./api";
import type { NavItem } from "./workspace-navigation";
type Summary = {
  count: number;
  needsAction: number;
  items: { id: string; title: string; level: string }[];
};

export function Overview({
  api,
  nodes,
  count,
  first,
  dashboard,
  bot,
  notifications,
  links,
  go,
}: {
  api: Api;
  nodes: Device[];
  count: number;
  first?: string;
  dashboard?: string;
  bot?: NavItem;
  notifications: boolean;
  links: NavItem[];
  go: (path: string) => void;
}) {
  const { t, locale } = useLocale();
  const [summary, setSummary] = useState<Summary | null>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!notifications) return;
    const controller = new AbortController();
    const update = () => {
      if (document.hidden) return;
      void api
        .pluginFetch(
          "notification-center",
          "unread",
          undefined,
          controller.signal,
        )
        .then(
          (value) => {
            if (!controller.signal.aborted) setSummary(value as Summary);
          },
          () => {
            if (!controller.signal.aborted) setSummary(null);
          },
        );
    };
    update();
    const timer = setInterval(update, 30000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [notifications, api]);

  type Host = {
    raidDegraded: boolean;
    metrics?: {
      cpu: { pct: number };
      memory?: { pct: number };
      temperature: { primaryC: number };
    };
  };
  const [host, setHost] = useState<Host | null>();
  useEffect(() => {
    if (!dashboard) return;
    const c = new AbortController();
    let reading = false;
    const poll = async () => {
      if (document.hidden || reading) return;
      reading = true;
      try {
        const data = await api.pluginFetch(
          "nas-dashboard",
          "status",
          undefined,
          c.signal,
        );
        if (!c.signal.aborted) setHost(data as Host);
      } catch {
        if (!c.signal.aborted) setHost(null);
      } finally {
        reading = false;
      }
    };
    void poll();
    const timer = setInterval(poll, 15000);
    return () => {
      c.abort();
      clearInterval(timer);
    };
  }, [api, dashboard]);
  const tr = (zh: string, en: string) => (locale === "en" ? en : zh);
  const open = (text: string) => {
    const draft = text.trim();
    if (!bot || !draft) return;
    try {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
      sessionStorage.setItem(
        "loom:draft:" + key,
        JSON.stringify({ text: draft, at: Date.now() }),
      );
      go(bot.href + "?draft=" + key);
    } catch {
      setError(true);
    }
  };
  const online = nodes.filter((n) => n.status === "online").length;
  const metrics = host?.metrics;
  const alerts =
    summary?.items
      .filter((r) => r.level === "error" || r.level === "warn")
      .slice(0, 2) ?? [];
  const shortcuts: Record<string, [typeof Boxes, string]> = {
    "docker-manager": [Boxes, tr("容器与镜像", "Containers and images")],
    "task-board": [LayoutGrid, tr("查看任务进度", "Track work")],
    workflows: [Workflow, tr("编排自动化流程", "Automation studio")],
    scheduler: [Clock, tr("计划与执行记录", "Schedules and runs")],
    memory: [BookOpen, tr("搜索与整理知识", "Search your knowledge")],
    subscriptions: [Clock, tr("费用与续订", "Costs and renewals")],
    "reverse-proxy": [Server, tr("域名与流量", "Domains and traffic")],
  };
  return (
    <section className="overview">
      <header>
        <h1>{t("总览")}</h1>
        <p>
          {tr(
            online + " / " + nodes.length + " 个节点在线",
            online + " / " + nodes.length + " nodes online",
          )}{" "}
          · {tr(count + " 项待审批", count + " pending approvals")}
          {summary &&
            " · " +
              tr(
                summary.needsAction + " 条通知需处理",
                summary.needsAction + " alerts need attention",
              )}
        </p>
      </header>
      {bot && (
        <form
          className="overview-ask"
          onSubmit={(e) => {
            e.preventDefault();
            open(String(new FormData(e.currentTarget).get("message") ?? ""));
          }}
        >
          <svg
            className="loom-weave"
            aria-hidden="true"
            viewBox="0 0 480 170"
            preserveAspectRatio="none"
          >
            {Array.from({ length: 25 }, (_, i) => (
              <path
                key={i}
                d={
                  "M0 " +
                  (155 + i) +
                  " C155 " +
                  (168 - i * 4) +
                  " 190 " +
                  (-105 + i * 11) +
                  " 345 " +
                  (65 + i * 2) +
                  " S480 " +
                  (35 - i * 4) +
                  " 545 " +
                  (20 + i * 3)
                }
              />
            ))}
          </svg>
          <div>
            <Sparkles size={22} />
            <Input
              name="message"
              maxLength={16000}
              required
              placeholder={t("想让 Loom Bot 帮你做什么？")}
              aria-label="Loom Bot"
            />
          </div>
          <div>
            {[
              [Activity, tr("主机巡检", "Check host")],
              [Bell, tr("查看近期告警", "Recent alerts")],
              [Search, tr("检索记忆", "Search memory")],
            ].map((pair) => {
              const [Icon, label] = pair as [typeof Activity, string];
              return (
                <Button
                  variant="custom"
                  type="button"
                  key={label}
                  onClick={() => open(label)}
                >
                  <Icon size={14} />
                  {label}
                </Button>
              );
            })}
            <Button variant="custom" type="submit" aria-label={t("开始对话")}>
              <ArrowUp size={20} />
            </Button>
          </div>
          {error && <p role="alert">{t("无法保存草稿，请打开对话。")}</p>}
        </form>
      )}
      <div className="overview-grid">
        <Button
          variant="custom"
          className={"overview-tile" + (count ? " attention" : "")}
          onClick={() => go("/approvals")}
        >
          <span>
            <ShieldCheck />
            {t("待审批")}
            <ArrowUpRight />
          </span>
          <strong>{count}</strong>
          <small>
            {first || tr("当前没有待审批事项", "Nothing awaiting approval")}
          </small>
        </Button>
        {notifications && (
          <Button
            variant="custom"
            className="overview-tile"
            onClick={() => go("/inbox")}
          >
            <span>
              <Inbox />
              {t("收件箱")}
              <ArrowUpRight />
            </span>
            <strong>
              {summary?.count ?? "—"} <em>{tr("未读", "unread")}</em>
            </strong>
            <small>
              {summary
                ? tr(
                    summary.needsAction + " 条需要处理",
                    summary.needsAction + " need attention",
                  )
                : summary === null
                  ? t("暂不可用")
                  : "…"}
            </small>
            {alerts.map((r) => (
              <small className="overview-alert" key={r.id}>
                {r.title}
              </small>
            ))}
          </Button>
        )}
        {dashboard && (
          <Button
            variant="custom"
            className="overview-tile"
            onClick={() => go(dashboard)}
          >
            <span>
              <Activity />
              {tr("主机健康", "Host health")}
              <ArrowUpRight />
            </span>
            <strong>
              {metrics?.cpu?.pct != null
                ? Math.round(metrics.cpu.pct) + "%"
                : "—"}{" "}
              <em>CPU</em>
            </strong>
            {(
              [
                ["CPU", metrics?.cpu?.pct, "%"],
                [tr("内存", "RAM"), metrics?.memory?.pct, "%"],
                [tr("温度", "Temp"), metrics?.temperature?.primaryC, "°C"],
              ] as const
            ).map(([name, value, unit]) => (
              <small key={name} className="meter-line">
                {name}
                <i>
                  <b
                    style={{
                      width: Math.max(0, Math.min(100, value ?? 0)) + "%",
                    }}
                  />
                </i>
                {value != null ? Math.round(value) + unit : "—"}
              </small>
            ))}
            <small className={host?.raidDegraded ? "overview-alert" : ""}>
              {!metrics
                ? t("暂不可用")
                : host?.raidDegraded
                  ? tr("RAID 降级", "RAID degraded")
                  : tr("RAID 未检测到降级", "No RAID degradation detected")}
            </small>
          </Button>
        )}
        <section className="overview-tile">
          <span>
            <Server />
            {tr("节点状态", "Nodes")}
          </span>
          <strong>
            {online}{" "}
            <em>
              / {nodes.length} {t("在线")}
            </em>
          </strong>
          {nodes.map((n) => (
            <Button
              variant="custom"
              className="node-link"
              key={n.id}
              onClick={() => go(n.kind === "remote" ? "/n/" + n.id : "/nodes")}
            >
              <i data-online={n.status === "online"} />
              <span>{n.name}</span>
              <small>
                {n.status !== "online"
                  ? t("离线")
                  : n.latencyMs == null
                    ? t("在线")
                    : n.latencyMs + " ms"}
              </small>
            </Button>
          ))}
        </section>
      </div>
      {!!links.length && (
        <>
          <h2>{tr("常用入口", "Quick access")}</h2>
          <div className="overview-links" data-size={links.length}>
            {links.map((item) => {
              const [Icon, detail] = shortcuts[item.id] ?? [
                LayoutGrid,
                item.groupLabel || tr("打开工作区", "Open workspace"),
              ];
              const content = (
                <>
                  <Icon />
                  <span>
                    {item.label}
                    <small>{detail}</small>
                  </span>
                  <ArrowUpRight />
                </>
              );
              return item.external ? (
                <a
                  key={item.href}
                  href={item.href}
                  target="_blank"
                  rel="noreferrer"
                >
                  {content}
                </a>
              ) : (
                <Button
                  variant="custom"
                  key={item.href}
                  onClick={() => go(item.href)}
                >
                  {content}
                </Button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
