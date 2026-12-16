import type { Engines, McpBridgeConfig, Summaries } from "../kernel/types.js";
import type { Redactor } from "../secrets.js";
import { cardsList, engineResult, modelList } from "./buses.js";
import type { McpRelay } from "./buses.js";
import type { NodeRegistry } from "./registry.js";

function remoteRoute(nodeId: string, path?: string) {
  if (
    !path ||
    !/^\/(?:p|capabilities)(?:\/[a-zA-Z0-9_.-]+)+$/.test(path) ||
    path.split("/").some((part) => part === ".." || part === ".")
  )
    return;
  return path.startsWith("/p/")
    ? "/n/" + nodeId + path
    : path + "?node=" + nodeId;
}

export function remoteBuses(
  registry: NodeRegistry,
  redact: Redactor,
  authorizeMcp: (bridge: McpBridgeConfig) => McpRelay | undefined,
): { engines: Engines; summaries: Summaries } {
  const engines = () =>
    registry.online().flatMap(({ node, link, snapshot }) =>
      (snapshot.engines ?? []).map((engine) => ({
        link,
        engineId: engine.id,
        descriptor: {
          ...engine,
          capabilities: undefined,
          id: node.id + ":" + engine.id,
          name: engine.name + " (" + node.name + ")",
          nodeId: node.id,
          nodeName: node.name,
        },
      })),
    );
  const findEngine = (id: string) =>
    engines().find((item) => item.descriptor.id === id);
  return {
    engines: {
      list: () => engines().map((item) => item.descriptor),
      get: (id) => findEngine(id)?.descriptor,
      listModels: async (id, options) => {
        const item = findEngine(id);
        if (!item) throw new Error("engine_unavailable");
        const result = await item.link.callBus(
          "engine.list_models",
          {
            engine_id: item.engineId,
            refresh: options?.refresh,
          },
          30000,
          options?.signal,
        );
        return modelList.parse(redact.value(result));
      },
      run: async (id, request) => {
        const item = findEngine(id);
        if (!item)
          return { ok: false, text: "", errorCode: "engine_unavailable" };
        if (
          request.onCommandApproval ||
          request.sandbox === "danger-full-access" ||
          request.attachments?.length ||
          Object.keys(request.mcpServers ?? {}).length
        )
          return {
            ok: false,
            text: "",
            errorCode: "engine_capability_unavailable",
          };
        const relay = request.mcpBridge && authorizeMcp(request.mcpBridge);
        if (request.mcpBridge && !relay)
          return {
            ok: false,
            text: "",
            errorCode: "engine_mcp_scope_required",
          };
        try {
          const result = await item.link.callBus(
            "engine.run",
            {
              engine_id: item.engineId,
              prompt: request.prompt,
              model: request.model,
              reasoningEffort: request.reasoningEffort,
              nativeSessionId: request.nativeSessionId,
              sandbox: request.sandbox,
              mcp: !!relay,
            },
            1200000,
            request.signal,
            relay,
          );
          return engineResult.parse(redact.value(result));
        } catch {
          return {
            ok: false,
            text: "",
            errorCode: request.signal.aborted
              ? "engine_cancelled"
              : "remote_engine_failed",
          };
        }
      },
    },
    summaries: {
      collect: async ({ locale = "zh", timeoutMs = 2500, signal } = {}) => {
        const groups = await Promise.all(
          registry.online().map(async ({ node, link }) => {
            try {
              const result = await link.callBus(
                "summary.collect",
                { locale, timeout_ms: timeoutMs },
                timeoutMs,
                signal,
              );
              return cardsList.parse(redact.value(result)).map((card) => ({
                ...card,
                id: node.id + ":" + card.id,
                nodeId: node.id,
                nodeName: node.name,
                subtitle: [node.name, card.subtitle]
                  .filter(Boolean)
                  .join(" · "),
                route: remoteRoute(node.id, card.route),
                items: card.items?.map((item) => ({
                  ...item,
                  route: remoteRoute(node.id, item.route),
                })),
              }));
            } catch {
              return [];
            }
          }),
        );
        return groups.flat();
      },
    },
  };
}
