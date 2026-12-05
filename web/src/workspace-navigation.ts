import type { DeviceManifest, Tool, UiManifest } from "./api";
import { localizePack } from "./locale";
import type { Locale } from "./locale";
import { extensionUrl, findSlots, isLocalRoute } from "./slots";

export interface NavItem {
  id: string;
  label: string;
  href: string;
  external?: boolean;
  icon?: string;
  tool?: string;
  group?: string;
  groupLabel?: string;
  nodeId?: string;
  nodeName?: string;
}

export const systemGroup = "slot:工作台系统";
const navigationKey = "loom:sidebar:v1";
const hostGroup = "主机与运维";
const legacyHostGroup = "NAS 运维";
const canonicalGroup = (name?: string) =>
  name === legacyHostGroup ? hostGroup : name;
export type SidebarPreferences = {
  groups: Record<string, boolean>;
  pinned: string[];
};

export function loadSidebar(): SidebarPreferences {
  try {
    const stored = JSON.parse(localStorage.getItem(navigationKey) ?? "null");
    return {
      groups: Object.fromEntries(
        Object.entries(stored?.groups ?? {}).filter(
          ([, value]) => typeof value === "boolean",
        ),
      ) as Record<string, boolean>,
      pinned: Array.isArray(stored?.pinned)
        ? stored.pinned.filter((value: unknown) => typeof value === "string")
        : [],
    };
  } catch {
    return { groups: {}, pinned: [] };
  }
}

export function saveSidebar(value: SidebarPreferences) {
  try {
    localStorage.setItem(navigationKey, JSON.stringify(value));
  } catch {
    // The current tab still keeps its preferences.
  }
}

export function groupCollapsed(key: string, preferences: SidebarPreferences) {
  return (
    preferences.groups[key] ??
    (key === "slot:" + hostGroup
      ? preferences.groups["slot:" + legacyHostGroup]
      : undefined) ??
    (key === systemGroup || key === "slot:工具与集成")
  );
}

const standardGroups = [
  "工作台",
  "AI 协作",
  hostGroup,
  "工具与集成",
  "生活账单",
  "个人插件",
  "工作台系统",
];

function sortGroups<T extends { key: string; order: number }>(a: T, b: T) {
  const rank = (key: string) => {
    const position = standardGroups.indexOf(
      key === "standalone"
        ? "个人插件"
        : key.startsWith("slot:")
          ? key.slice(5)
          : "",
    );
    return position === -1 ? standardGroups.length : position;
  };
  return (
    rank(a.key) - rank(b.key) || a.order - b.order || a.key.localeCompare(b.key)
  );
}

export function workspaceHome(manifest: UiManifest | undefined) {
  if (!manifest) return;
  const pages = findSlots(manifest, "page").filter(
    ({ plugin, slot }) =>
      plugin.enabled &&
      !plugin.builtin &&
      (plugin.ui.mode === "module" || plugin.ui.mode === "embed") &&
      isLocalRoute(slot.route) &&
      slot.route.startsWith("/p/"),
  );
  const preferred =
    pages.find(({ plugin }) => plugin.id === "host-monitor") ??
    pages.find(({ plugin }) => plugin.id === "nas-dashboard") ??
    pages[0];
  return preferred?.slot.route ?? "/capabilities";
}

export function toolPath(tool: string, action?: string, nodeId?: string) {
  return nodePath(`/capabilities/${tool}${action ? `/${action}` : ""}`, nodeId);
}

export function nodePath(path: string, nodeId?: string) {
  if (!nodeId || nodeId === "local") return path;
  if (path.startsWith("/p/")) return `/n/${encodeURIComponent(nodeId)}${path}`;
  if (path === "/capabilities" || path.startsWith("/capabilities/")) {
    return path + "?node=" + encodeURIComponent(nodeId);
  }
  return path;
}

