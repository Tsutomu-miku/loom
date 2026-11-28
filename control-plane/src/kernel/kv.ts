import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export class ScopedKvStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly owner: string,
    private readonly encryptionKey: Buffer,
  ) {}

  get<T = unknown>(key: string): T | undefined {
    const row = this.db
      .prepare("SELECT value FROM plugin_kv WHERE plugin_id = ? AND key = ?")
      .get(this.owner, key);
    return row ? this.decode<T>(key, String(row.value)) : undefined;
  }

  set(key: string, value: unknown) {
    if (!key || key.length > 256) throw new Error("Invalid storage key");
    const json = JSON.stringify(value);
    if (json === undefined) throw new Error("Storage accepts JSON values");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.encryptionKey, nonce);
    cipher.setAAD(this.aad(key));
    const bytes = Buffer.concat([cipher.update(json), cipher.final()]);
    this.db
      .prepare(
        `INSERT INTO plugin_kv VALUES (?, ?, ?, ?)
      ON CONFLICT(plugin_id, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
      )
      .run(
        this.owner,
        key,
        Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString("base64"),
        new Date().toISOString(),
      );
  }

  delete(key: string) {
    return (
      this.db
        .prepare("DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?")
        .run(this.owner, key).changes > 0
    );
  }

  list<T = unknown>(prefix = ""): { key: string; value: T }[] {
    return this.db
      .prepare(
        `SELECT key, value FROM plugin_kv
      WHERE plugin_id = ? AND substr(key, 1, length(?)) = ? ORDER BY key`,
      )
      .all(this.owner, prefix, prefix)
      .map((row) => ({
        key: String(row.key),
        value: this.decode<T>(String(row.key), String(row.value)),
      }));
  }

  private aad(key: string) {
    return Buffer.from(JSON.stringify([this.owner, key]));
  }

  private decode<T>(key: string, value: string): T {
    const bytes = Buffer.from(value, "base64");
    const cipher = createDecipheriv(
      "aes-256-gcm",
      this.encryptionKey,
      bytes.subarray(0, 12),
    );
    cipher.setAAD(this.aad(key));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([
        cipher.update(bytes.subarray(28)),
        cipher.final(),
      ]).toString(),
    ) as T;
  }
}
