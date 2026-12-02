import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Config } from "../config.js";
import { HubError } from "../errors.js";
import { billingPeriod, TrafficMeter, trafficDefaults } from "./traffic.js";
import { resolveTarget, targetUrl } from "./targets.js";
import { dial } from "./transport.js";

const maxSessions = 256;
export const sessionAge = 7200;
export const proxyCookie = "loom_proxy_session";
export const portTicketPath = "/.well-known/loom-proxy-ticket";
export const publicPortSchema = z
  .number()
  .int()
  .min(1024)
  .max(65535)
  .refine(
    (port) =>
      ![2375, 2376, 3080, 3081, 3082, 3090, 13081, 13082].includes(port),
  );
export const slugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}$/);
export const appSchema = z
  .object({
    slug: slugSchema,
    name: z.string().trim().min(1).max(100),
    targetUrl: z.string().trim().max(512),
    ingressMode: z.enum(["path", "port"]).default("path"),
    publicPort: publicPortSchema.optional(),
    authMode: z.enum(["loom", "native"]).optional(),
    enabled: z.boolean().default(true),
    allowPublic: z.boolean().default(false),
    stripPrefix: z.boolean().default(true),
    insecureTls: z.boolean().default(false),
    preserveHost: z.boolean().default(false),
    highBandwidth: z.boolean().default(false),
    notes: z.string().trim().max(1000).default(""),
  })
  .strict()
  .superRefine((app, ctx) => {
    if ((app.ingressMode === "port") !== (app.publicPort !== undefined))
      ctx.addIssue({
        code: "custom",
        path: ["publicPort"],
        message: "A public port is required only in port mode",
      });
    if (app.ingressMode === "path" && app.authMode === "native")
      ctx.addIssue({
        code: "custom",
        path: ["authMode"],
        message: "Path mode requires Loom login",
      });
  })
  .transform((app) => ({
    ...app,
    authMode:
      app.authMode ??
      (app.ingressMode === "port" ? ("native" as const) : ("loom" as const)),
  }));
export type ProxyApplication = z.infer<typeof appSchema>;
const settingsSchema = z
  .object({
    publicEnabled: z.boolean(),
    monthlyQuotaGb: z.number().finite().min(0).max(1_000_000),
    resetDay: z.number().int().min(1).max(28),
    calibrationOffsetGb: z.number().finite().min(-1_000_000).max(1_000_000),
    warnPct: z.number().min(1).max(99),
    criticalPct: z.number().min(1).max(99),
    dailySpikeGb: z.number().finite().min(0).max(1_000_000),
    autoBlockOnQuota: z.boolean(),
  })
  .strict()
  .partial();
const defaultSettings = { ...trafficDefaults, publicEnabled: false };
const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const safeActor = (actor: string) =>
  actor.replace(/[^a-zA-Z0-9_.:-]/g, "").slice(0, 96);

export class Gateway {
  private config;
  private readonly applications: Map<string, ProxyApplication>;
  private readonly sessions = new Map<
    string,
    { actor: string; browserId: string; expires: number; token: string }
  >();
  private readonly byBrowser = new Map<string, string>();
  private readonly portTickets = new Map<
    string,
    { app: ProxyApplication; parent: string; expires: number }
  >();
  private readonly portSessions = new Map<
    string,
    { app: ProxyApplication; parent: string; expires: number }
  >();
  private readonly transports = new Set<{
    slug: string;
    public: boolean;
    session: string | undefined;
    close: () => void;
  }>();
  private readonly deniedAt = new Map<string, number>();
  private readonly timer;

  constructor(
    readonly meter: TrafficMeter,
    private readonly clock = Date.now,
    readonly edge?: Config["edgeIngress"],
  ) {
    this.config = meter.read("settings", defaultSettings);
    this.applications = new Map(
      meter.read<unknown[]>("apps", []).map((row) => {
        const app = appSchema.parse(row);
        return [app.slug, app];
      }),
    );
    this.timer = setInterval(() => {
      this.collectExpired();
      if (this.meter.blocked(this.config))
        this.stopConnections((link) => link.public);
    }, 2000);
    this.timer.unref();
  }

