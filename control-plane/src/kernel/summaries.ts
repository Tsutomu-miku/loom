import { addAbortListener } from "node:events";
import { Redactor } from "../secrets.js";
import type {
  Summaries,
  SummaryCard,
  SummaryRegistration,
  SummaryTone,
} from "./types.js";

type Owner = { id: string; active: boolean; secrets: string[] };
type Entry = {
  owner: Owner;
  summary: SummaryRegistration;
  stop: AbortController;
};
const tones = new Set<SummaryTone>(["ok", "warn", "danger", "info", "neutral"]);
const tone = (value?: SummaryTone) =>
  value && tones.has(value) ? value : undefined;

function safeRoute(value: unknown, redact: Redactor) {
  if (typeof value !== "string" || value.length > 240) return;
  if (
    /^\/(?!\/)[a-zA-Z0-9_./-]*$/.test(value) &&
    !value.split("/").some((part) => part === "." || part === "..") &&
    redact.text(value) === value
  )
    return value;
}

export class SummaryRegistry {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly remote?: () => Summaries | undefined) {}

  register(owner: Owner, summary: SummaryRegistration) {
    if (
      !owner.active ||
      typeof summary.id !== "string" ||
      !/^[a-z][a-z0-9._-]{1,64}$/.test(summary.id) ||
      typeof summary.collect !== "function" ||
      (summary.order !== undefined && !Number.isSafeInteger(summary.order))
    )
      throw new Error("Invalid summary registration");
    const key = owner.id + ":" + summary.id;
    if (this.entries.has(key)) throw new Error("Summary ID already registered");
    const entry = {
      owner,
      summary: { ...summary },
      stop: new AbortController(),
    };
    this.entries.set(key, entry);
    return () => this.removeEntry(key, entry);
  }

  private removeEntry(key: string, entry: Entry) {
    if (this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    entry.stop.abort();
  }

  remove(owner: Owner) {
    for (const [key, entry] of this.entries)
      if (entry.owner === owner) this.removeEntry(key, entry);
  }

  forOwner(owner: Owner, includeRemote = true): Summaries {
    return {
      collect: async ({ locale = "zh", timeoutMs = 2500, signal } = {}) => {
        if (!owner.active || signal?.aborted) return [];
        const budget = Number.isFinite(timeoutMs)
          ? Math.max(1, Math.min(8000, Math.trunc(timeoutMs)))
          : 2500;
        const [cards, remote] = await Promise.all([
          Promise.all(
            [...this.entries.values()].map((entry) =>
              this.collectCard(
                entry,
                locale === "en" ? "en" : "zh",
                budget,
                signal,
              ),
            ),
          ),
          includeRemote
            ? (this.remote?.()
                ?.collect({ locale, timeoutMs: budget, signal })
                .catch(() => []) ?? [])
            : [],
        ]);
        return owner.active
          ? [...cards, ...remote]
              .filter((card) => card !== undefined)
              .sort(
                (a, b) =>
                  (a.order ?? 100) - (b.order ?? 100) ||
                  a.pluginId.localeCompare(b.pluginId) ||
                  a.id.localeCompare(b.id),
              )
          : [];
      },
    };
  }

  private async collectCard(
    entry: Entry,
    locale: "zh" | "en",
    budget: number,
    caller?: AbortSignal,
  ): Promise<SummaryCard | undefined> {
    const deadline = new AbortController();
    const signal = AbortSignal.any([
      entry.stop.signal,
      deadline.signal,
      ...(caller ? [caller] : []),
    ]);
    if (signal.aborted) return;
    const timer = setTimeout(() => deadline.abort(), budget);
    let cancel: ReturnType<typeof addAbortListener> | undefined;
    try {
      const aborted = new Promise<undefined>((resolve) => {
        cancel = addAbortListener(signal, () => resolve(undefined));
      });
      const card = await Promise.race([
        aborted,
        Promise.resolve().then(() => {
          signal.throwIfAborted();
          return entry.summary.collect({ locale, signal });
        }),
      ]);
      if (!card || signal.aborted || !entry.owner.active) return;
      const redact = new Redactor(entry.owner.secrets);
      const text = (value: unknown, max = 160) =>
        typeof value === "string"
          ? redact.text(value).trim().slice(0, max)
          : undefined;
      const title = text(card.title);
      if (!title) return;
      const metrics = (Array.isArray(card.metrics) ? card.metrics : [])
        .slice(0, 6)
        .flatMap((metric) => {
          const label = text(metric?.label),
            value = text(metric?.value);
          return label && value !== undefined
            ? [{ label, value, tone: tone(metric.tone) }]
            : [];
        });
      const items = (Array.isArray(card.items) ? card.items : [])
        .slice(0, 5)
        .flatMap((item) => {
          const label = text(item?.label);
          return label
            ? [
                {
                  label,
                  detail: text(item.detail, 240),
                  tone: tone(item.tone),
                  route: safeRoute(item.route, redact),
                },
              ]
            : [];
        });
      const updated =
        typeof card.updatedAt === "string" ? Date.parse(card.updatedAt) : NaN;
      return {
        id: entry.summary.id,
        pluginId: entry.owner.id,
        order: entry.summary.order ?? 100,
        title,
        subtitle: text(card.subtitle, 240),
        route: safeRoute(card.route, redact),
        status: tone(card.status) ?? "neutral",
        metrics,
        items,
        updatedAt: new Date(
          Number.isFinite(updated) ? updated : Date.now(),
        ).toISOString(),
      };
    } catch {
      return;
    } finally {
      cancel?.[Symbol.dispose]();
      clearTimeout(timer);
    }
  }
}
