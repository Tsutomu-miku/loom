import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export type Source = {
  source: string;
  source_type: "local" | "git";
  ref?: string;
  subpath?: string;
};
export class PackInstallError extends Error {
  constructor(
    message: string,
    readonly code = "invalid_manifest",
  ) {
    super(message);
  }
}

export const sha = /^[0-9a-f]{40}$/;
const repoId = /^[a-zA-Z0-9_.-]+$/;
const reference = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/;
const exec = promisify(execFile);

export function subpath(value: string) {
  if (
    value.length > 700 ||
    /[\\\u0000-\u001f\u007f%]/.test(value) ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new PackInstallError("Invalid source directory", "invalid_source");
  return value;
}

export function refName(value: string | undefined) {
  if (
    value &&
    (!reference.test(value) ||
      value.includes("..") ||
      value.includes("//") ||
      value.startsWith("refs/pull/"))
  )
    throw new PackInstallError("Invalid Git reference", "invalid_source");
  return value || undefined;
}

const invalid = () =>
  new PackInstallError(
    "Invalid source link or embedded credentials",
    "invalid_source",
  );
function segments(path: string) {
  const raw = path.replace(/^\//, "").replace(/\/$/, "");
  return raw
    ? raw.split("/").map((part) => {
        try {
          const value = decodeURIComponent(part);
          if (value.includes("/")) throw invalid();
          return subpath(value);
        } catch {
          throw invalid();
        }
      })
    : [];
}

export async function resolveSource(
  input: string,
  explicitRef?: string,
  refs: (source: string) => Promise<string[]> = async () => [],
): Promise<Source> {
  input = input.trim();
  if (!input || /[\\\u0000-\u001f\u007f]/.test(input)) throw invalid();
  const ref = refName(explicitRef);
  if (isAbsolute(input) || /^\.\.?\//.test(input))
    return { source: resolve(input), source_type: ref ? "git" : "local", ref };
  if (input.startsWith("github:")) {
    const [location, fragment, extra] = input.slice(7).split("#");
    if (!location || extra !== undefined) throw invalid();
    const [owner, repo, ...rest] = segments(location);
    if (!owner || !repo || !repoId.test(owner) || !repoId.test(repo))
      throw invalid();
    return {
      source: `https://github.com/${owner}/${repo.replace(/\.git$/i, "")}.git`,
      source_type: "git",
      ref: ref ?? refName(fragment),
      subpath: rest.length ? subpath(rest.join("/")) : undefined,
    };
  }
  const scp = /^git@([a-zA-Z0-9.-]+):([^?#]+)$/.exec(input);
  if (scp) input = `ssh://git@${scp[1]}/${scp[2]}`;
  const gitPrefix = input.startsWith("git+https://");
  if (gitPrefix) input = input.slice(4);
  // URL normalizes dot segments, so reject them in the raw path first.
  const rawPath = /^[a-z]+:\/\/[^/?#]*(\/[^?#]*)?/i.exec(input)?.[1] ?? "";
  segments(rawPath);
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw invalid();
  }
  if (url.protocol === "file:") {
    if (url.username || url.password || url.search || url.hash) throw invalid();
    try {
      return {
        source: fileURLToPath(url),
        source_type: ref ? "git" : "local",
        ref,
      };
    } catch {
      throw invalid();
    }
  }
  if (
    !["https:", "ssh:"].includes(url.protocol) ||
    !url.hostname ||
    url.password ||
    (url.username && !(url.protocol === "ssh:" && url.username === "git"))
  )
    throw invalid();
  const fragment = gitPrefix ? refName(url.hash.slice(1)) : undefined;
  if (url.protocol === "https:" && url.host === "github.com") {
    const [owner, repository, route, ...path] = segments(url.pathname);
    const repo = repository?.replace(/\.git$/i, "");
    if (!owner || !repo || !repoId.test(owner) || !repoId.test(repo))
      throw invalid();
    const source = `https://github.com/${owner}/${repo}.git`;
    if (!route) return { source, source_type: "git", ref: ref ?? fragment };
    if (!["tree", "blob"].includes(route) || !path[0]) throw invalid();
    const joined = path.join("/");
    const match = sha.test(path[0])
      ? path[0]
      : (await refs(source))
          .filter((name) => joined === name || joined.startsWith(name + "/"))
          .sort((a, b) => b.length - a.length)[0];
    if (!match)
      throw new PackInstallError(
        "Git reference or directory was not found",
        "path_not_found",
      );
    const rest = path.slice(match.split("/").length);
    if (route === "blob" && !rest.pop()) throw invalid();
    return {
      source,
      source_type: "git",
      ref: ref ?? refName(match),
      subpath: rest.length ? subpath(rest.join("/")) : undefined,
    };
  }
  if (url.search) throw invalid();
  url.hash = "";
  return { source: url.href, source_type: "git", ref: ref ?? fragment };
}

export interface GitAccess {
  githubToken?: string;
  gitProxy?: string;
  githubDeployKey?: { repository: string; keyFile: string; knownHosts: string };
}

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

export class SourceGit {
  constructor(
    private readonly directory: string,
    private readonly access: GitAccess,
  ) {}

  async run(args: string[], source?: string, cwd = this.directory) {
    const env = { ...process.env };
    for (const name of Object.keys(env))
      if (
        /^(?:GIT_|(?:LOOM|NASHUB)_GITHUB_|SSH_ASKPASS)/.test(name) ||
        name === "HUB_SOURCE_TOKEN"
      )
        delete env[name];
    Object.assign(env, {
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      LC_ALL: "C",
      GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes",
    });
    const options = [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "protocol.ext.allow=never",
      "-c",
      "submodule.recurse=false",
      "-c",
      "http.followRedirects=false",
      "-c",
      "credential.helper=",
    ];
    if (this.access.gitProxy)
      Object.assign(env, {
        HTTPS_PROXY: this.access.gitProxy,
        https_proxy: this.access.gitProxy,
      });
    let temporary: string | undefined;
    let transport = source;
    const key = this.access.githubDeployKey;
    const github =
      /^https:\/\/github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)\.git$/.exec(
        source ?? "",
      );
    if (
      github &&
      key &&
      github[1]?.toLowerCase() === key.repository.toLowerCase()
    ) {
      transport = `ssh://git@ssh.github.com:443/${github[1]}.git`;
      env.GIT_SSH_COMMAND +=
        " -o IdentitiesOnly=yes -o IdentityAgent=none -o UserKnownHostsFile=" +
        quote(key.knownHosts) +
        " -i " +
        quote(key.keyFile);
    }
    try {
      if (github && transport === source && this.access.githubToken) {
        temporary = await mkdtemp(join(tmpdir(), "nashub-git-"));
        const file = join(temporary, "askpass");
        await writeFile(
          file,
          "#!/bin/sh\ncase \"$1\" in Username*) printf '%s\\n' x-access-token;; Password*) printf '%s\\n' \"$HUB_SOURCE_TOKEN\";; *) exit 1;; esac\n",
          { mode: 0o700, flag: "wx" },
        );
        env.GIT_ASKPASS = file;
        env.HUB_SOURCE_TOKEN = this.access.githubToken;
      }
      return await exec(
        "git",
        [
          ...options,
          ...args.map((arg) => (arg === source && transport ? transport : arg)),
        ],
        { cwd, timeout: 45000, maxBuffer: 1024 * 1024, env },
      );
    } catch (error) {
      // Use fixed errors: Git stderr can contain credentials echoed by a proxy.
      const failure = error as { stderr?: string; killed?: boolean };
      const message = failure.stderr ?? "";
      if (
        /authentication|username|permission denied|403|401|repository not found/i.test(
          message,
        )
      )
        throw new PackInstallError(
          "Git authentication failed",
          "auth_required",
        );
      if (
        failure.killed ||
        /could not resolve|proxy|failed to connect|timed out|network|SSL|TLS|connection|HTTP\/2/i.test(
          message,
        )
      )
        throw new PackInstallError("Git connection failed", "network_error");
      throw new PackInstallError(
        "Git reference or directory was not found",
        "path_not_found",
      );
    } finally {
      if (temporary) await rm(temporary, { recursive: true, force: true });
    }
  }

  async defaultBranch(source: string) {
    const { stdout } = await this.run(
      ["ls-remote", "--symref", "--", source, "HEAD"],
      source,
    );
    return refName(/^ref: refs\/heads\/([^\t]+)\tHEAD$/m.exec(stdout)?.[1]);
  }

  async refs(source: string) {
    const { stdout } = await this.run(
      ["ls-remote", "--heads", "--tags", "--refs", "--", source],
      source,
    );
    return stdout
      .trim()
      .split("\n")
      .flatMap((line) => {
        const match = /\trefs\/(?:heads|tags)\/(.+)$/.exec(line);
        return match?.[1] ? [match[1]] : [];
      });
  }
}