  list() {
    return [...this.applications.values()].map((app) => ({ ...app }));
  }
  get(slug: string) {
    return this.applications.get(slug);
  }
  atPort(port: number) {
    return [...this.applications.values()].find(
      (app) => app.publicPort === port,
    );
  }
  entryUrl(app: ProxyApplication) {
    return app.ingressMode === "path"
      ? "/proxy/" + app.slug + "/"
      : this.edge &&
          "https://" + this.edge.hostname + ":" + app.publicPort + "/";
  }
  publicAllowed(app: ProxyApplication) {
    return (
      this.config.publicEnabled &&
      app.allowPublic &&
      !this.meter.blocked(this.config)
    );
  }

  status(days = 7) {
    this.collectExpired();
    return {
      publicEnabled: this.config.publicEnabled,
      activeSessions: this.sessions.size + this.portSessions.size,
      traffic: this.traffic(days),
    };
  }

  traffic(days = 7) {
    return this.meter.report(this.config, days === 30 ? 30 : 7);
  }

  updateSettings(input: unknown, actor: string) {
    const update = settingsSchema.parse(input);
    const next = { ...this.config, ...update };
    if (next.warnPct >= next.criticalPct)
      throw new HubError(422, "Warning must be below critical threshold");
    if ("calibrationOffsetGb" in update)
      next.calibrationPeriod = billingPeriod(this.clock(), next.resetDay).id;
    else if (next.resetDay !== this.config.resetDay) {
      next.calibrationPeriod = "";
      next.calibrationOffsetGb = 0;
    }
    this.meter.save("settings", next);
    this.config = next;
    if (!next.publicEnabled || this.meter.blocked(next))
      this.stopConnections((link) => link.public);
    this.audit("settings.updated", actor);
    return this.status();
  }

  async put(input: unknown, actor: string) {
    const app = appSchema.parse(input);
    const target = targetUrl(app.targetUrl);
    await resolveTarget(target);
    if (
      app.publicPort !== undefined &&
      this.atPort(app.publicPort)?.slug !== undefined &&
      this.atPort(app.publicPort)?.slug !== app.slug
    )
      throw new HubError(409, "The public port is already registered");
    if (!this.applications.has(app.slug) && this.applications.size >= 100)
      throw new HubError(409, "The proxy application limit has been reached");
    this.meter.save("apps", [
      ...this.list().filter((row) => row.slug !== app.slug),
      app,
    ]);
    this.applications.set(app.slug, app);
    this.stopConnections((link) => link.slug === app.slug);
    this.audit("application.updated", actor, app.slug);
    return { ...app };
  }

  remove(slug: string, actor: string) {
    this.meter.save(
      "apps",
      this.list().filter((app) => app.slug !== slug),
    );
    this.applications.delete(slug);
    this.stopConnections((link) => link.slug === slug);
    this.audit("application.removed", actor, slug);
    return { removed: true };
  }

  async test(slug: string) {
    const app = this.get(slug);
    if (!app) throw new HubError(404, "Proxy application unavailable");
    const target = targetUrl(app.targetUrl);
    const pinned = await resolveTarget(target);
    const started = this.clock();
    return new Promise<{
      reachable: boolean;
      httpStatus?: number;
      latencyMs?: number;
    }>((resolve) => {
      const call = dial(target, pinned, app.insecureTls, {
        method: "HEAD",
        path: target.pathname,
      });
      call.setTimeout(4500, () => call.destroy());
      call.once("response", (response) => {
        response.destroy();
        resolve({
          reachable: true,
          httpStatus: response.statusCode,
          latencyMs: this.clock() - started,
        });
      });
      call.once("error", () => resolve({ reachable: false }));
      call.end();
    });
  }

  issue(actor: string, browserId: string, renew: boolean) {
    this.collectExpired();
    const key = actor + ":" + browserId;
    const old = this.byBrowser.get(key);
    const current = old && this.sessions.get(old);
    if (current) {
      current.expires = this.clock() + sessionAge * 1000;
      return current.token;
    }
    if (renew) throw new HubError(409, "Proxy session must be opened again");
    if (this.sessions.size >= maxSessions)
      throw new HubError(429, "Too many active proxy sessions");
    const token = randomBytes(32).toString("hex"),
      digest = hash(token);
    this.sessions.set(digest, {
      actor,
      browserId,
      token,
      expires: this.clock() + sessionAge * 1000,
    });
    this.byBrowser.set(key, digest);
    this.audit("session.issued", actor);
    return token;
  }

  approve(token?: string) {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return;
    const digest = hash(token);
    const session = this.sessions.get(digest);
    if (session && session.expires > this.clock()) return digest;
    if (session) this.expire(digest);
  }

