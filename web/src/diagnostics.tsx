import { Button, Input } from "./ui/controls";
import { useState, useEffect } from "react";
import type { Api, Diagnostic } from "./api";
import { useLocale } from "./locale";

export function DiagnosticsPanel({ api }: { api: Api }) {
  const { t, locale } = useLocale();
  const [open, setOpen] = useState(false);
  const [version, refresh] = useState(0);
  const [records, setRecords] = useState<Diagnostic[]>();
  const [error, setError] = useState(false);
  const [query, search] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setError(false);
    setRecords(undefined);
    void api.diagnostics(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setRecords(data.failures);
      },
      () => {
        if (!controller.signal.aborted) setError(true);
      },
    );
    return () => controller.abort();
  }, [api, open, version]);
  const term = query.trim().replace(/^#/, "").toLowerCase();
  const matches = records?.filter((row) =>
    Object.values(row).some((v) => String(v).toLowerCase().includes(term)),
  );
  return (
    <details
      className="diagnostics"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{t("控制面故障记录")}</summary>
      {open && (
        <>
          <p className="muted">
            {t("仅显示本次启动后最近 200 条故障，按发生时间倒序排列。")}
          </p>
          <div className="filter-bar">
            <Input
              type="search"
              value={query}
              aria-label={t("搜索故障记录")}
              placeholder={t("投递编号、运行编号、插件或错误码")}
              onChange={(event) => search(event.target.value)}
            />
            <Button
              variant="custom"
              type="button"
              className="button"
              onClick={() => refresh((v) => v + 1)}
            >
              {t("刷新记录")}
            </Button>
          </div>
          {error ? (
            <p role="alert">{t("读取故障记录失败")}</p>
          ) : !matches ? (
            <p role="status">{t("加载中…")}</p>
          ) : !matches.length ? (
            <p role="status">{t("没有匹配的故障记录")}</p>
          ) : (
            <ol>
              {matches.map((row, index) => (
                <li key={index}>
                  <time dateTime={row.ts}>
                    {new Date(row.ts).toLocaleString(locale)}
                  </time>
                  <strong>{row.event}</strong>
                  <span>
                    {[
                      row.plugin,
                      row.operation,
                      row.code,
                      row.status,
                      row.durationMs !== undefined && row.durationMs + " ms",
                      row.contextAgeSeconds !== undefined &&
                        t("微信凭据时长") + " " + row.contextAgeSeconds + " s",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {row.deliveryId && <code>#{row.deliveryId}</code>}
                  {row.runId && <code>{row.runId}</code>}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </details>
  );
}
