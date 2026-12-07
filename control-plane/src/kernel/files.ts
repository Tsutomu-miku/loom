import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { dirname, join } from "node:path/posix";

export function contained(
  root: string,
  name: string,
  type: "file" | "directory",
) {
  const local = name.replace(/^\.\//, "");
  if (
    !local ||
    isAbsolute(local) ||
    local.includes("\\") ||
    local.includes("\0") ||
    local
      .split("/")
      .some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("Invalid plugin package path");
  }
  const start = realpathSync(root);
  const item = realpathSync(resolve(start, local));
  const path = relative(start, item);
  if (!path || path === ".." || path.startsWith(".." + sep) || isAbsolute(path))
    throw new Error("Plugin path escapes its package");
  const stat = lstatSync(item);
  if (!(type === "file" ? stat.isFile() : stat.isDirectory()))
    throw new Error("Unexpected plugin package entry");
  return item;
}

export function packageTranslations(directory: string) {
  try {
    const file = contained(directory, "locales/en.json", "file");
    const labels: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!labels || typeof labels !== "object" || Array.isArray(labels)) return;
    const entries = Object.entries(labels);
    if (entries.every(([, value]) => typeof value === "string"))
      return { en: Object.fromEntries(entries) as Record<string, string> };
  } catch {
    // A missing or invalid optional dictionary leaves the manifest text available.
  }
}

export function pluginStyles(root: string, entry: string, explicit?: string[]) {
  if (explicit) {
    const names = [
      ...new Set(explicit.map((name) => name.replace(/^\.\//, ""))),
    ];
    for (const name of names) {
      if (
        !name.endsWith(".css") ||
        name.includes("%") ||
        !contained(root, name, "file").endsWith(".css")
      )
        throw new Error("UI stylesheet must be a CSS file");
    }
    return { names, bundled: false };
  }
  for (const name of new Set([
    "style.css",
    join(dirname(entry), "styles.css"),
    "dist/styles.css",
    "styles.css",
  ])) {
    try {
      const file = contained(root, name, "file");
      if (file.endsWith(".css"))
        return { names: [name], bundled: name !== "style.css" };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return { names: [], bundled: false };
}
