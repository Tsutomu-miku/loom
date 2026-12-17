import { Diagnostics } from "../diagnostics.js";
import { Redactor, secretValues } from "../secrets.js";
import type {
  EngineDescriptor,
  EngineCapabilities,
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
const capabilityKeys = [
  "workspaceWrite",
  "fullAccess",
  "streaming",
  "images",
  "customMcp",
] as const;

function engineCapabilities(
  input?: EngineCapabilities,
): EngineCapabilities | undefined {
  if (!input) return;
  return Object.fromEntries(
    capabilityKeys.flatMap((key) =>
      typeof input[key] === "boolean" ? [[key, input[key]]] : [],
    ),
  );
}

export class EngineRegistry {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly remote?: () => Engines | undefined,
    private readonly diagnostics = new Diagnostics(),
  ) {}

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
      registration: {
        ...registration,
        capabilities: engineCapabilities(registration.capabilities),
      },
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
      capabilities: engineCapabilities(registration.capabilities),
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
          this.diagnostics.failure("engine.run_failed", {
            code: "engine_unavailable",
          });
          return { ok: false, text: "", errorCode: "engine_unavailable" };
        }
        const started = performance.now();
        const failed = (code?: string) =>
          this.diagnostics.failure("engine.run_failed", {
            plugin: entry.owner.id,
            operation: entry.registration.id,
            code,
            durationMs: performance.now() - started,
          });
        const signal = AbortSignal.any([entry.stop.signal, request.signal]);
        const capabilities = entry.registration.capabilities;
        if (
          (request.sandbox === "danger-full-access" &&
            !capabilities?.fullAccess) ||
          (request.sandbox === "workspace-write" &&
            capabilities?.workspaceWrite === false) ||
          (Object.keys(request.mcpServers ?? {}).length &&
            !capabilities?.customMcp) ||
          (request.attachments?.some((file) => file.inline) &&
            !capabilities?.images)
        ) {
          failed("engine_capability_unavailable");
          return {
            ok: false,
            text: "",
            errorCode: "engine_capability_unavailable",
          };
        }
        const customEnv = Object.values(request.mcpServers ?? {}).map(
          (server) => server.env,
        );
        const redact = this.redact(entry, [
          ...secretValues(undefined, [request.mcpBridge?.env, ...customEnv]),
          ...customEnv.flatMap((env) =>
            Object.entries(env ?? {})
              .filter(([key]) => /(?:^|_)ACCESS$/.test(key))
              .map(([, value]) => value),
          ),
        ]);
        try {
          signal.throwIfAborted();
          const { onSession, onPreview, onEvent, onUsage, onProgress } =
            request;
          const { onCommandApproval } = request;
          const lifetime = new AbortController();
          let finished = false;
          const report = (deliver: () => void) => {
            if (finished || signal.aborted) return;
            try {
              deliver();
            } catch {
              /* Observers cannot change the engine outcome. */
            }
          };
          const result = await Promise.resolve()
            .then(() =>
              entry.registration.run({
                ...request,
                signal,
                onCommandApproval:
                  onCommandApproval &&
                  (async ({ command, cwd }, active) => {
                    // Never offer a decision on a redacted substitute for the actual command.
                    const pending = AbortSignal.any([
                      signal,
                      active,
                      lifetime.signal,
                    ]);
                    if (
                      pending.aborted ||
                      redact.text(command) !== command ||
                      redact.text(cwd) !== cwd
                    )
                      return false;
                    try {
                      const answer = await onCommandApproval(
                        { command, cwd },
                        pending,
                      );
                      return answer === true && !pending.aborted;
                    } catch {
                      return false;
                    }
                  }),
                onSession:
                  onSession &&
                  ((id) =>
                    report(() => onSession(redact.text(id).slice(0, 200)))),
                onPreview:
                  onPreview &&
                  ((text) =>
                    report(() => onPreview(redact.text(text).slice(0, 16000)))),
                onEvent:
                  onEvent &&
                  ((kind, detail) =>
                    report(() =>
                      onEvent(
                        redact.text(kind).slice(0, 120),
                        typeof detail === "string"
                          ? redact.text(detail).slice(0, 16000)
                          : (redact.value(detail) as typeof detail),
                      ),
                    )),
                onUsage:
                  onUsage &&
                  ((tokens, scope) =>
                    report(() => {
                      if (
                        Number.isSafeInteger(tokens) &&
                        tokens >= 0 &&
                        (scope === "run" || scope === "session")
                      )
                        onUsage(tokens, scope);
                    })),
                onProgress:
                  onProgress &&
                  ((event) =>
                    report(() =>
                      onProgress(redact.value(event) as typeof event),
                    )),
              }),
            )
            .finally(() => {
              finished = true;
              lifetime.abort();
            });
          if (!result.ok) failed(result.errorCode);
          return redact.value(result) as EngineRunResult;
        } catch (error) {
          failed(signal.aborted ? "engine_cancelled" : "engine_failed");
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
