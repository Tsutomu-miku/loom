import { Redactor } from "../secrets.js";
import type {
  EngineDescriptor,
  EngineRegistration,
  EngineRunResult,
  Engines,
} from "./types.js";

type Owner = { id: string; active: boolean; secrets: string[] };
type Entry = {
  owner: Owner;
  registration: EngineRegistration;
  stop: AbortController;
};
const engineId = /^[a-z][a-z0-9._-]{1,31}$/;

export class EngineRegistry {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly remote?: () => Engines | undefined) {}

  register(owner: Owner, registration: EngineRegistration) {
    if (!owner.active) throw new Error("Plugin is inactive");
    const { id, name } = registration;
    if (
      !engineId.test(id) ||
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 120 ||
      ![
        registration.getStatus,
        registration.listModels,
        registration.run,
      ].every((method) => typeof method === "function")
    ) {
      throw new Error("Invalid engine registration");
    }
    if (this.entries.has(id)) throw new Error("Engine ID already registered");
    const entry = {
      owner,
      registration: { ...registration },
      stop: new AbortController(),
    };
    this.entries.set(id, entry);
    return () => {
      if (this.entries.get(id) !== entry) return;
      this.entries.delete(id);
      entry.stop.abort();
    };
  }

  remove(owner: Owner) {
    for (const [id, entry] of this.entries) {
      if (entry.owner !== owner) continue;
      this.entries.delete(id);
      entry.stop.abort();
    }
  }

  private redact(entry: Entry, extra: string[] = []) {
    return new Redactor([
      ...entry.owner.secrets,
      ...(entry.registration.secrets ?? []),
      ...extra,
    ]);
  }

  private describe(entry: Entry): EngineDescriptor {
    const { registration, owner } = entry;
    const { id, name, description, supportsResume, supportsMcp } = registration;
    const redact = this.redact(entry);
    const base = {
      id,
      pluginId: owner.id,
      name: redact.text(name),
      description:
        description === undefined ? undefined : redact.text(description),
      supportsResume,
      supportsMcp,
    };
    try {
      const { status, statusDetail, defaultModel } = registration.getStatus();
      return {
        ...base,
        status: ["ready", "unconfigured", "unavailable", "error"].includes(
          status,
        )
          ? status
          : "error",
        statusDetail:
          typeof statusDetail === "string"
            ? redact.text(statusDetail).slice(0, 400)
            : undefined,
        defaultModel:
          typeof defaultModel === "string"
            ? redact.text(defaultModel).slice(0, 200)
            : undefined,
      };
    } catch {
      return { ...base, status: "error", statusDetail: "engine_status_failed" };
    }
  }

  forOwner(owner: Owner, includeRemote = true): Engines {
    const get = (id: string) =>
      owner.active ? this.entries.get(id) : undefined;
    const remote = () =>
      owner.active && includeRemote ? this.remote?.() : undefined;
    return {
      list: () =>
        owner.active
          ? [
              ...[...this.entries.values()].map((entry) =>
                this.describe(entry),
              ),
              ...(remote()?.list() ?? []),
            ]
          : [],
      get: (id) => {
        const entry = get(id);
        return entry ? this.describe(entry) : remote()?.get(id);
      },
      listModels: async (id, options) => {
        const entry = get(id);
        if (!entry) {
          const target = remote();
          if (target) return target.listModels(id, options);
          throw new Error("engine_unavailable");
        }
        const redact = this.redact(entry);
        const signal = options?.signal
          ? AbortSignal.any([entry.stop.signal, options.signal])
          : entry.stop.signal;
        try {
          const models = await entry.registration.listModels({
            refresh: options?.refresh,
            signal,
          });
          signal.throwIfAborted();
          return models
            .slice(0, 1000)
            .filter(
              (model) =>
                typeof model.id === "string" && typeof model.name === "string",
            )
            .map((model) => ({
              id: redact.text(model.id),
              name: redact.text(model.name),
              provider:
                typeof model.provider === "string"
                  ? redact.text(model.provider)
                  : undefined,
              isDefault: model.isDefault === true,
              efforts: model.efforts?.slice(0, 24).map((item) => ({
                id: redact.text(item.id),
                name: redact.text(item.name),
              })),
            }));
        } catch (error) {
          throw new Error(
            redact
              .text(
                error instanceof Error ? error.message : "engine_models_failed",
              )
              .slice(0, 400),
          );
        }
      },
      run: async (id, request) => {
        const entry = get(id);
        if (!entry) {
          const target = remote();
          if (target) return target.run(id, request);
          return { ok: false, text: "", errorCode: "engine_unavailable" };
        }
        const signal = AbortSignal.any([entry.stop.signal, request.signal]);
        const redact = this.redact(
          entry,
          Object.values(request.mcpBridge?.env ?? {}).filter((_value, index) =>
            Object.keys(request.mcpBridge?.env ?? {})[index]?.endsWith("TOKEN"),
          ),
        );
        try {
          signal.throwIfAborted();
          const result = await entry.registration.run({ ...request, signal });
          return redact.value(result) as EngineRunResult;
        } catch (error) {
          return {
            ok: false,
            text: "",
            errorCode: signal.aborted ? "engine_cancelled" : "engine_failed",
            errorMessage: redact
              .text(error instanceof Error ? error.message : "engine_failed")
              .slice(0, 400),
          };
        }
      },
    };
  }
}
