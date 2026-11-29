import { isObject } from "./contracts.js";
import type { JsonObject } from "./contracts.js";

const sensitiveKey =
  /^(?:authorization|(?:.*[_-])?(?:api[_-]?key|token|password|passwd|secret|cookie|credential)(?:s)?|accessToken|refreshToken|clientSecret)$/i;
const credential =
  /\b(Bearer\s+)[^\s"',;]+|\b((?:[\w-]+[_-])?(?:api[_-]?key|token|password|passwd|secret|cookie|credential|accessToken|refreshToken|clientSecret)(?:s)?["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&]+)|\b(gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/gi;
const mask = "[REDACTED]";

export function secretValues(
  schema: JsonObject | undefined,
  data: unknown,
): string[] {
  const found = new Set<string>();
  const visit = (value: unknown, shape: unknown, depth = 0) => {
    if (depth > 64) return;
    if (isObject(shape) && shape["x-secret"] === true) {
      for (const secret of leaves(value)) found.add(secret);
      return;
    }
    if (isObject(shape)) {
      if (typeof shape.$ref === "string" && shape.$ref.startsWith("#/")) {
        const target = shape.$ref
          .slice(2)
          .split("/")
          .reduce<unknown>(
            (node, part) =>
              isObject(node)
                ? node[part.replaceAll("~1", "/").replaceAll("~0", "~")]
                : undefined,
            schema,
          );
        if (target) visit(value, target, depth + 1);
      }
      for (const key of ["allOf", "anyOf", "oneOf", "if", "then", "else"]) {
        const branch = shape[key];
        for (const rule of Array.isArray(branch) ? branch : [branch]) {
          if (isObject(rule)) visit(value, rule, depth + 1);
        }
      }
    }
    if (Array.isArray(value)) {
      const prefix =
        isObject(shape) && Array.isArray(shape.prefixItems)
          ? shape.prefixItems
          : [];
      for (const [index, entry] of value.entries()) {
        visit(
          entry,
          prefix[index] ?? (isObject(shape) ? shape.items : undefined),
          depth + 1,
        );
      }
    } else if (isObject(value)) {
      const properties =
        isObject(shape) && isObject(shape.properties) ? shape.properties : {};
      const patterns =
        isObject(shape) && isObject(shape.patternProperties)
          ? shape.patternProperties
          : {};
      for (const [key, entry] of Object.entries(value)) {
        if (sensitiveKey.test(key))
          for (const secret of leaves(entry)) found.add(secret);
        const matches = Object.entries(patterns).filter(([pattern]) =>
          new RegExp(pattern, "u").test(key),
        );
        visit(entry, properties[key], depth + 1);
        for (const [, rule] of matches) visit(entry, rule, depth + 1);
        if (
          !Object.hasOwn(properties, key) &&
          matches.length === 0 &&
          isObject(shape) &&
          isObject(shape.additionalProperties)
        ) {
          visit(entry, shape.additionalProperties, depth + 1);
        }
      }
    }
  };
  visit(data, schema);
  return [...found];
}

function* leaves(value: unknown): Generator<string> {
  if (typeof value === "string" && value) yield value;
  if (typeof value === "number" || typeof value === "boolean")
    yield String(value);
  if (Array.isArray(value)) for (const entry of value) yield* leaves(entry);
  if (isObject(value))
    for (const entry of Object.values(value)) yield* leaves(entry);
}

export class Redactor {
  private readonly known: string[];

  constructor(secrets: string[]) {
    this.known = [
      ...new Set(secrets.flatMap((value) => [value, ...value.split(/\r?\n/)])),
    ]
      .filter(Boolean)
      .sort((left, right) => right.length - left.length);
  }

  add(secret: string) {
    if (!this.known.includes(secret)) this.known.push(secret);
  }

  remove(secret: string) {
    const index = this.known.indexOf(secret);
    if (index >= 0) this.known.splice(index, 1);
  }

  text(value: string): string {
    let redacted = value;
    for (const secret of this.known)
      redacted = redacted.replaceAll(secret, () => mask);
    return redacted
      .replace(/\bloom_(?:mcp|node)_[a-f0-9]{64}\b/g, mask)
      .replace(
        /\b((?:set-cookie|cookie|authorization)\s*[:=]\s*)[^\r\n]*/gi,
        `$1${mask}`,
      )
      .replace(
        credential,
        (_, bearer, field) => `${bearer ?? field ?? ""}${mask}`,
      );
  }

  value(value: unknown): unknown {
    if (typeof value === "string") return this.text(value);
    if (
      (typeof value === "number" || typeof value === "boolean") &&
      this.known.includes(String(value))
    )
      return mask;
    if (Array.isArray(value)) return value.map((entry) => this.value(entry));
    if (isObject(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          this.text(key),
          sensitiveKey.test(key) ? mask : this.value(entry),
        ]),
      );
    }
    return value;
  }
}
