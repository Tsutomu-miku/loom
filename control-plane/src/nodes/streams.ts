import { z } from "zod";
import type { JsonObject } from "../contracts.js";

export const streamName = z.string().regex(/^[a-z][a-z0-9.-]{1,63}$/);
const streamId = z.uuid();
const data = z.record(z.string(), z.unknown());
export const streamRequest = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stream.open"),
    stream_id: streamId,
    stream: streamName,
    data,
  }),
  z.object({ type: z.literal("stream.input"), stream_id: streamId, data }),
  z.object({ type: z.literal("stream.close"), stream_id: streamId }),
]);
export const streamOutput = z.object({
  type: z.literal("stream.output"),
  stream_id: streamId,
  data,
});
export type NodeStream = { input(data: JsonObject): void; close(): void };
export type StreamProvider = (
  data: JsonObject,
  output: (data: JsonObject) => void,
) => NodeStream;

export class NodeStreams {
  private readonly active = new Map<string, NodeStream>();

  constructor(
    private readonly providers: ReadonlyMap<string, StreamProvider>,
  ) {}

  open(
    id: string,
    name: string,
    data: JsonObject,
    output: (data: JsonObject) => void,
  ) {
    const provider = this.providers.get(name);
    if (!provider) throw new Error("stream_unavailable");
    if (this.active.has(id) || this.active.size >= 32)
      throw new Error("stream_busy");
    this.active.set(id, provider(data, output));
  }

  input(id: string, data: JsonObject) {
    this.active.get(id)?.input(data);
  }

  close(id: string) {
    const stream = this.active.get(id);
    this.active.delete(id);
    stream?.close();
  }

  clear() {
    for (const id of this.active.keys()) this.close(id);
  }
}
