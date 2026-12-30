import { useEffect, useState } from "react";
import { Bell, ShieldCheck, ArrowUpRight, Bot } from "lucide-react";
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
  bot,
  notifications,
  links,
  go,
}: {
  api: Api;
  nodes: Device[];
  count: number;
  bot?: NavItem;
  notifications: boolean;
  links: NavItem[];
  go: (path: string) => void;
}) {
  const { t } = useLocale();
  const [summary, setSummary] = useState<Summary | null>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!notifications) return;
    const controller = new AbortController();
    const update = () => {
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
  return (
    <section className="overview">
      <h1>{t("总览")}</h1>
      {bot && (
        <form
          className="lm-card"
          onSubmit={(e) => {
            e.preventDefault();
            const draft = String(
              new FormData(e.currentTarget).get("message") ?? "",
            ).trim();
            if (!draft) return;
            try {
              const key = Array.from(
                crypto.getRandomValues(new Uint8Array(16)),
                (b) => b.toString(16).padStart(2, "0"),
              ).join("");
              sessionStorage.setItem(
                "loom:draft:" + key,
                JSON.stringify({ text: draft, at: Date.now() }),
              );
              go(bot.href + "?draft=" + key);
            } catch {
              setError(true);
            }
          }}
        >
          <Bot aria-hidden="true" />
          <input
            className="lm-input"
            name="message"
            maxLength={16000}
            required
            placeholder={t("想让 Loom Bot 帮你做什么？")}
            aria-label="Loom Bot"
          />
          <button className="lm-btn lm-btn-primary">{t("开始对话")}</button>
          {error && <p role="alert">{t("无法保存草稿，请打开对话。")}</p>}
        </form>
      )}
      <div className="overview-grid">
        <button className="lm-card" onClick={() => go("/approvals")}>
          <ShieldCheck />
          {t("待审批")}
          <strong>{count}</strong>
        </button>
        {notifications && (
          <button className="lm-card" onClick={() => go("/inbox")}>
            <Bell />
            {t("需要处理")}
            <strong>
              {summary?.needsAction ?? (summary === null ? t("暂不可用") : "…")}
            </strong>
            {summary?.items
              .filter((row) => row.level === "error")
              .slice(0, 2)
              .map((row) => (
                <span key={row.id}>{row.title}</span>
              ))}
          </button>
        )}
      </div>
      <h2>{t("设备")}</h2>
      <div className="overview-grid">
        {nodes.map((node) => (
          <button
            key={node.id}
            className="lm-card"
            onClick={() =>
              go(node.kind === "remote" ? "/n/" + node.id : "/nodes")
            }
          >
            <span
              className={
                "lm-badge " + (node.status === "online" ? "is-ok" : "is-warn")
              }
            >
              {node.status === "online" ? t("在线") : t("离线")}
            </span>
            {node.name}
            <ArrowUpRight size={16} />
          </button>
        ))}
      </div>
      <h2>{t("常用")}</h2>
      <div className="lm-actions">
        {links.map((item) =>
          item.external ? (
            <a
              key={item.href}
              className="lm-btn"
              href={item.href}
              target="_blank"
              rel="noreferrer"
            >
              {item.label}
            </a>
          ) : (
            <button
              key={item.href}
              className="lm-btn"
              onClick={() => go(item.href)}
            >
              {item.label}
            </button>
          ),
        )}
      </div>
    </section>
  );
}
