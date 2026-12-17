import { Diagnostics } from "../diagnostics.js";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  resolve,
} from "node:path";
import { pathToFileURL } from "node:url";
import { stringify } from "yaml";
import type { Config } from "../config.js";
import type { JsonObject } from "../contracts.js";
import {
  checkAction,
  parseKernelContract,
  validateValue,
} from "../contracts.js";
import { packageRevision } from "../registry.js";
import type { Tool } from "../registry.js";
import { Redactor, secretValues } from "../secrets.js";
import type { Store } from "../store.js";
import { toolRunner } from "../plugins/core-tool-runner.js";
import { workbenchSlots } from "../plugins/core-workbench.js";
import { nativePlugins } from "../plugins/native.js";
import { contained, packageTranslations, pluginStyles } from "./files.js";
import { ContributionRegistry } from "./registry.js";
import type { PluginEntry } from "./registry.js";
import { pluginPathSegment } from "./types.js";
import type { KernelEvent, PackManifest, Profile } from "./types.js";
import {
  describeItem,
  PackInstallError,
  PackInstaller,
} from "./pack-installer.js";

type SourceRequest = {
  input: string;
  ref?: string;
  selected_subpaths?: string[];
  expected_commit?: string;
  replace_packs?: string[];
};

interface PackEntry {
  manifest?: PackManifest;
  enabled: boolean;
  error?: string;
  translations?: { en: Record<string, string> };
}

const blank: Profile = {
  api_version: "hub-profile/v1",
  name: "local",
  title: "Loom",
};
const builtins = [
  ...nativePlugins.map(({ manifest }) => manifest),
  {
    id: toolRunner.id,
    name: toolRunner.name,
    enabled: true,
    status: "active",
    builtin: true,
    actions: [],
    services: [],
    ui: undefined,
  },
  {
    id: "core-workbench",
    name: "Workbench",
    enabled: true,
    status: "active",
    builtin: true,
    actions: [],
    services: [],
    ui: { mode: "none", slots: workbenchSlots },
  },
];
const assetTypes: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

function unique<T extends { id: string }>(list: T[]) {
  if (new Set(list.map(({ id }) => id)).size !== list.length)
    throw new Error("Duplicate plugin or pack id");
}
function shortError(error: unknown) {
  return error instanceof Error ? error.message : "Plugin failed to load";
}

