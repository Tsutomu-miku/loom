import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { parseKernelContract } from "../contracts.js";
import { packageRevision } from "../registry.js";
import { contained, packageTranslations } from "./files.js";
import {
  PackInstallError,
  resolveSource,
  sha,
  SourceGit,
  subpath,
} from "./source-resolver.js";
import type { GitAccess, Source } from "./source-resolver.js";
import type { PackManifest, PluginManifest, Profile } from "./types.js";

export { PackInstallError };
export type ProfilePack = NonNullable<Profile["packs"]>[number];
export type ProfilePlugin = NonNullable<Profile["plugins"]>[number];
type Input = {
  source: string;
  source_type?: "local" | "git";
  ref?: string;
  subpath?: string;
};
type Item = {
  kind: "plugin" | "pack";
  subpath: string;
  directory: string;
  manifest: PluginManifest | PackManifest;
};
type Checkout = {
  source: Source;
  commit?: string;
  items: Item[];
  kind: "collection" | "plugin" | "pack";
  cleanup(): Promise<void>;
};
const missing = () =>
  new PackInstallError("Source directory was not found", "path_not_found");

function itemAt(root: string, path: string): Item | undefined {
  const directory = path ? contained(root, path, "directory") : root;
  if (existsSync(join(directory, "plugin.yaml"))) {
    const manifest = parseKernelContract(
      "plugin",
      readFileSync(contained(directory, "plugin.yaml", "file"), "utf8"),
    );
    return { kind: "plugin", subpath: path, directory, manifest };
  }
  if (!existsSync(join(directory, "pack.yaml"))) return;
  const manifest = parseKernelContract(
    "pack",
    readFileSync(contained(directory, "pack.yaml", "file"), "utf8"),
  );
  const ids = new Set<string>();
  for (const entry of manifest.plugins) {
    const child = contained(directory, entry.path, "directory");
    const plugin = parseKernelContract(
      "plugin",
      readFileSync(contained(child, "plugin.yaml", "file"), "utf8"),
    );
    if (plugin.id !== entry.id || ids.has(entry.id))
      throw new Error("Plugin ID mismatch");
    ids.add(entry.id);
  }
  return { kind: "pack", subpath: path, directory, manifest };
}

function directories(directory: string) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map(({ name }) => name)
    .sort();
}

function discover(root: string, path: string) {
  let target: string;
  try {
    target = path ? contained(root, path, "directory") : root;
  } catch {
    throw missing();
  }
  let single;
  try {
    single = itemAt(root, path);
  } catch {
    throw new PackInstallError("Source contains an invalid manifest or path");
  }
  if (single) return { kind: single.kind, items: [single] };
  const found = directories(target);
  const candidates = found.flatMap((name) =>
    ["plugins", "packs"].includes(name)
      ? directories(contained(target, name, "directory")).map(
          (entry) => name + "/" + entry,
        )
      : [name],
  );
  if (candidates.length > 256)
    throw new PackInstallError("Source contains too many directories");
  const items = candidates.flatMap((name) => {
    try {
      const item = itemAt(root, path ? path + "/" + name : name);
      return item ? [item] : [];
    } catch {
      return [];
    }
  });
  if (!items.length)
    throw new PackInstallError("No valid plugin or Pack manifest was found");
  return { kind: "collection" as const, items };
}

export function describeItem(item: Item) {
  const { id, name, version, description } = item.manifest;
  const plugin =
    item.kind === "plugin" ? (item.manifest as PluginManifest) : undefined;
  const pack =
    item.kind === "pack" ? (item.manifest as PackManifest) : undefined;
  return {
    kind: item.kind,
    id,
    name,
    version,
    description,
    translations: packageTranslations(item.directory),
    subpath: item.subpath,
    actions: plugin?.actions?.map(({ id, name }) => ({ id, name })) ?? [],
    ui_slots: plugin?.ui?.slots?.map(({ slot }) => slot) ?? [],
    plugins: pack?.plugins.map(({ id }) => id) ?? [],
  };
}

export class PackInstaller {
  private readonly git: SourceGit;
  private readonly packRoot: string;
  private readonly pluginRoot: string;

  constructor(
    private readonly data: string,
    access: GitAccess,
  ) {
    this.git = new SourceGit(data, access);
    this.packRoot = join(data, "installed-packs");
    this.pluginRoot = join(data, "installed-plugins");
  }

  private root(kind: Item["kind"]) {
    return kind === "pack" ? this.packRoot : this.pluginRoot;
  }

