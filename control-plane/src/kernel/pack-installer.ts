import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseKernelContract } from "../contracts.js";
import { packageRevision } from "../registry.js";
import { contained } from "./files.js";
import type { PackManifest, Profile } from "./types.js";

type Source = { source: string; source_type?: "local" | "git"; ref?: string };
export type ProfilePack = NonNullable<Profile["packs"]>[number];
export class PackInstallError extends Error {}

const exec = promisify(execFile);
function git(directory: string, args: string[]) {
  return exec(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "protocol.ext.allow=never",
      "-c",
      "submodule.recurse=false",
      ...args,
    ],
    {
      cwd: directory,
      timeout: 60000,
      maxBuffer: 512 * 1024,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
      },
    },
  );
}

function normalize(source: string) {
  if (isAbsolute(source) || source.startsWith("./") || source.startsWith("../"))
    return resolve(source);
  let url;
  try {
    url = new URL(source);
  } catch {
    throw new PackInstallError("Enter a Git URL or an absolute server path");
  }
  if (url.protocol === "file:") return fileURLToPath(url);
  if (
    !["https:", "ssh:"].includes(url.protocol) ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol === "https:" && url.username)
  )
    throw new PackInstallError(
      "Use HTTPS, SSH or a local path without embedded credentials",
    );
  return url.href;
}

export class PackInstaller {
  readonly root: string;
  constructor(data: string) {
    this.root = join(data, "installed-packs");
  }

  directory(entry: ProfilePack) {
    return entry.installed_at || entry.source_type === "git"
      ? contained(
          this.root,
          entry.id + "/" + (entry.commit ?? "local"),
          "directory",
        )
      : entry.source;
  }

  async prepare(input: Source, previous?: ProfilePack) {
    const source = normalize(input.source.trim());
    const kind = input.source_type ?? "git";
    const ref = input.ref?.trim() || undefined;
    if (
      ref &&
      (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/.test(ref) ||
        ref.includes("..") ||
        ref.includes("//") ||
        ref.startsWith("refs/pull/"))
    )
      throw new PackInstallError("Invalid Git reference");
    if (kind === "local" && (!isAbsolute(source) || ref))
      throw new PackInstallError(
        "Local directories require an absolute path and no Git ref",
      );
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const staging = await mkdtemp(join(this.root, ".staging-"));
    try {
      let commit: string | undefined;
      if (kind === "git") {
        try {
          await git(staging, ["init", "-q"]);
          await git(staging, [
            "fetch",
            "--quiet",
            ...(!previous ? ["--depth=1"] : []),
            "--no-tags",
            "--",
            source,
            ref ?? "HEAD",
          ]);
          await git(staging, ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
          commit = (await git(staging, ["rev-parse", "HEAD"])).stdout.trim();
          if (!/^[0-9a-f]{40}$/.test(commit))
            throw new Error("Unsupported Git object ID");
          if (previous?.commit && previous.commit !== commit)
            await git(staging, [
              "merge-base",
              "--is-ancestor",
              previous.commit,
              commit,
            ]);
        } catch {
          throw new PackInstallError(
            previous
              ? "Git update failed or was not a fast-forward"
              : "Git checkout failed. Check the URL, ref and credentials",
          );
        }
        await rm(join(staging, ".git"), { recursive: true, force: true });
      } else {
        if (staging.startsWith(source + "/"))
          throw new PackInstallError(
            "Choose a directory outside the Pack installation root",
          );
        await cp(source, staging, {
          recursive: true,
          filter: (path) => !path.split("/").includes(".git"),
        });
      }
      let manifest: PackManifest;
      try {
        packageRevision(staging);
        manifest = parseKernelContract(
          "pack",
          readFileSync(contained(staging, "pack.yaml", "file"), "utf8"),
        );
        const ids = new Set<string>();
        for (const plugin of manifest.plugins) {
          const directory = contained(staging, plugin.path, "directory");
          const child = parseKernelContract(
            "plugin",
            readFileSync(contained(directory, "plugin.yaml", "file"), "utf8"),
          );
          if (child.id !== plugin.id || ids.has(child.id))
            throw new Error("Plugin ID mismatch");
          ids.add(child.id);
        }
      } catch {
        throw new PackInstallError("Pack contains invalid manifests or paths");
      }
      if (previous && manifest.id !== previous.id)
        throw new PackInstallError("The repository changed its Pack ID");
      return {
        manifest,
        entry: {
          ...previous,
          id: manifest.id,
          source,
          source_type: kind,
          ref,
          commit,
          installed_at: new Date().toISOString(),
          enabled: previous?.enabled ?? true,
        } satisfies ProfilePack,
        move: async () => {
          const family = join(this.root, manifest.id);
          await mkdir(family, { recursive: true, mode: 0o700 });
          const destination = join(family, commit ?? "local");
          if (existsSync(destination)) {
            // Never replace a checkout another persisted version can still use.
            if (packageRevision(destination) !== packageRevision(staging))
              throw new PackInstallError(
                "Installed Pack snapshot does not match the selected version",
              );
            return () => Promise.resolve();
          }
          await rename(staging, destination);
          return () => rm(destination, { recursive: true, force: true });
        },
        cleanup: () => rm(staging, { recursive: true, force: true }),
      };
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
  }

  // The caller has already removed the Profile entry.
  async remove(id: string) {
    const directory = join(this.root, id);
    await rm(directory, { recursive: true, force: true });
  }
}