export function workspaceNavigation(
  manifest: UiManifest | undefined,
  tools: Tool[] | undefined,
  locale: Locale,
  t: (text: string) => string,
) {
  if (!manifest) return { installed: [], system: [] };
  const groups = new Map<
    string,
    { key: string; label: string; order: number; items: NavItem[] }
  >();
  const entries = new Map<string, NavItem>();
  const packs = new Map(
    manifest.packs
      .filter((pack) => pack.enabled)
      .flatMap((pack) => pack.plugins.map((id) => [id, pack] as const)),
  );
  const pages = findSlots(manifest, "page");

  for (const { plugin, slot } of [
    ...findSlots(manifest, "sidebar.nav"),
    ...pages,
  ]) {
    const key = plugin.builtin ? (slot.route ?? slot.id) : plugin.id;
    if (entries.has(key)) continue;
    const page =
      plugin.ui.mode === "module" || plugin.ui.mode === "embed"
        ? (pages.find(
            (item) =>
              item.plugin.id === plugin.id && item.slot.route === slot.route,
          ) ?? pages.find((item) => item.plugin.id === plugin.id))
        : undefined;
    const external =
      plugin.ui.mode === "link" ? extensionUrl(plugin.ui.url) : undefined;
    const path = page?.slot.route ?? slot.route;
    const href = external ?? (isLocalRoute(path) ? path : undefined);
    if (!href || (!plugin.builtin && plugin.ui.mode === "module" && !page))
      continue;
    const label = plugin.builtin
      ? t(slot.label)
      : localizePack(
          locale,
          page?.slot.label ?? slot.label,
          packs.get(plugin.id),
          plugin,
        );
    const group = canonicalGroup(slot.group);
    entries.set(key, {
      id: key,
      label,
      href,
      icon: slot.icon,
      external: !!external,
      group,
      groupLabel:
        group === hostGroup
          ? t(hostGroup)
          : group && localizePack(locale, group, packs.get(plugin.id), plugin),
    });
  }
  for (const tool of tools ?? []) {
    if (
      entries.has(tool.id) ||
      tool.status !== "loaded" ||
      !tool.actions.length
    )
      continue;
    entries.set(tool.id, {
      id: tool.id,
      tool: tool.id,
      label: localizePack(
        locale,
        tool.name,
        packs.get(tool.id),
        manifest.plugins.find((plugin) => plugin.id === tool.id),
      ),
      href: toolPath(tool.id, tool.actions[0]?.id),
    });
  }
  const system: NavItem[] = [];
  for (const item of entries.values()) {
    if (item.id.startsWith("/")) {
      system.push(item);
      continue;
    }
    const pack = packs.get(item.id);
    const key = item.group ? "slot:" + item.group : (pack?.id ?? "standalone");
    const group = groups.get(key) ?? {
      key,
      label:
        (item.groupLabel && t(item.groupLabel)) ??
        (pack ? localizePack(locale, pack.name, pack) : t("个人插件")),
      order: pack?.ui_group?.order ?? 100,
      items: [],
    };
    group.items.push(item);
    groups.set(key, group);
  }
  return {
    installed: [...groups.values()].sort(sortGroups),
    system,
  };
}

export function unifiedNavigation(
  manifest: UiManifest | undefined,
  nodes: DeviceManifest[],
  tools: Tool[] | undefined,
  locale: Locale,
  t: (text: string) => string,
) {
  const local = workspaceNavigation(
    manifest,
    tools?.filter((tool) => !tool.node_id || tool.node_id === "local"),
    locale,
    t,
  );
  const groups = new Map(local.installed.map((group) => [group.key, group]));
  for (const { node_id, node_name, ui_manifest } of nodes) {
    const remote = workspaceNavigation(
      ui_manifest,
      tools?.filter((tool) => tool.node_id === node_id),
      locale,
      t,
    );
    for (const group of remote.installed) {
      const items = group.items.map((item) => ({
        ...item,
        id: node_id + ":" + item.id,
        nodeId: node_id,
        nodeName: node_name,
        href: item.external ? item.href : nodePath(item.href, node_id),
      }));
      const existing = groups.get(group.key);
      if (existing) existing.items.push(...items);
      else groups.set(group.key, { ...group, items });
    }
  }
  return {
    system: local.system,
    installed: [...groups.values()].sort(sortGroups),
  };
}
