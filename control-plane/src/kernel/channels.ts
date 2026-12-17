import { deliveryIdPattern } from "../diagnostics.js";
import { performance } from "node:perf_hooks";
import { Redactor } from "../secrets.js";
import type { EventBus } from "./events.js";
import type {
  ChannelDescriptor,
  ChannelRegistration,
  Channels,
} from "./types.js";

const channelId = /^[a-z][a-z0-9._:-]{1,64}$/;
const platform = /^[a-z][a-z0-9_-]{1,31}$/;
export const inboundEvent = "channel.message.received";

type Owner = { id: string; active: boolean; secrets: string[] };
type Entry = { owner: Owner; registration: ChannelRegistration };

export class ChannelRegistry {
  private readonly registered = new Map<string, Entry>();

  constructor(private readonly events: EventBus) {}

  register(owner: Owner, registration: ChannelRegistration) {
    const { id, name, capabilities } = registration;
    if (!owner.active) throw new Error("Plugin is inactive");
    if (
      !channelId.test(id) ||
      !platform.test(registration.platform) ||
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 120 ||
      typeof capabilities?.send !== "boolean" ||
      typeof capabilities.receive !== "boolean" ||
      (capabilities.interactive !== undefined &&
        typeof capabilities.interactive !== "boolean") ||
      (capabilities.typing !== undefined &&
        typeof capabilities.typing !== "boolean") ||
      (capabilities.typing === true &&
        typeof registration.setTyping !== "function") ||
      typeof registration.getStatus !== "function" ||
      typeof registration.send !== "function"
    )
      throw new Error("Invalid channel registration");
    if (this.registered.has(id))
      throw new Error("Channel ID already registered");
    const entry = {
      owner,
      registration: {
        ...registration,
        capabilities: { ...capabilities },
        secrets: registration.secrets?.filter(
          (item) => typeof item === "string",
        ),
      },
    };
    this.registered.set(id, entry);
    return () => {
      if (this.registered.get(id) === entry) this.registered.delete(id);
    };
  }

