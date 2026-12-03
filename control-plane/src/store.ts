import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Invocation, JsonObject, Result, Risk } from "./contracts.js";
import type { Scope } from "./registry.js";
import { ScopedKvStore } from "./kernel/kv.js";
import { NodeStore } from "./nodes/store.js";

export type Status =
  | "pending_approval"
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "rejected";
export const active = (status: Status) =>
  ["pending_approval", "queued", "running"].includes(status);

export interface Identity extends Scope {
  actor: string;
  role: "human_admin" | "agent";
  allow_write?: boolean;
  auto_approve_actions?: string[];
}

export interface Run {
  package_revision?: string;
  node_id?: string;
  node_name?: string;
  run_id: string;
  action: string;
  tool_id: string;
  status: Status;
  risk: Risk;
  actor: string;
  trigger?: Invocation["trigger"];
  dry_run: boolean;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  approved_by: string | null;
  decided_by: string | null;
  input: JsonObject;
  reason?: string;
  result?: Result;
}

interface Job {
  invocation: Invocation;
  revision: string;
  mock: boolean;
  config: JsonObject;
}

const now = () => new Date().toISOString();
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export class Store {
  readonly nodes: NodeStore;
  private readonly db: DatabaseSync;
  private readonly lock: DatabaseSync;
  private readonly key: Buffer;
  private readonly ephemeral = new Map<string, Identity>();

  constructor(
    directory: string,
    identities: { token: string; identity: Identity }[],
  ) {
    const dbDirectory = join(directory, "db");
    mkdirSync(dbDirectory, { recursive: true, mode: 0o700 });
    // A separate SQLite file holds the process lock even while the WAL database remains readable.
    this.lock = new DatabaseSync(join(dbDirectory, "instance.sqlite"), {
      timeout: 0,
    });
    let database: DatabaseSync | undefined;
    try {
      this.lock.exec("BEGIN EXCLUSIVE");
      const keyPath = join(dbDirectory, "run-key");
      try {
        writeFileSync(keyPath, randomBytes(32), { flag: "wx", mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      this.key = readFileSync(keyPath);
      if (this.key.length !== 32)
        throw new Error("Invalid SQLite run encryption key");
      this.db = database = new DatabaseSync(join(dbDirectory, "runs.sqlite"));
      this.db.exec("PRAGMA journal_mode = WAL");
      const version = this.db
        .prepare("PRAGMA user_version")
        .get()?.user_version;
      if (version === 0)
        this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE runs (
          run_id TEXT PRIMARY KEY,
          tool_id TEXT NOT NULL,
          actor TEXT NOT NULL,
          status TEXT NOT NULL,
          public_json TEXT NOT NULL,
          job BLOB,
          created_at TEXT NOT NULL
        );
        CREATE INDEX runs_created ON runs(created_at DESC, run_id DESC);
        CREATE TABLE approvals (
          run_id TEXT PRIMARY KEY REFERENCES runs(run_id),
          requested_at TEXT NOT NULL,
          decided_at TEXT,
          decided_by TEXT,
          decision TEXT
        );
        CREATE TABLE tokens (hash TEXT PRIMARY KEY, identity_json TEXT NOT NULL);
        PRAGMA user_version = 1;
        COMMIT;`);
      else if (version !== 1 && version !== 2 && version !== 3)
        throw new Error("Unsupported database version");
      if (version === 0 || version === 1)
        this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE plugin_kv (plugin_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (plugin_id, key));
        PRAGMA user_version = 2;
        COMMIT;`);
      if (version !== 3) NodeStore.migrate(this.db);
      this.nodes = new NodeStore(this.db);

      this.transaction(() => {
        this.db.exec("DELETE FROM tokens");
        const insert = this.db.prepare("INSERT INTO tokens VALUES (?, ?)");
        for (const { token, identity } of identities)
          insert.run(digest(token), JSON.stringify(identity));
        for (const row of this.db
          .prepare(
            "SELECT run_id FROM runs WHERE status IN ('running', 'queued')",
          )
          .all()) {
          this.finish(String(row.run_id), "failed", {
            ok: false,
            summary: "control_plane_restarted",
          });
        }
      });
    } catch (error) {
      database?.close();
      this.lock.close();
      throw error;
    }
  }

  scopedKv(pluginId: string) {
    return new ScopedKvStore(this.db, pluginId, this.key);
  }

  close() {
    this.db.close();
    this.lock.close();
  }

  registerEphemeralToken(token: string, identity: Omit<Identity, "role">) {
    this.ephemeral.set(digest(token), {
      ...structuredClone(identity),
      role: "agent",
    });
  }

  revokeEphemeralToken(token: string) {
    this.ephemeral.delete(digest(token));
  }

  authenticate(token: string, allowEphemeral = true): Identity | undefined {
    const hash = digest(token);
    const temporary = allowEphemeral ? this.ephemeral.get(hash) : undefined;
    if (temporary) return temporary;
    const encoded = this.db
      .prepare("SELECT identity_json FROM tokens WHERE hash = ?")
      .get(hash)?.identity_json;
    if (typeof encoded !== "string") return;
    const identity = JSON.parse(encoded) as Identity;
    delete identity.auto_approve_actions;
    return identity;
  }

  create(job: Job, run: Run) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(run.run_id));
    const bytes = Buffer.concat([
      cipher.update(JSON.stringify(job)),
      cipher.final(),
    ]);
    this.transaction(() => {
      this.db
        .prepare("INSERT INTO runs VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(
          run.run_id,
          run.tool_id,
          run.actor,
          run.status,
          JSON.stringify(run),
          Buffer.concat([iv, cipher.getAuthTag(), bytes]),
          run.created_at,
        );
      if (run.status === "pending_approval") {
        this.db
          .prepare("INSERT INTO approvals (run_id, requested_at) VALUES (?, ?)")
          .run(run.run_id, run.created_at);
      } else if (run.approved_by) {
        this.db
          .prepare(
            "INSERT INTO approvals (run_id, requested_at, decided_at, decided_by, decision) VALUES (?, ?, ?, ?, 'approved')",
          )
          .run(run.run_id, run.created_at, run.created_at, run.approved_by);
      }
    });
    return run;
  }

  get(runId: string): Run | undefined {
    const encoded = this.db
      .prepare("SELECT public_json FROM runs WHERE run_id = ?")
      .get(runId)?.public_json;
    return typeof encoded === "string"
      ? (JSON.parse(encoded) as Run)
      : undefined;
  }

  list(
    filters: {
      tool?: string;
      action?: string;
      status?: Status;
      node_id?: string;
      limit: number;
      offset: number;
    },
    actor?: string,
  ): Run[] {
    const sql = `
      SELECT public_json FROM runs
      WHERE (? IS NULL OR actor = ?)
        AND (? IS NULL OR tool_id = ?)
        AND (? IS NULL OR json_extract(public_json, '$.action') = ?)
        AND (? IS NULL OR status = ?)
        AND (? IS NULL OR coalesce(json_extract(public_json, '$.node_id'), 'local') = ?)
      ORDER BY created_at DESC, run_id DESC LIMIT ? OFFSET ?`;
    const {
      tool = null,
      action = null,
      status = null,
      node_id = null,
      limit,
      offset,
    } = filters;
    return this.db
      .prepare(sql)
      .all(
        actor ?? null,
        actor ?? null,
        tool,
        tool,
        action,
        action,
        status,
        status,
        node_id,
        node_id,
        limit,
        offset,
      )
      .map((row) => JSON.parse(String(row.public_json)) as Run);
  }

  job(runId: string): Job {
    const sealed = Buffer.from(
      this.db.prepare("SELECT job FROM runs WHERE run_id = ?").get(runId)
        ?.job as Uint8Array,
    );
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.key,
      sealed.subarray(0, 12),
    );
    decipher.setAAD(Buffer.from(runId));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([
        decipher.update(sealed.subarray(28)),
        decipher.final(),
      ]).toString(),
    ) as Job;
  }

  decide(run: Run, actor: string, approve: boolean): Run {
    const updated: Run = {
      ...run,
      status: approve ? "queued" : "rejected",
      approved_by: approve ? actor : null,
      decided_by: actor,
      finished_at: approve ? null : now(),
    };
    this.transaction(() => {
      this.db
        .prepare(
          "UPDATE approvals SET decided_at = ?, decided_by = ?, decision = ? WHERE run_id = ?",
        )
        .run(now(), actor, approve ? "approved" : "rejected", run.run_id);
      this.update(updated);
    });
    return updated;
  }

  start(runId: string) {
    const run: Run = {
      ...this.get(runId)!,
      status: "running",
      started_at: now(),
    };
    this.update(run);
    return run;
  }

  finish(
    runId: string,
    status: "failed" | "succeeded" | "timed_out",
    result: Result,
  ) {
    const run: Run = {
      ...this.get(runId)!,
      status,
      result,
      finished_at: now(),
    };
    this.update(run);
    return run;
  }

  private update(run: Run) {
    this.db
      .prepare(
        `
      UPDATE runs SET status = ?, public_json = ?,
        job = CASE WHEN ? THEN job ELSE NULL END WHERE run_id = ?
    `,
      )
      .run(
        run.status,
        JSON.stringify(run),
        active(run.status) ? 1 : 0,
        run.run_id,
      );
  }

  private transaction(work: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
