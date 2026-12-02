import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { Transform } from "node:stream";
import type { FastifyInstance } from "fastify";

const hour = 3_600_000;
const day = 24 * hour;
export const gb = 1_000_000_000;
export const loopback = (value?: string) =>
  value === "127.0.0.1" || value === "::1" || value === "::ffff:127.0.0.1";

export function accessScope(request: IncomingMessage): "public" | "lan" {
  return loopback(request.socket.remoteAddress) &&
    (request.headers["x-forwarded-for"] !== undefined ||
      request.headers["x-forwarded-proto"] !== undefined)
    ? "public"
    : "lan";
}

export function isHttps(request: IncomingMessage) {
  return (
    Boolean((request.socket as Socket & { encrypted?: boolean }).encrypted) ||
    (loopback(request.socket.remoteAddress) &&
      request.headers["x-forwarded-proto"] === "https")
  );
}

export interface TrafficSettings {
  monthlyQuotaGb: number;
  resetDay: number;
  calibrationOffsetGb: number;
  calibrationPeriod: string;
  warnPct: number;
  criticalPct: number;
  dailySpikeGb: number;
  autoBlockOnQuota: boolean;
}

export const trafficDefaults: TrafficSettings = {
  monthlyQuotaGb: 0,
  resetDay: 1,
  calibrationOffsetGb: 0,
  calibrationPeriod: "",
  warnPct: 75,
  criticalPct: 90,
  dailySpikeGb: 20,
  autoBlockOnQuota: false,
};

// Tencent's mainland billing calendar uses UTC+08:00. The same calendar is
// used for daily reporting, allowance resets and notification deduplication.
const timezone = 8 * hour;
const dateKey = (time: number) =>
  new Date(time + timezone).toISOString().slice(0, 10);

export function billingPeriod(now: number, resetDay: number) {
  const local = new Date(now + timezone);
  const year = local.getUTCFullYear(),
    month = local.getUTCMonth();
  const shift = local.getUTCDate() >= resetDay ? 0 : -1;
  const start = Date.UTC(year, month + shift, resetDay) - timezone;
  const end = Date.UTC(year, month + shift + 1, resetDay) - timezone;
  return {
    id: dateKey(start),
    start,
    end,
    daysRemaining: Math.ceil((end - now) / day),
  };
}

type Bytes = { ingressBytes: number; egressBytes: number };
type Bucket = Bytes & { hour: number; appKey: string };
const empty = (): Bytes => ({ ingressBytes: 0, egressBytes: 0 });
const sum = (row: Bytes) => row.ingressBytes + row.egressBytes;

export class TrafficMeter {
  private readonly db: DatabaseSync;
  private readonly pending = new Map<string, Bucket>();
  private cache?: { start: number; value: Bytes; expires: number };
  private readonly sockets = new Set<() => void>();
  private readonly timer;

