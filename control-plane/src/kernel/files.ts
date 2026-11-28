import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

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
