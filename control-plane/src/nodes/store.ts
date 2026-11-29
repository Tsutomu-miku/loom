import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export interface NodeRecord {
  id: string;
  name: string;
  tags: string[];
  createdAt: string;
  lastSeenAt: string | null;
  hostname: string | null;
  os: string | null;
  arch: string | null;
  version: string | null;
}

type Metadata = Record<"hostname" | "os" | "arch" | "version", string>;

export class NodeStore {
  constructor(private readonly db: DatabaseSync) {}

  static migrate(db: DatabaseSync) {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS nodes (
        node_id TEXT PRIMARY KEY, name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE, tags_json TEXT NOT NULL,
        created_at TEXT NOT NULL, last_seen_at TEXT,
        last_hostname TEXT, last_os TEXT, last_arch TEXT, last_version TEXT,
        revoked_at TEXT
      );
      PRAGMA user_version = 3;
      COMMIT;`);
  }

  private row(raw: Record<string, unknown>): NodeRecord {
    return {
      id: String(raw.node_id),
      name: String(raw.name),
      tags: JSON.parse(String(raw.tags_json)) as string[],
      createdAt: String(raw.created_at),
      lastSeenAt: raw.last_seen_at as string | null,
      hostname: raw.last_hostname as string | null,
      os: raw.last_os as string | null,
      arch: raw.last_arch as string | null,
      version: raw.last_version as string | null,
    };
  }

  list() {
    return this.db
      .prepare(
        "SELECT * FROM nodes WHERE revoked_at IS NULL ORDER BY created_at, node_id",
      )
      .all()
      .map((raw) => this.row(raw));
  }

  get(id: string) {
    const raw = this.db
      .prepare("SELECT * FROM nodes WHERE node_id = ? AND revoked_at IS NULL")
      .get(id);
    return raw && this.row(raw);
  }

  authenticate(token: string) {
    const hash = createHash("sha256").update(token).digest("hex");
    return this.db
      .prepare(
        "SELECT node_id FROM nodes WHERE token_hash = ? AND revoked_at IS NULL",
      )
      .get(hash)?.node_id as string | undefined;
  }

  create(id: string, name: string, tags: string[], token: string) {
    const hash = createHash("sha256").update(token).digest("hex");
    this.db
      .prepare(
        `INSERT INTO nodes (node_id, name, tags_json, created_at, token_hash)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET
        name = excluded.name, tags_json = excluded.tags_json, created_at = excluded.created_at,
        token_hash = excluded.token_hash, revoked_at = NULL, last_seen_at = NULL,
        last_hostname = NULL, last_os = NULL, last_arch = NULL, last_version = NULL
      WHERE nodes.revoked_at IS NOT NULL`,
      )
      .run(id, name, JSON.stringify(tags), new Date().toISOString(), hash);
  }

  rotate(id: string, token: string) {
    const hash = createHash("sha256").update(token).digest("hex");
    this.db
      .prepare(
        "UPDATE nodes SET token_hash = ? WHERE node_id = ? AND revoked_at IS NULL",
      )
      .run(hash, id);
  }

  revoke(id: string) {
    this.db
      .prepare(
        "UPDATE nodes SET revoked_at = ? WHERE node_id = ? AND revoked_at IS NULL",
      )
      .run(new Date().toISOString(), id);
  }

  update(id: string, name: string, tags: string[]) {
    this.db
      .prepare(
        "UPDATE nodes SET name = ?, tags_json = ? WHERE node_id = ? AND revoked_at IS NULL",
      )
      .run(name, JSON.stringify(tags), id);
  }

  seen(id: string, meta?: Metadata) {
    const ts = new Date().toISOString();
    if (meta) {
      this.db
        .prepare(
          `UPDATE nodes SET last_seen_at = ?, last_hostname = ?,
        last_os = ?, last_arch = ?, last_version = ? WHERE node_id = ?`,
        )
        .run(ts, meta.hostname, meta.os, meta.arch, meta.version, id);
    } else
      this.db
        .prepare("UPDATE nodes SET last_seen_at = ? WHERE node_id = ?")
        .run(ts, id);
  }
}
