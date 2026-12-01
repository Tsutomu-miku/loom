import type { UiSlot } from "../kernel/types.js";

const slots: UiSlot[] = [
  {
    slot: "sidebar.nav",
    id: "terminal.nav",
    label: "终端",
    icon: "Terminal",
    route: "/terminal",
    group: "工作台系统",
    order: 5,
  },
  { slot: "page", id: "terminal.page", label: "终端", route: "/terminal" },
  {
    slot: "command",
    id: "terminal.open",
    label: "打开终端",
    route: "/terminal",
  },
];

export const terminalPlugin = {
  id: "core-terminal",
  name: "Terminal",
  enabled: true,
  status: "active",
  builtin: true,
  actions: [],
  services: [],
  ui: { mode: "none", slots },
};
