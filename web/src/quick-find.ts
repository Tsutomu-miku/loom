import type { Api } from "./api";
import type { Command } from "./dialogs";
import type { NavItem } from "./workspace-navigation";

const providers = [
  ["loom-bot", "sessions", "sessions", "title", "session", "id"],
  ["memory", "search", "items", "title", "q", "title"],
  [
    "docker-manager",
    "inventory",
    "",
    "containerName",
    "container",
    "containerName",
  ],
  ["workflows", "workflows", "workflows", "name", "workflow", "id"],
] as const;

export async function quickFind(
  api: Api,
  items: NavItem[],
  query: string,
  signal: AbortSignal,
  go: (path: string) => void,
): Promise<Command[]> {
  const output = await Promise.all(
    providers.map(async ([id, path, key, title, param, field]) => {
      const item = items.find((x) => x.id === id && !x.external && !x.tool);
      if (!item) return [];
      try {
        const data = await api.pluginFetch(
          id,
          path + (id === "memory" ? "?q=" + encodeURIComponent(query) : ""),
          undefined,
          signal,
        );
        const rows =
          key && data && typeof data === "object"
            ? (data as Record<string, unknown>)[key]
            : data;
        if (!Array.isArray(rows)) return [];
        return rows
          .filter(
            (row) =>
              typeof row?.[title] === "string" &&
              row[title].toLowerCase().includes(query.toLowerCase()),
          )
          .slice(0, 5)
          .map((row) => ({
            label: item.label + " · " + row[title],
            kind: "内容",
            execute: () =>
              go(
                item.href +
                  "?" +
                  new URLSearchParams({ [param]: String(row[field] ?? "") }),
              ),
          }));
      } catch {
        return [];
      }
    }),
  );
  return output.flat();
}