  directory(entry: ProfilePack | ProfilePlugin, kind: Item["kind"] = "pack") {
    return entry.installed_at || entry.source_type === "git"
      ? contained(
          this.root(kind),
          entry.id + "/" + (entry.commit ?? "local"),
          "directory",
        )
      : entry.source;
  }

  async open(
    input: Input,
    prior?: ProfilePack | ProfilePlugin,
  ): Promise<Checkout> {
    await mkdir(this.data, { recursive: true, mode: 0o700 });
    const source = await resolveSource(input.source, input.ref, (url) =>
      this.git.refs(url),
    );
    if (input.source_type && isAbsolute(source.source))
      source.source_type = input.source_type;
    if (input.subpath) source.subpath = subpath(input.subpath);
    if (source.source_type === "local" && source.ref)
      throw new PackInstallError(
        "Local directories require no Git ref",
        "invalid_source",
      );
    if (source.source_type === "local") {
      let root: string;
      try {
        root = realpathSync(source.source);
        readdirSync(root);
      } catch {
        throw missing();
      }
      return {
        source,
        ...discover(root, source.subpath ?? ""),
        cleanup: async () => {},
      };
    }
    if (!source.ref) source.ref = await this.git.defaultBranch(source.source);
    const staging = await mkdtemp(join(this.data, ".source-"));
    const cleanup = () => rm(staging, { recursive: true, force: true });
    try {
      await this.git.run(["init", "-q"], undefined, staging);
      await this.git.run(
        [
          "fetch",
          "--quiet",
          ...(!prior?.commit ? ["--depth=1"] : []),
          "--no-tags",
          "--",
          source.source,
          source.ref ?? "HEAD",
        ],
        source.source,
        staging,
      );
      await this.git.run(
        ["checkout", "--quiet", "--detach", "FETCH_HEAD"],
        undefined,
        staging,
      );
      const commit = (
        await this.git.run(["rev-parse", "HEAD"], undefined, staging)
      ).stdout.trim();
      if (!sha.test(commit))
        throw new PackInstallError("Unsupported Git object ID");
      if (prior?.commit && prior.commit !== commit)
        await this.git
          .run(
            ["merge-base", "--is-ancestor", prior.commit, commit],
            undefined,
            staging,
          )
          .catch(() => {
            throw new PackInstallError(
              "Git update was not a fast-forward",
              "non_fast_forward",
            );
          });
      await rm(join(staging, ".git"), { recursive: true, force: true });
      return {
        source,
        commit,
        ...discover(staging, source.subpath ?? ""),
        cleanup,
      };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  async snapshot(checkout: Checkout, item: Item) {
    const root = this.root(item.kind);
    const family = join(root, item.manifest.id);
    if (family.startsWith(item.directory + "/") || family === item.directory)
      throw new PackInstallError(
        "Choose a directory outside the installation root",
        "invalid_source",
      );
    await mkdir(family, { recursive: true, mode: 0o700 });
    const staging = await mkdtemp(join(root, ".staging-"));
    const destination = join(family, checkout.commit ?? "local");
    try {
      await cp(item.directory, staging, {
        recursive: true,
        filter: (path) => !path.split("/").includes(".git"),
      });
      const revision = packageRevision(staging);
      if (existsSync(destination)) {
        if (packageRevision(destination) !== revision)
          throw new PackInstallError(
            "Installed snapshot does not match the selected version",
          );
        return async () => {};
      }
      await rename(staging, destination);
      return () => rm(destination, { recursive: true, force: true });
    } catch (error) {
      if (error instanceof PackInstallError) throw error;
      throw new PackInstallError("Source package contains invalid files");
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  sourceEntry(checkout: Checkout, item: Item) {
    return {
      ...checkout.source,
      subpath: item.subpath || undefined,
      id: item.manifest.id,
      commit: checkout.commit,
      installed_at: new Date().toISOString(),
    };
  }

  async prepare(input: Input, previous?: ProfilePack) {
    const checkout = await this.open(input, previous);
    const item = checkout.kind === "pack" ? checkout.items[0] : undefined;
    if (!item || (previous && item.manifest.id !== previous.id)) {
      await checkout.cleanup();
      throw new PackInstallError("Source does not contain the expected Pack");
    }
    return {
      manifest: item.manifest as PackManifest,
      entry: {
        ...previous,
        ...this.sourceEntry(checkout, item),
        enabled: previous?.enabled ?? true,
      } satisfies ProfilePack,
      move: () => this.snapshot(checkout, item),
      cleanup: checkout.cleanup,
    };
  }

  remove(id: string, kind: Item["kind"] = "pack") {
    return rm(join(this.root(kind), id), { recursive: true, force: true });
  }
}