export class Kernel {
  readonly diagnostics = new Diagnostics();
  private readonly installer: PackInstaller;
  private graph = new ContributionRegistry();
  private profile = structuredClone(blank);
  private packs = new Map<string, PackEntry>();
  private entries = new Map<string, PluginEntry>();
  private revision = "";
  profileError?: string;

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly publish: (tools: Map<string, Tool>) => void,
    private readonly redact: Redactor,
    private readonly createBridge: import("./types.js").McpBridgeFactory,
    private readonly remoteBuses?: () =>
      ReturnType<ContributionRegistry["localBuses"]> | undefined,
    private readonly runAccess?: (
      owner: string,
    ) => import("./types.js").PluginRunAccess,
    private readonly services?: ReadonlyMap<string, unknown>,
  ) {
    this.installer = new PackInstaller(config.data, config);
  }

  async start() {
    try {
      await this.reload();
    } catch (error) {
      this.diagnostics.failure("profile.load_failed");
      this.profileError = this.redact.text(shortError(error));
      this.publish(toolRunner.scan(this.config.tools, new Set()));
    }
  }

  async reload() {
    const { profile, defaultProfile } = this.config;
    const file = profile && existsSync(profile) ? profile : defaultProfile;
    const value = file
      ? parseKernelContract("profile", readFileSync(file, "utf8"))
      : structuredClone(blank);
    if (file)
      for (const source of [...(value.packs ?? []), ...(value.plugins ?? [])]) {
        if (
          !("source_type" in source && source.source_type === "git") &&
          !isAbsolute(source.source)
        )
          source.source = resolve(dirname(file), source.source);
      }
    await this.apply(value, false);
  }

  async toggle(kind: "packs" | "plugins", id: string, enabled: boolean) {
    const value = structuredClone(this.profile);
    if (kind === "packs") {
      const pack = value.packs?.find((item) => item.id === id);
      if (!pack) return false;
      pack.enabled = enabled;
    } else {
      const owner = this.entries.get(id)?.pack_id;
      if (owner) {
        const pack = value.packs?.find((item) => item.id === owner);
        if (!pack) return false;
        pack.plugin_overrides ??= {};
        pack.plugin_overrides[id] = { ...pack.plugin_overrides[id], enabled };
      } else {
        const plugin = value.plugins?.find((item) => item.id === id);
        if (!plugin) return false;
        plugin.enabled = enabled;
      }
    }
    await this.apply(value, true);
    return true;
  }

  async installPack(
    input: Parameters<PackInstaller["prepare"]>[0],
    id?: string,
  ) {
    const previous = id
      ? this.profile.packs?.find((item) => item.id === id)
      : undefined;
    if (id && previous?.source_type !== "git")
      throw new PackInstallError("Only installed Git Packs can be updated");
    const candidate = await this.installer.prepare(previous ?? input, previous);
    let discard: (() => Promise<void>) | undefined;
    try {
      if (
        !previous &&
        this.profile.packs?.some(({ id }) => id === candidate.entry.id)
      )
        throw new PackInstallError("This Pack ID is already installed");
      if (previous?.commit && previous.commit === candidate.entry.commit)
        return { updated: false, id: previous.id };
      const claimed = new Set(candidate.manifest.plugins.map(({ id }) => id));
      if (
        builtins.some(({ id }) => claimed.has(id)) ||
        [...this.entries.values()].some(
          (entry) => entry.pack_id !== previous?.id && claimed.has(entry.id),
        ) ||
        (this.profile.plugins ?? []).some(({ id }) => claimed.has(id))
      )
        throw new PackInstallError(
          "Pack shares a plugin ID with an existing installation",
        );
      discard = await candidate.move();
      const next: Profile = {
        ...this.profile,
        packs: previous
          ? this.profile.packs?.map((item) =>
              item.id === id ? candidate.entry : item,
            )
          : [...(this.profile.packs ?? []), candidate.entry],
      };
      await this.apply(next, true, [candidate.entry.id]);
      return {
        updated: true,
        id: candidate.entry.id,
        commit: candidate.entry.commit,
      };
    } catch (error) {
      await discard?.();
      throw error;
    } finally {
      await candidate.cleanup();
    }
  }

  async inspectSource(input: SourceRequest) {
    const checkout = await this.installer.open({
      source: input.input,
      ref: input.ref,
    });
    try {
      return {
        kind: checkout.kind,
        ...checkout.source,
        resolved_commit: checkout.commit,
        items: checkout.items.map((item) => {
          const manifest = item.manifest;
          const entry =
            item.kind === "plugin" ? this.entries.get(manifest.id) : undefined;
          const installed =
            item.kind === "plugin"
              ? this.profile.plugins?.find(({ id }) => id === manifest.id)
              : this.profile.packs?.find(({ id }) => id === manifest.id);
          return {
            ...describeItem(item),
            already_installed: Boolean(entry || installed),
            installed_commit: installed?.commit,
            pack_id: entry?.pack_id,
          };
        }),
      };
    } finally {
      await checkout.cleanup();
    }
  }

  async installSource(request: SourceRequest) {
    const checkout = await this.installer.open({
      source: request.input,
      ref: request.ref,
    });
    const undo: (() => Promise<void>)[] = [];
    try {
      if (
        request.expected_commit &&
        request.expected_commit !== checkout.commit
      )
        throw new PackInstallError(
          "Source changed after preview",
          "source_changed",
        );
      const paths = request.selected_subpaths;
      if (!paths && checkout.kind === "collection")
        throw new PackInstallError(
          "Select plugins from the source preview",
          "invalid_source",
        );
      const selected = paths
        ? checkout.items.filter((item) => paths.includes(item.subpath))
        : checkout.items;
      if (!selected.length || (paths && selected.length !== paths.length))
        throw new PackInstallError(
          "Source selection no longer matches the preview",
          "invalid_source",
        );
      const replace = new Set(request.replace_packs);
      const next = structuredClone(this.profile);
      next.plugins ??= [];
      next.packs ??= [];
      const allSelected = new Set(
        selected.filter((x) => x.kind === "plugin").map((x) => x.manifest.id),
      );
      for (const id of replace) {
        const pack = this.packs.get(id)?.manifest;
        if (
          !pack ||
          !next.packs.some((x) => x.id === id) ||
          pack.plugins.some((plugin) => !allSelected.has(plugin.id))
        )
          throw new PackInstallError(
            "Migration must replace every plugin in the selected Pack",
            "id_conflict",
          );
      }
      const claimed = new Set([
        ...builtins.map(({ id }) => id),
        ...[...this.entries.values()]
          .filter((item) => !replace.has(item.pack_id ?? ""))
          .map(({ id }) => id),
        ...next.plugins.map(({ id }) => id),
      ]);
      const packIds = new Set(next.packs.map(({ id }) => id));
      for (const item of selected) {
        const id = item.manifest.id;
        const ids =
          item.kind === "plugin"
            ? [id]
            : (item.manifest as PackManifest).plugins.map(({ id }) => id);
        if (
          ids.some((item) => claimed.has(item)) ||
          (item.kind === "pack" && packIds.has(id))
        )
          throw new PackInstallError(
            "Plugin or Pack ID is already installed",
            "id_conflict",
          );
        for (const id of ids) claimed.add(id);
        if (item.kind === "pack") packIds.add(id);
      }
      const installedPlugins: string[] = [];
      const installedPacks: string[] = [];
      const previousPacks = next.packs.filter((item) => replace.has(item.id));
      next.packs = next.packs.filter((item) => !replace.has(item.id));
      for (const item of selected) {
        undo.push(await this.installer.snapshot(checkout, item));
        const entry = this.installer.sourceEntry(checkout, item);
        if (item.kind === "pack") {
          next.packs.push({ ...entry, enabled: true });
          installedPacks.push(entry.id);
          continue;
        }
        const installed = this.entries.get(entry.id);
        const previous = previousPacks.find(
          (pack) =>
            pack.id === installed?.pack_id ||
            this.packs
              .get(pack.id)
              ?.manifest?.plugins.some(({ id }) => id === entry.id),
        );
        const declaration = this.packs.get(previous?.id ?? "")?.manifest;
        const defaults = Object.fromEntries(
          Object.entries(declaration?.default_config?.[entry.id] ?? {}).filter(
            ([name]) =>
              !Object.hasOwn(this.config.toolConfig[entry.id] ?? {}, name),
          ),
        );
        next.plugins.push({
          ...entry,
          enabled: previous
            ? previous.enabled !== false &&
              (previous.plugin_overrides?.[entry.id]?.enabled ??
                declaration?.plugins.find(({ id }) => id === entry.id)
                  ?.enabled_by_default ??
                true)
            : true,
          config: {
            ...defaults,
            ...previous?.plugin_overrides?.[entry.id]?.config,
          },
        });
        installedPlugins.push(entry.id);
      }
      await this.apply(next, true, installedPacks, installedPlugins);
      return { installed: selected.map(describeItem), commit: checkout.commit };
    } catch (error) {
      await Promise.allSettled(undo.map((discard) => discard()));
      throw error;
    } finally {
      await checkout.cleanup();
    }
  }

  async updatePlugin(id: string) {
    const previous = this.profile.plugins?.find((item) => item.id === id);
    if (previous?.source_type !== "git" || !previous.installed_at)
      throw new PackInstallError(
        "Only managed Git plugins can be updated",
        "invalid_source",
      );
    const checkout = await this.installer.open(previous, previous);
    let discard: (() => Promise<void>) | undefined;
    try {
      const item = checkout.items[0];
      if (checkout.kind !== "plugin" || !item || item.manifest.id !== id)
        throw new PackInstallError("Source changed its plugin ID");
      if (checkout.commit === previous.commit) return { id, updated: false };
      discard = await this.installer.snapshot(checkout, item);
      const next = structuredClone(this.profile);
      next.plugins = next.plugins?.map((entry) =>
        entry.id === id
          ? { ...entry, ...this.installer.sourceEntry(checkout, item) }
          : entry,
      );
      await this.apply(next, true, [], [id]);
      return { id, updated: true, commit: checkout.commit };
    } catch (error) {
      await discard?.();
      throw error;
    } finally {
      await checkout.cleanup();
    }
  }

  async uninstallPlugin(id: string) {
    if (
      !this.profile.plugins?.some(
        (entry) => entry.id === id && entry.installed_at,
      )
    )
      throw new PackInstallError(
        "Only managed plugins can be uninstalled",
        "invalid_source",
      );
    await this.apply(
      {
        ...this.profile,
        plugins: this.profile.plugins.filter((entry) => entry.id !== id),
      },
      true,
    );
    await this.installer.remove(id, "plugin");
    return { removed: true };
  }

  updatePack(id: string) {
    return this.installPack({ source: "" }, id);
  }

  async uninstallPack(id: string) {
    const pack = this.profile.packs?.find((entry) => entry.id === id);
    if (!pack?.installed_at)
      throw new PackInstallError("Only managed Packs can be uninstalled here");
    await this.apply(
      {
        ...this.profile,
        packs: this.profile.packs?.filter((item) => item.id !== id),
      },
      true,
    );
    try {
      await this.installer.remove(id);
    } catch {
      throw new PackInstallError(
        "Pack removed from the Profile; installed files could not be cleaned up",
      );
    }
    return { removed: true };
  }

  listPacks(includeSource = false) {
    return [...this.packs].map(
      ([id, { manifest, enabled, error, translations }]) => ({
        id,
        name: manifest?.name ?? id,
        version: manifest?.version,
        description: manifest?.description,
        enabled,
        error,
        ui_group: manifest?.ui_group,
        plugins: manifest?.plugins.map(({ id }) => id) ?? [],
        translations,
        ...(includeSource && this.packSource(id)),
      }),
    );
  }

  private packSource(id: string) {
    const pack = this.profile.packs?.find((item) => item.id === id);
    return (
      pack && {
        source: pack.source,
        source_type: pack.source_type ?? "local",
        ref: pack.ref,
        subpath: pack.subpath,
        commit: pack.commit,
        installed_at: pack.installed_at,
      }
    );
  }

  listPlugins(includeSource = false) {
    return [
      ...builtins,
      ...Array.from(this.entries.values(), (entry) => {
        const live = this.graph.plugins.get(entry.id);
        const ui = entry.manifest?.ui;
        const group = entry.pack_id
          ? this.packs.get(entry.pack_id)?.manifest?.ui_group
          : undefined;
        const assetUrl = (file: string) =>
          `/api/v1/p/${entry.id}/ui/${file.replace(/^\.\//, "").split("/").map(encodeURIComponent).join("/")}?v=${entry.revision ?? this.revision}`;
        return {
          id: entry.id,
          name: entry.name,
          version: entry.manifest?.version ?? entry.legacy?.version,
          pack_id: entry.pack_id,
          enabled: entry.enabled,
          status: entry.status,
          error: entry.error,
          builtin: false,
          description: entry.manifest?.description,
          translations: entry.translations,
          ...(includeSource && this.pluginSource(entry.id)),
          services: live ? [...live.services.keys()] : [],
          actions:
            live?.definitions?.map(({ id }) => id) ??
            (entry.status === "active" ? (entry.legacy?.actions ?? []) : []),
          ui:
            live && ui
              ? {
                  mode: ui.mode,
                  url: ui.url,
                  slots: live.slots.map((slot) => ({
                    ...slot,
                    group: slot.group ?? group?.label,
                  })),
                  ...(ui.mode === "module" && {
                    entry_url: assetUrl(ui.entry!),
                    style_urls: entry.uiStyles?.names.map(assetUrl) ?? [],
                    ...(entry.uiStyles?.bundled && {
                      style_target: "auto" as const,
                    }),
                  }),
                }
              : live?.slots.length
                ? { mode: "none", slots: live.slots }
                : undefined,
        };
      }),
    ];
  }

  private pluginSource(id: string) {
    const entry = this.profile.plugins?.find((item) => item.id === id);
    if (!entry) return;
    const { source, source_type, ref, subpath, commit, installed_at } = entry;
    return { source, source_type, ref, subpath, commit, installed_at };
  }

  uiManifest() {
    return {
      profile: {
        name: this.profile.name,
        title: this.profile.title ?? "Loom",
      },
      revision: this.revision,
      error: this.profileError,
      packs: this.listPacks(),
      plugins: this.listPlugins().filter(
        (plugin) => plugin.status === "active" && plugin.ui,
      ),
    };
  }

  asset(id: string, path: string) {
    const entry = this.entries.get(id);
    if (
      entry?.status !== "active" ||
      entry.manifest?.ui?.mode !== "module" ||
      path.includes("%")
    )
      return;
    try {
      const root = contained(
        entry.directory,
        entry.manifest.ui.dir ?? "ui",
        "directory",
      );
      const file = contained(root, path, "file");
      const type = assetTypes[extname(file)];
      if (type) return { file, type };
    } catch {
      /* Missing assets, traversal, and invalid paths use the same response. */
    }
  }

  route(id: string, method: string, path: string) {
    const record = this.graph.plugins.get(id);
    if (!record) return;
    const parts = path.split("/");
    if (parts.some((part) => !pluginPathSegment.test(part))) return;
    for (const { route, segments } of record.routes) {
      if (route.method !== method || segments.length !== parts.length) continue;
      if (
        !segments.every(
          (segment, index) =>
            segment.startsWith(":") || segment === parts[index],
        )
      )
        continue;
      const params = Object.fromEntries(
        segments.flatMap((segment, index) =>
          segment.startsWith(":") ? [[segment.slice(1), parts[index]!]] : [],
        ),
      );
      return { route, params, redact: new Redactor(record.secrets) };
    }
  }

  emitSystemEvent(type: KernelEvent["type"], payload: JsonObject) {
    return this.graph.events.emit({ type, payload, source: "core" });
  }

  webSocket(id: string, path: string) {
    const contribution = this.graph.plugins.get(id);
    if (contribution?.active) return contribution.webSockets.get(path);
  }

  localBuses() {
    return this.graph.localBuses();
  }

  close() {
    return this.graph.close();
  }

  private async apply(
    profile: Profile,
    persist: boolean,
    strictPacks: string[] = [],
    strictPlugins: string[] = [],
  ) {
    unique(profile.packs ?? []);
    unique(profile.plugins ?? []);
    const graph = new ContributionRegistry(
      this.createBridge,
      this.remoteBuses,
      this.runAccess,
      this.services,
      this.diagnostics,
    );
    const entries = new Map<string, PluginEntry>();
    const packs = new Map<string, PackEntry>();
    const tools = new Map<string, Tool>();
    const report = (error: unknown) => this.redact.text(shortError(error));
    const register = (
      id: string,
      directory: string,
      enabled: boolean,
      config: PluginEntry["config"],
      pack_id?: string,
      managed = false,
    ) => {
      if (builtins.some((item) => item.id === id))
        throw new Error("Builtin plugin id is reserved");
      const previous = entries.get(id);
      if (previous) {
        previous.status = "error";
        previous.error = "Duplicate plugin id";
        return;
      }
      const entry: PluginEntry = {
        id,
        directory,
        enabled,
        config,
        pack_id,
        status: "disabled",
        name: id,
      };
      entries.set(id, entry);
      try {
        if (!managed && basename(directory) !== id)
          throw new Error("Plugin id must match its directory name");
        const file = join(directory, "plugin.yaml");
        if (existsSync(file)) {
          const manifest = parseKernelContract(
            "plugin",
            readFileSync(contained(directory, "plugin.yaml", "file"), "utf8"),
          );
          if (manifest.id !== id)
            throw new Error("Plugin id does not match its manifest");
          entry.manifest = manifest;
          entry.name = manifest.name;
          entry.translations = packageTranslations(directory);
        } else {
          if (managed) throw new Error("Managed plugin requires plugin.yaml");
          contained(directory, "manifest.yaml", "file");
          const tool = toolRunner.load(directory, id);
          entry.name = tool.manifest?.name ?? id;
          if (tool.status === "invalid")
            throw new Error(tool.errors.join("; "));
          entry.legacy = {
            version: tool.manifest?.version,
            actions: tool.manifest?.actions.map(({ id }) => id) ?? [],
          };
          if (enabled && tool.status === "loaded") {
            tools.set(id, { ...tool, config });
            entry.status = "active";
          }
        }
      } catch (error) {
        entry.status = "error";
        entry.error = report(error);
      }
    };
    try {
      for (const source of profile.packs ?? []) {
        const enabled = source.enabled !== false;
        try {
          const packDirectory = this.installer.directory(source);
          const manifest = parseKernelContract(
            "pack",
            readFileSync(contained(packDirectory, "pack.yaml", "file"), "utf8"),
          );
          if (manifest.id !== source.id)
            throw new Error("Pack id does not match its manifest");
          unique(manifest.plugins);
          if (
            manifest.plugins.some(({ id }) =>
              builtins.some((item) => item.id === id),
            )
          )
            throw new Error("Builtin plugin id is reserved");
          packs.set(source.id, {
            enabled,
            manifest,
            translations: packageTranslations(packDirectory),
          });
          for (const plugin of manifest.plugins) {
            const overrides = source.plugin_overrides?.[plugin.id];
            const pluginEnabled =
              enabled &&
              (overrides?.enabled ?? plugin.enabled_by_default ?? true);
            const config = {
              ...manifest.default_config?.[plugin.id],
              ...this.config.toolConfig[plugin.id],
              ...overrides?.config,
            };
            try {
              register(
                plugin.id,
                contained(packDirectory, plugin.path, "directory"),
                pluginEnabled,
                config,
                source.id,
              );
            } catch (error) {
              register(plugin.id, "", false, config, source.id);
              const entry = entries.get(plugin.id);
              if (entry)
                Object.assign(entry, {
                  enabled: pluginEnabled,
                  status: "error",
                  error: report(error),
                });
            }
          }
        } catch (error) {
          packs.set(source.id, { enabled, error: report(error) });
        }
      }
      for (const source of profile.plugins ?? []) {
        const enabled = source.enabled !== false;
        const config = {
          ...this.config.toolConfig[source.id],
          ...source.config,
        };
        try {
          register(
            source.id,
            this.installer.directory(source, "plugin"),
            enabled,
            config,
            undefined,
            Boolean(source.installed_at),
          );
        } catch (error) {
          register(source.id, "", false, config, undefined, true);
          const entry = entries.get(source.id);
          if (entry)
            Object.assign(entry, {
              enabled,
              status: "error",
              error: report(error),
            });
        }
      }
      for (const [id, tool] of toolRunner.scan(
        this.config.tools,
        new Set(entries.keys()),
      ))
        tools.set(id, tool);
      const visiting = new Set<string>();
      const resolved = new Set<string>();
      const load = async (entry: PluginEntry) => {
        if (visiting.has(entry.id))
          throw new Error(`Plugin dependency cycle: ${entry.id}`);
        if (
          resolved.has(entry.id) ||
          !entry.enabled ||
          entry.status === "error" ||
          !entry.manifest
        )
          return;
        const manifest = entry.manifest;
        visiting.add(entry.id);
        try {
          for (const dependency of manifest.requires?.plugins ?? []) {
            if (builtins.some(({ id }) => id === dependency)) continue;
            const provider = entries.get(dependency);
            if (provider) await load(provider);
            if (provider?.status !== "active")
              throw new Error(`Missing active plugin: ${dependency}`);
          }
          for (const service of manifest.requires?.services ?? []) {
            const candidates = [...entries.values()].filter(
              (item) =>
                item.enabled && item.manifest?.provides?.includes(service),
            );
            if (candidates.length !== 1)
              throw new Error(`Missing or ambiguous service: ${service}`);
            await load(candidates[0]!);
            if (!graph.plugins.get(candidates[0]!.id)?.services.has(service))
              throw new Error(`Service unavailable: ${service}`);
          }
          const configErrors = validateValue(
            manifest.config_schema,
            entry.config,
          );
          if (configErrors.length) throw new Error(configErrors.join("; "));
          entry.revision = packageRevision(entry.directory);
          const dataDir = join(this.config.data, "plugins", entry.id);
          mkdirSync(dataDir, { recursive: true, mode: 0o700 });
          const { ctx, record, seal } = graph.begin(entry, {
            dataDir,
            kv: this.store.scopedKv(entry.id),
          });
          record.secrets.push(
            ...secretValues(manifest.config_schema, entry.config),
          );
          for (const action of manifest.actions ?? []) {
            checkAction(action);
            if (record.definitions?.some((item) => item.id === action.id))
              throw new Error(`Duplicate action: ${action.id}`);
            record.definitions?.push(action);
          }
          for (const slot of manifest.ui?.slots ?? []) ctx.registerUiSlot(slot);
          if (manifest.ui?.mode === "module") {
            const root = contained(
              entry.directory,
              manifest.ui.dir ?? "ui",
              "directory",
            );
            const file = contained(root, manifest.ui.entry!, "file");
            if (!/\.m?js$/.test(file))
              throw new Error("UI entry must be an ESM JavaScript file");
            entry.uiStyles = pluginStyles(
              root,
              manifest.ui.entry!,
              manifest.ui.styles,
            );
          }
          if (
            (manifest.ui?.mode === "embed" || manifest.ui?.mode === "link") &&
            !/^https?:\/\//i.test(manifest.ui.url ?? "")
          )
            throw new Error("External UI requires an HTTP(S) URL");
          if (manifest.host) {
            const file = contained(
              entry.directory,
              manifest.host.entry,
              "file",
            );
            const module = await import(
              pathToFileURL(file).href + "?load=" + randomUUID()
            );
            if (typeof module.apply !== "function")
              throw new Error("Host entry must export apply(ctx)");
            if (typeof module.dispose === "function")
              ctx.onDispose(() => module.dispose(ctx));
            const cleanup: unknown = await module.apply(ctx);
            if (typeof cleanup === "function")
              ctx.onDispose(cleanup as () => void);
          }
          seal();
          const skills = (manifest.skills ?? []).map((path) => ({
            path,
            text: readFileSync(
              contained(entry.directory, path, "file"),
              "utf8",
            ),
          }));
          if (record.definitions?.length || skills.length)
            tools.set(entry.id, {
              directory: entry.directory,
              revision: entry.revision,
              status: "loaded",
              errors: [],
              config: entry.config,
              secrets: record.secrets,
              handlers: record.actions,
              skills,
              manifest: {
                ...manifest,
                kind: "script",
                actions: record.definitions ?? [],
                ui:
                  manifest.ui?.mode === "link"
                    ? { mode: "link", url: manifest.ui.url }
                    : undefined,
              },
            });
          entry.status = "active";
        } catch (error) {
          entry.status = "error";
          entry.error = new Redactor([
            ...secretValues(manifest.config_schema, entry.config),
            ...(graph.plugins.get(entry.id)?.secrets ?? []),
          ]).text(report(error));
          await graph.dispose(entry.id);
        } finally {
          visiting.delete(entry.id);
          resolved.add(entry.id);
        }
      };
      for (const entry of entries.values()) await load(entry);
      for (const entry of entries.values())
        if (entry.status === "error") {
          this.diagnostics.failure("plugin.load_failed", { plugin: entry.id });
          tools.delete(entry.id);
        }
      if (
        strictPacks.some((id) => packs.get(id)?.error) ||
        [...entries.values()].some(
          (entry) =>
            entry.status === "error" &&
            (strictPlugins.includes(entry.id) ||
              strictPacks.includes(entry.pack_id ?? "") ||
              ((strictPacks.length > 0 || strictPlugins.length > 0) &&
                this.entries.get(entry.id)?.status === "active")),
        )
      )
        throw new PackInstallError(
          "Plugin activation failed; the previous installation is still active",
          "activation_failed",
        );
      if (persist) {
        if (!this.config.profile)
          throw new Error("Profile changes require a writable profile path");
        this.writeProfile(this.config.profile, profile);
      }
    } catch (error) {
      await graph.close();
      throw error;
    }
    const previous = this.graph;
    this.graph = graph;
    this.packs = packs;
    this.entries = entries;
    this.profile = profile;
    this.profileError = undefined;
    this.revision = randomUUID();
    this.publish(tools);
    await previous.close();
    graph.activate();
  }

  private writeProfile(file: string, profile: Profile) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const next = file + "." + randomUUID();
    try {
      writeFileSync(next, stringify(profile), { mode: 0o600, flag: "wx" });
      renameSync(next, file);
    } catch (error) {
      if (existsSync(next)) unlinkSync(next);
      throw error;
    }
  }
}
