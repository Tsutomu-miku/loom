import type { UiSlot } from "../kernel/types.js";

const views = [
  ["capabilities", "能力目录", "Box"],
  ["runs", "运行记录", "History"],
  ["approvals", "审批队列", "ShieldCheck"],
  ["plugins", "插件管理", "Puzzle"],
  ["nodes", "设备管理", "Server"],
] as const;

export const workbenchSlots: UiSlot[] = views.flatMap(
  ([id, label, icon], index) => [
    {
      slot: "sidebar.nav",
      id: `workbench.${id}.nav`,
      label,
      icon,
      group: "工作台系统",
      route: `/${id}`,
      order: index,
    },
    { slot: "page", id: `workbench.${id}.page`, label, route: `/${id}` },
    {
      slot: "command",
      id: `workbench.${id}.open`,
      label: `打开${label}`,
      route: `/${id}`,
    },
  ],
);