  forOwner(owner: Owner): Channels {
    return {
      list: () =>
        owner.active
          ? [...this.registered.values()].map((entry) => this.describe(entry))
          : [],
      get: (id) => {
        const entry = owner.active ? this.registered.get(id) : undefined;
        return entry ? this.describe(entry) : undefined;
      },
      ...(owner.id === "notification-center" && {
        defaultWeixinRecipient: (id: string) => {
          const entry = owner.active && this.registered.get(id);
          if (
            !entry ||
            entry.owner.id !== "channels" ||
            entry.registration.platform !== "weixin"
          )
            return;
          try {
            const recipient = entry.registration.getDefaultPrivateRecipient?.();
            if (
              typeof recipient === "string" &&
              recipient.length > 0 &&
              recipient.length <= 512
            )
              return recipient;
          } catch {
            // An unavailable recipient cannot authorize an approval.
          }
        },
      }),
      send: async (id, message) => {
        const entry = owner.active ? this.registered.get(id) : undefined;
        const complete = (result: import("./types.js").ChannelSendResult) => {
          if (!result.ok)
            this.events.diagnostics.failure("channel.send_failed", {
              plugin: owner.id,
              operation: entry?.registration.platform,
              durationMs: result.latencyMs,
              code: result.error,
              deliveryId: result.deliveryId,
              contextAgeSeconds: result.contextAgeSeconds,
            });
          return result;
        };
        if (!entry)
          return complete({
            ok: false,
            error: "channel_not_found",
            latencyMs: 0,
          });
        if (!entry.registration.capabilities.send)
          return complete({
            ok: false,
            error: "channel_send_unsupported",
            latencyMs: 0,
          });
        if (
          typeof message?.text !== "string" ||
          message.text.length > 16000 ||
          ![
            message.title,
            message.markdown,
            message.conversationId,
            message.replyTo,
            message.contextToken,
            message.url,
          ].every(
            (value) =>
              value === undefined ||
              (typeof value === "string" && value.length <= 16000),
          )
        )
          return complete({
            ok: false,
            error: "invalid_channel_message",
            latencyMs: 0,
          });
        const started = performance.now();
        const latency = () => Math.round(performance.now() - started);
        const redact = new Redactor([
          ...entry.owner.secrets,
          ...(entry.registration.secrets ?? []),
          ...(message.contextToken ? [message.contextToken] : []),
        ]);
        try {
          const sent = await entry.registration.send(structuredClone(message));
          return complete({
            ok: sent.ok === true,
            ...(typeof sent.deliveryId === "string" &&
            deliveryIdPattern.test(sent.deliveryId) &&
            redact.text(sent.deliveryId) === sent.deliveryId
              ? { deliveryId: sent.deliveryId }
              : {}),
            ...(typeof sent.contextAgeSeconds === "number" &&
            Number.isSafeInteger(sent.contextAgeSeconds) &&
            sent.contextAgeSeconds >= 0
              ? { contextAgeSeconds: sent.contextAgeSeconds }
              : {}),
            ...(typeof sent.messageId === "string"
              ? { messageId: redact.text(sent.messageId).slice(0, 256) }
              : {}),
            ...(typeof sent.error === "string"
              ? { error: redact.text(sent.error).slice(0, 400) }
              : {}),
            latencyMs: latency(),
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "channel_send_failed";
          return complete({
            ok: false,
            error: redact.text(message).slice(0, 400),
            latencyMs: latency(),
          });
        }
      },
      setTyping: async (id, update) => {
        const entry = owner.active ? this.registered.get(id) : undefined;
        if (
          !entry?.registration.capabilities.typing ||
          typeof update?.active !== "boolean" ||
          typeof update.conversationId !== "string" ||
          update.conversationId.length === 0 ||
          update.conversationId.length > 512 ||
          (update.contextToken !== undefined &&
            (typeof update.contextToken !== "string" ||
              update.contextToken.length > 4096))
        )
          return false;
        try {
          await entry.registration.setTyping?.(structuredClone(update));
          return true;
        } catch {
          return false;
        }
      },
      emitInbound: async (message) => {
        const entry = this.registered.get(message?.channelId);
        if (
          !owner.active ||
          entry?.owner !== owner ||
          !entry?.registration.capabilities.receive ||
          entry.registration.platform !== message.platform
        )
          throw new Error("Inbound channel does not belong to plugin");
        const {
          channelId,
          platform,
          senderId,
          senderName,
          conversationId,
          messageId,
          text,
          contextToken,
          timestamp,
          isDefaultConversation,
        } = message;
        if (
          ![senderId, conversationId, timestamp].every(
            (value) =>
              typeof value === "string" &&
              value.length > 0 &&
              value.length <= 512,
          ) ||
          ![senderName, messageId, contextToken].every(
            (value) =>
              value === undefined ||
              (typeof value === "string" && value.length <= 4096),
          ) ||
          (isDefaultConversation !== undefined &&
            typeof isDefaultConversation !== "boolean") ||
          typeof text !== "string" ||
          !text.length ||
          text.length > 16000 ||
          !Number.isFinite(Date.parse(timestamp))
        )
          throw new Error("Invalid inbound channel event");
        await this.events.emit({
          type: inboundEvent,
          source: owner.id,
          payload: {
            channelId,
            platform,
            senderId,
            conversationId,
            text,
            timestamp,
            ...(isDefaultConversation !== undefined
              ? { isDefaultConversation }
              : {}),
            ...(senderName !== undefined ? { senderName } : {}),
            ...(messageId !== undefined ? { messageId } : {}),
            ...(contextToken !== undefined ? { contextToken } : {}),
          },
        });
      },
    };
  }

  remove(owner: Owner) {
    for (const [id, entry] of this.registered) {
      if (entry.owner === owner) this.registered.delete(id);
    }
  }

  private describe({ owner, registration }: Entry): ChannelDescriptor {
    const { id, name, platform, capabilities, getStatus } = registration;
    const base = {
      id,
      name,
      platform,
      pluginId: owner.id,
      capabilities: { ...capabilities },
    };
    try {
      const { status, statusDetail, receiveEnabled } = getStatus();
      const redact = new Redactor([
        ...owner.secrets,
        ...(registration.secrets ?? []),
      ]);
      return {
        ...base,
        status: ["ready", "unconfigured", "connecting", "error"].includes(
          status,
        )
          ? status
          : "error",
        ...(typeof receiveEnabled === "boolean"
          ? { receiveEnabled: capabilities.receive && receiveEnabled }
          : {}),
        ...(typeof statusDetail === "string"
          ? { statusDetail: redact.text(statusDetail).slice(0, 400) }
          : {}),
      };
    } catch {
      return {
        ...base,
        status: "error",
        statusDetail: "channel_status_failed",
      };
    }
  }
}
