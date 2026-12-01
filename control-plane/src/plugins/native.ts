import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "../config.js";
import type { Upgrades } from "../kernel/upgrades.js";
import type { NodeRegistry } from "../nodes/registry.js";
import type { Identity } from "../store.js";
import { terminalPlugin } from "./core-terminal/index.js";

export interface NativePluginServer {
  app: FastifyInstance;
  config: Config;
  nodes: NodeRegistry;
  upgrades: Upgrades;
  authenticate(request: FastifyRequest, admin?: boolean): Identity;
}

export const nativePlugins = [terminalPlugin];