  issuePortTicket(slug: string, actor: string, browserId: string) {
    const app = this.get(slug);
    const url = app && this.entryUrl(app);
    if (
      !app?.enabled ||
      app.ingressMode !== "port" ||
      app.authMode !== "loom" ||
      !url ||
      !this.publicAllowed(app)
    )
      throw new HubError(404, "Proxy application unavailable");
    this.collectExpired();
    const parent = this.byBrowser.get(actor + ":" + browserId);
    if (!parent)
      throw new HubError(409, "An active Loom proxy session is required");
    if (this.portTickets.size >= maxSessions)
      throw new HubError(429, "Too many active proxy tickets");
    const token = randomBytes(32).toString("hex");
    this.portTickets.set(hash(token), {
      app,
      parent,
      expires: this.clock() + 30_000,
    });
    return { entry: url, ticket: token };
  }

  redeemPortTicket(app: ProxyApplication, token: string) {
    this.collectExpired();
    if (!/^[a-f0-9]{64}$/.test(token) || this.portSessions.size >= maxSessions)
      return;
    const digest = hash(token);
    const ticket = this.portTickets.get(digest);
    if (!ticket || ticket.app !== app) return;
    this.portTickets.delete(digest);
    const parent = this.sessions.get(ticket.parent);
    if (!parent) return;
    const session = randomBytes(32).toString("hex");
    this.portSessions.set(hash(session), {
      app,
      parent: ticket.parent,
      expires: this.clock() + sessionAge * 1000,
    });
    this.audit("port-session.issued", parent.actor, app.slug);
    return session;
  }

  approvePort(app: ProxyApplication, token?: string) {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return;
    const digest = hash(token);
    const session = this.portSessions.get(digest);
    if (
      session?.app === app &&
      session.expires > this.clock() &&
      (this.sessions.get(session.parent)?.expires ?? 0) > this.clock()
    )
      return digest;
  }

  revoke(actor: string, browserId: string) {
    const digest = this.byBrowser.get(actor + ":" + browserId);
    if (digest) this.expire(digest);
    this.audit("session.revoked", actor);
  }

  revokeAll(actor: string) {
    const count = this.sessions.size + this.portSessions.size;
    for (const id of this.sessions.keys()) this.expire(id);
    this.audit("sessions.revoked", actor);
    return { count };
  }

  observe(
    slug: string,
    isPublic: boolean,
    session: string | undefined,
    close: () => void,
  ) {
    const link = { slug, public: isPublic, session, close };
    this.transports.add(link);
    return () => this.transports.delete(link);
  }

  private expire(digest: string) {
    const session = this.sessions.get(digest);
    if (!session) return;
    this.byBrowser.delete(session.actor + ":" + session.browserId);
    this.sessions.delete(digest);
    this.stopConnections((link) => link.session === digest);
    for (const [id, session] of this.portSessions)
      if (session.parent === digest) this.expirePort(id);
    for (const [id, ticket] of this.portTickets)
      if (ticket.parent === digest) this.portTickets.delete(id);
  }
  private expirePort(id: string) {
    this.portSessions.delete(id);
    this.stopConnections((link) => link.session === id);
  }
  private collectExpired() {
    const now = this.clock();
    for (const [id, session] of this.sessions)
      if (session.expires <= now) this.expire(id);
    for (const [id, session] of this.portSessions)
      if (session.expires <= now || this.get(session.app.slug) !== session.app)
        this.expirePort(id);
    for (const [id, ticket] of this.portTickets)
      if (ticket.expires <= now || this.get(ticket.app.slug) !== ticket.app)
        this.portTickets.delete(id);
  }
  private stopConnections(
    match: (link: {
      slug: string;
      public: boolean;
      session: string | undefined;
    }) => boolean,
  ) {
    for (const link of this.transports) if (match(link)) link.close();
  }

  denied(reason: string) {
    const now = this.clock();
    if (now - (this.deniedAt.get(reason) ?? -60_000) < 60_000) return;
    this.deniedAt.set(reason, now);
    this.audit("access.denied." + reason);
  }

  private audit(type: string, actor?: string, slug?: string) {
    const recent = this.meter.read<object[]>("audit", []).slice(-199);
    this.meter.save("audit", [
      ...recent,
      {
        at: this.clock(),
        type,
        ...(actor && { actor: safeActor(actor) }),
        ...(slug && { slug }),
      },
    ]);
  }

  stop() {
    clearInterval(this.timer);
    this.stopConnections(() => true);
  }

  close() {
    this.meter.close();
  }
}