  constructor(
    data: string,
    private readonly clock = Date.now,
  ) {
    mkdirSync(data, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(data, "gateway-traffic.sqlite"));
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS traffic (
      hour INTEGER NOT NULL, appKey TEXT NOT NULL, ingressBytes INTEGER NOT NULL, egressBytes INTEGER NOT NULL,
      PRIMARY KEY (hour, appKey)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS gateway_state (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;`);
    this.timer = setInterval(() => {
      this.sockets.forEach((collect) => collect());
      try {
        this.flush();
      } catch (error) {
        console.error(
          "Could not persist gateway traffic",
          error instanceof Error ? error.name : "Error",
        );
      }
    }, 15_000);
    this.timer.unref();
  }

  read<T>(key: string, fallback: T): T {
    const row = this.db
      .prepare("SELECT value FROM gateway_state WHERE key = ?")
      .get(key);
    return row ? (JSON.parse(String(row.value)) as T) : fallback;
  }

  save(key: string, value: unknown) {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO gateway_state (key, value) VALUES (?, ?)",
      )
      .run(key, JSON.stringify(value));
  }

  add(appKey: string, ingressBytes: number, egressBytes: number) {
    if (!(ingressBytes || egressBytes)) return;
    const bucket = Math.floor(this.clock() / hour) * hour;
    const key = bucket + "\n" + appKey;
    const row = this.pending.get(key) ?? { hour: bucket, appKey, ...empty() };
    row.ingressBytes += ingressBytes;
    row.egressBytes += egressBytes;
    this.pending.set(key, row);
  }

  flush() {
    if (!this.pending.size) return;
    const write = this.db
      .prepare(`INSERT INTO traffic(hour, appKey, ingressBytes, egressBytes) VALUES (?, ?, ?, ?)
      ON CONFLICT(hour, appKey) DO UPDATE SET ingressBytes=ingressBytes+excluded.ingressBytes, egressBytes=egressBytes+excluded.egressBytes`);
    this.db.exec("BEGIN");
    try {
      for (const row of this.pending.values())
        write.run(row.hour, row.appKey, row.ingressBytes, row.egressBytes);
      this.db.exec("COMMIT");
      this.pending.clear();
      this.cache = undefined;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  watchSocket(
    socket: Socket,
    request: IncomingMessage,
    head: Buffer,
    ingressKey?: string,
  ) {
    if (!ingressKey && accessScope(request) !== "public") return;
    const key = ingressKey ?? appKey(request, true);
    let incoming = socket.bytesRead,
      outgoing = socket.bytesWritten;
    this.add(key, requestSize(request) + head.length, 0);
    const collect = () => {
      this.add(
        key,
        socket.bytesRead - incoming,
        socket.bytesWritten - outgoing,
      );
      incoming = socket.bytesRead;
      outgoing = socket.bytesWritten;
    };
    this.sockets.add(collect);
    socket.once("close", () => {
      if (this.sockets.delete(collect)) collect();
    });
  }

  private monthTotal(start: number, now: number) {
    if (this.cache?.start !== start || this.cache.expires <= now) {
      const row = this.db
        .prepare(
          `SELECT COALESCE(SUM(ingressBytes),0) AS ingressBytes,
        COALESCE(SUM(egressBytes),0) AS egressBytes FROM traffic WHERE hour >= ?`,
        )
        .get(start);
      this.cache = {
        start,
        value: {
          ingressBytes: Number(row?.ingressBytes),
          egressBytes: Number(row?.egressBytes),
        },
        expires: now + 1000,
      };
    }
    const total = { ...this.cache.value };
    for (const row of this.pending.values())
      if (row.hour >= start) {
        total.ingressBytes += row.ingressBytes;
        total.egressBytes += row.egressBytes;
      }
    return total;
  }

  blocked(settings: TrafficSettings) {
    if (!settings.autoBlockOnQuota || !settings.monthlyQuotaGb) return false;
    const now = this.clock(),
      period = billingPeriod(now, settings.resetDay);
    const adjustment =
      settings.calibrationPeriod === period.id
        ? settings.calibrationOffsetGb
        : 0;
    return (
      sum(this.monthTotal(period.start, now)) + adjustment * gb >=
      settings.monthlyQuotaGb * gb
    );
  }

  report(settings: TrafficSettings, days = 7) {
    const now = this.clock();
    const period = billingPeriod(now, settings.resetDay);
    const today = Math.floor((now + timezone) / day) * day - timezone;
    const window = today - (days - 1) * day;
    const start = Math.min(period.start, window);
    const persisted = this.db
      .prepare("SELECT * FROM traffic WHERE hour >= ? AND hour <= ?")
      .all(start, now) as unknown as Bucket[];
    const daily = new Map<string, number>(
      Array.from({ length: days }, (_, index) => [
        dateKey(window + index * day),
        0,
      ]),
    );
    const apps = new Map<string, Bytes>(),
      todayApps = new Map<string, number>();
    const add = (key: string) => apps.get(key) ?? empty();
    for (const row of [...persisted, ...this.pending.values()]) {
      if (row.hour < start || row.hour > now) continue;
      const date = dateKey(row.hour),
        total = sum(row);
      if (daily.has(date)) daily.set(date, (daily.get(date) ?? 0) + total);
      if (row.hour >= today)
        todayApps.set(row.appKey, (todayApps.get(row.appKey) ?? 0) + total);
      if (row.hour < period.start) continue;
      const app = add(row.appKey);
      app.ingressBytes += row.ingressBytes;
      app.egressBytes += row.egressBytes;
      apps.set(row.appKey, app);
    }
    const totals = this.monthTotal(period.start, now);
    const estimatedCloudEgressBytes = sum(totals);
    const offsetGb =
      period.id === settings.calibrationPeriod
        ? settings.calibrationOffsetGb
        : 0;
    const usedBytes = Math.max(
      0,
      estimatedCloudEgressBytes + Math.round(offsetGb * gb),
    );
    const quotaBytes = Math.round(settings.monthlyQuotaGb * gb);
    const usedPct = quotaBytes ? (usedBytes / quotaBytes) * 100 : null;
    const elapsedDays = Math.max(1, (now - period.start) / day);
    const appRows = [...apps]
      .map(([appKey, value]) => ({ appKey, ...value, bytes: sum(value) }))
      .sort((a, b) => b.bytes - a.bytes);
    return {
      ...totals,
      estimatedCloudEgressBytes,
      usedBytes,
      quotaBytes,
      usedPct,
      projectedBytes: Math.round(
        (usedBytes * (period.end - period.start)) / day / elapsedDays,
      ),
      remainingBytes: quotaBytes ? Math.max(0, quotaBytes - usedBytes) : null,
      period,
      settings: { ...settings, calibrationOffsetGb: offsetGb },
      daily: [...daily].map(([date, bytes]) => ({ date, bytes })),
      apps: appRows,
      today: {
        date: dateKey(today),
        bytes: daily.get(dateKey(today)) ?? 0,
        apps: [...todayApps]
          .map(([appKey, bytes]) => ({ appKey, bytes }))
          .sort((a, b) => b.bytes - a.bytes),
      },
      blocked: this.blocked(settings),
      level:
        usedPct === null
          ? "unconfigured"
          : usedPct >= 100
            ? "exceeded"
            : usedPct >= settings.criticalPct
              ? "critical"
              : usedPct >= settings.warnPct
                ? "warning"
                : "normal",
    };
  }

  close() {
    clearInterval(this.timer);
    this.sockets.forEach((collect) => collect());
    this.sockets.clear();
    try {
      this.flush();
    } finally {
      this.db.close();
    }
  }
}

const proxyPattern = /^\/proxy\/([a-z0-9][a-z0-9-]{1,31})(?:\/|$)/;
function appKey(request: IncomingMessage, upgrade = false) {
  const path = request.url?.split("?", 1)[0] ?? "";
  const slug = proxyPattern.exec(path)?.[1];
  return slug
    ? "proxy:" + slug
    : upgrade && /^\/api\/v1\/terminal\/(?:connect|ws)(?:\/|$)/.test(path)
      ? "loom:terminal"
      : "loom:web";
}
const size = (data: unknown, encoding?: string) =>
  typeof data === "string"
    ? Buffer.byteLength(
        data,
        Buffer.isEncoding(encoding ?? "")
          ? (encoding as BufferEncoding)
          : "utf8",
      )
    : ArrayBuffer.isView(data)
      ? data.byteLength
      : 0;
const requestSize = (request: IncomingMessage) =>
  size(
    (request.method ?? "GET") +
      " " +
      (request.url ?? "/") +
      " HTTP/" +
      request.httpVersion +
      "\r\n" +
      request.rawHeaders.reduce(
        (lines, value, index) =>
          index % 2 || /^x-loom-edge-/i.test(value)
            ? lines
            : lines + value + ": " + request.rawHeaders[index + 1] + "\r\n",
        "",
      ) +
      "\r\n",
  );
const responseSize = (response: ServerResponse) =>
  size(
    `HTTP/1.1 ${response.statusCode} ${response.statusMessage ?? ""}\r\n` +
      Object.entries(response.getHeaders())
        .flatMap(([key, values]) =>
          [values].flat().map((value) => key + ": " + String(value) + "\r\n"),
        )
        .join("") +
      "\r\n",
  );

export function meterRequest(
  meter: TrafficMeter,
  key: string,
  raw: IncomingMessage,
  response: ServerResponse,
) {
  meter.add(key, requestSize(raw), 0);
  const write = response.write,
    end = response.end;
  response.write = function (
    this: ServerResponse,
    ...args: Parameters<typeof write>
  ) {
    meter.add(
      key,
      0,
      size(args[0], typeof args[1] === "string" ? args[1] : undefined),
    );
    return Reflect.apply(write, this, args) as boolean;
  } as typeof write;
  response.end = function (
    this: ServerResponse,
    ...args: Parameters<typeof end>
  ) {
    meter.add(
      key,
      0,
      size(args[0], typeof args[1] === "string" ? args[1] : undefined),
    );
    return Reflect.apply(end, this, args) as ServerResponse;
  } as typeof end;
  const finish = () => {
    if (response.headersSent) meter.add(key, 0, responseSize(response));
  };
  response.once("close", finish);
  return (bytes: number) => meter.add(key, bytes, 0);
}

export function meterHttp(app: FastifyInstance, meter: TrafficMeter) {
  const inbound = new WeakMap<IncomingMessage, (bytes: number) => void>();
  app.addHook("onRequest", (request, reply, done) => {
    const raw = request.raw;
    if (accessScope(raw) === "public")
      inbound.set(raw, meterRequest(meter, appKey(raw), raw, reply.raw));
    done();
  });
  app.addHook("preParsing", (request, _, payload, done) => {
    const record = inbound.get(request.raw);
    if (!record) {
      done(null, payload);
      return;
    }
    const pass = new Transform({
      transform(chunk: Buffer, _, callback) {
        pass.receivedEncodedLength += chunk.length;
        record(chunk.length);
        callback(null, chunk);
      },
    }) as Transform & { receivedEncodedLength: number };
    pass.receivedEncodedLength = 0;
    request.raw.once("aborted", () => pass.destroy());
    payload.on("error", (error) => pass.destroy(error));
    done(null, payload.pipe(pass));
  });
  return inbound;
}
