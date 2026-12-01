import { z } from "zod";

export const terminalPath = "/api/v1/terminal/connect";
export const terminalProtocol = "loom-terminal";
export const terminalLimit = 8;
export const terminalSize = z.object({
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(2).max(300),
});
export const terminalUpdate = z.discriminatedUnion("type", [
  z.object({ type: z.literal("input"), data: z.string().min(1).max(8192) }),
  terminalSize.extend({ type: z.literal("resize") }),
]);
export const terminalMessage = z.discriminatedUnion("type", [
  terminalSize.extend({ type: z.literal("start") }),
  z.object({ type: z.literal("ack"), size: z.number().int().positive() }),
  ...terminalUpdate.options,
]);
export const terminalControl = z.discriminatedUnion("type", [
  ...terminalUpdate.options,
  z.object({ type: z.literal("flow"), paused: z.boolean() }),
]);
export const terminalEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  z.object({ type: z.literal("output"), data: z.string().max(131072) }),
  z.object({ type: z.literal("exit"), code: z.number().int() }),
  z.object({
    type: z.literal("error"),
    code: z.enum(["unavailable", "busy", "disconnected", "overflow", "idle"]),
  }),
]);
export const terminalCommand = z.discriminatedUnion("type", [
  terminalSize.extend({
    type: z.literal("terminal.open"),
    terminal_id: z.uuid(),
  }),
  z.object({
    type: z.literal("terminal.control"),
    terminal_id: z.uuid(),
    command: terminalControl,
  }),
  z.object({ type: z.literal("terminal.close"), terminal_id: z.uuid() }),
]);
export const terminalNodeEvent = z.object({
  type: z.literal("terminal.event"),
  terminal_id: z.uuid(),
  event: terminalEvent,
});

export type TerminalSize = z.infer<typeof terminalSize>;
export type TerminalEvent = z.infer<typeof terminalEvent>;
export type TerminalSession = {
  control: (command: z.infer<typeof terminalControl>) => void;
  close: () => void;
};
