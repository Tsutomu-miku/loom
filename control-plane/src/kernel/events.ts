import { Diagnostics } from "../diagnostics.js";
import { AsyncLocalStorage } from "node:async_hooks";
import type { EventHandler, KernelEvent } from "./types.js";

const eventName = /^[a-z][a-z0-9._-]{1,64}$/;

export class EventBus {
  constructor(readonly diagnostics = new Diagnostics()) {}
  private readonly depth = new AsyncLocalStorage<number>();
  private readonly listeners = new Set<{
    pattern: string;
    plugin?: string;
    handler: EventHandler;
  }>();

  on(pattern: string, handler: EventHandler, plugin?: string) {
    if (pattern !== "*" && !eventName.test(pattern.replace(/\.\*$/, "")))
      throw new Error("Invalid event pattern");
    const entry = { pattern, handler, plugin };
    this.listeners.add(entry);
    return () => {
      this.listeners.delete(entry);
    };
  }

  async emit(event: KernelEvent) {
    if (!eventName.test(event.type)) throw new Error("Invalid event type");
    const level = this.depth.getStore() ?? 0;
    if (level >= 5)
      return this.diagnostics.failure("event.depth_limit", {
        plugin: event.source,
      });
    await this.depth.run(level + 1, async () => {
      const subscribed = [...this.listeners].filter(
        ({ pattern }) =>
          pattern === "*" ||
          pattern === event.type ||
          (pattern.endsWith(".*") &&
            event.type.startsWith(pattern.slice(0, -1))),
      );
      await Promise.allSettled(
        subscribed.map(async ({ handler, plugin, pattern }) => {
          try {
            await handler(structuredClone(event));
          } catch {
            this.diagnostics.failure("event.handler_failed", {
              plugin,
              operation: pattern,
            });
          }
        }),
      );
    });
  }
}
