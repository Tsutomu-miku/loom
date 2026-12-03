import { useEffect, useState } from "react";
import { ApiError, errorMessage, isActive } from "./api";
import type { Api, LogEntry, Run } from "./api";
import { newerRun } from "./run-rows";

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    function complete() {
      clearTimeout(timer);
      signal.removeEventListener("abort", complete);
      resolve();
    }
    const timer = setTimeout(complete, ms);
    signal.addEventListener("abort", complete, { once: true });
  });
}

export function useRun(
  api: Api,
  id: string | undefined,
  onComplete: () => void,
) {
  const [view, setView] = useState<{
    id: string;
    run?: Run;
    logs: LogEntry[];
    signal: string;
    error?: string;
  }>();
  useEffect(() => {
    if (!id) return;
    const abort = new AbortController();
    const signal = abort.signal;
    let completed = false;
    function complete() {
      if (completed || signal.aborted) return;
      completed = true;
      onComplete();
    }
    const patch = (value: Partial<NonNullable<typeof view>>) =>
      setView((old) =>
        signal.aborted
          ? old
          : {
              ...(old?.id === id ? old : { id, logs: [], signal: "" }),
              ...value,
              ...(value.run && { run: newerRun(old?.run, value.run) }),
            },
      );
    const follow = async () => {
      try {
        const run = await api.run(id, true, signal);
        patch({ run, logs: run.logs ?? [], signal: "" });
        if (!isActive(run.status)) return;
        const pollStatus = async () => {
          while (!signal.aborted && !completed) {
            await delay(1500, signal);
            if (signal.aborted || completed) return;
            try {
              const latest = await api.run(id, false, signal);
              patch({ run: latest });
              if (!isActive(latest.status)) complete();
            } catch {
              // The stream continues independently when a status request fails.
            }
          }
        };
        void pollStatus();
        let cursor = run.log_total ?? 0;
        let backoff = 350;
        while (!signal.aborted) {
          let terminal = false;
          try {
            patch({ signal: "Streaming", error: undefined });
            await api.stream(
              id,
              cursor,
              signal,
              (sequence, entry) => {
                cursor = sequence;
                backoff = 350;
                setView((old) =>
                  !signal.aborted && old?.id === id
                    ? { ...old, logs: [...old.logs.slice(-999), entry] }
                    : old,
                );
              },
              (status) => {
                terminal = !isActive(status);
                setView((old) =>
                  !signal.aborted && old?.id === id && old.run
                    ? { ...old, run: newerRun(old.run, { ...old.run, status }) }
                    : old,
                );
              },
            );
            if (signal.aborted) return;
            const latest = await api.run(id, false, signal);
            patch({ run: latest });
            if (terminal || !isActive(latest.status)) {
              patch({ signal: "" });
              complete();
              return;
            }
          } catch (error) {
            if (signal.aborted) return;
            if (
              error instanceof ApiError &&
              error.status >= 400 &&
              error.status < 500
            )
              throw error;
          }
          patch({ signal: "Reconnecting" });
          await delay(backoff, signal);
          backoff = Math.min(backoff * 2, 5000);
        }
      } catch (error) {
        if (!signal.aborted) patch({ signal: "", error: errorMessage(error) });
      }
    };
    void follow();
    return () => abort.abort();
  }, [api, id, onComplete]);
  return view?.id === id ? view : undefined;
}

export function duration(run: Run | undefined): string {
  if (!run?.started_at || !run.finished_at) return "—";
  const ms = Date.parse(run.finished_at) - Date.parse(run.started_at);
  if (!Number.isFinite(ms) || ms < 0) return "—";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

const relativeTime = {
  "zh-CN": new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" }),
  en: new Intl.RelativeTimeFormat("en", { numeric: "auto" }),
};
export function since(value: string, locale: keyof typeof relativeTime) {
  const formatter = relativeTime[locale];
  const seconds = Math.round((Date.parse(value) - Date.now()) / 1000);
  if (!Number.isFinite(seconds)) return "—";
  if (Math.abs(seconds) < 60) return formatter.format(seconds, "second");
  if (Math.abs(seconds) < 3600)
    return formatter.format(Math.round(seconds / 60), "minute");
  if (Math.abs(seconds) < 86400)
    return formatter.format(Math.round(seconds / 3600), "hour");
  return formatter.format(Math.round(seconds / 86400), "day");
}
