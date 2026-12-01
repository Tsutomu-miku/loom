import type { UiSlot } from "../../kernel/types.js";
import type { NativePluginServer } from "../native.js";
import { registerTerminal } from "./http.js";

const document = "terminal-frame.html";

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
  {
    slot: "page",
    id: "terminal.page",
    label: "终端",
    route: "/terminal",
    layout: "full",
  },
  {
    slot: "command",
    id: "terminal.open",
    label: "打开终端",
    route: "/terminal",
  },
];

export const terminalPlugin = {
  manifest: {
    id: "core-terminal",
    name: "Terminal",
    enabled: true,
    status: "active",
    builtin: true,
    actions: [],
    services: [],
    ui: { mode: "embed", url: `/${document}`, slots },
  },
  document: {
    path: document,
    styleSources: "'self' 'unsafe-inline'",
    frameAncestors: "'self'",
  },
  enable({ app, config, nodes, upgrades, authenticate }: NativePluginServer) {
    upgrades.register(registerTerminal(app, config, nodes, authenticate));
  },
};
