import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Identity } from "./store.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const token = z.string().regex(/^[!-~]{24,512}$/);
const agents = z.array(
  z
    .object({
      name: z.string().regex(/^[a-z][a-z0-9-]{0,48}$/),
      token,
      tags: z.array(z.string()).optional(),
      tools: z.array(z.string()).optional(),
      allow_write: z.boolean().optional(),
    })
    .strict(),
);
const settings = z.record(z.string(), z.record(z.string(), z.unknown()));

export function loomEnv(name: string) {
  return process.env["LOOM_" + name] ?? process.env["NASHUB_" + name];
}

type Overrides = {
  adminToken?: string;
  data?: string;
  profile?: string;
  tools?: string;
  edge?: boolean;
  nodeSecret?: string;
};

export function loadConfig(overrides: Overrides = {}) {
  const adminToken = token.safeParse(
    overrides.adminToken ?? loomEnv("ADMIN_TOKEN"),
  );
  if (!adminToken.success)
    throw new Error(
      "Set LOOM_ADMIN_TOKEN to a random token of at least 24 characters",
    );
  const tokenFile = loomEnv("GITHUB_TOKEN_FILE");
  let githubToken = loomEnv("GITHUB_TOKEN")?.trim() || undefined;
  if (tokenFile) {
    if ((statSync(tokenFile).mode & 0o077) !== 0)
      throw new Error("GitHub token file must be private");
    githubToken = readFileSync(tokenFile, "utf8").trim();
  }
  if (githubToken && !token.safeParse(githubToken).success)
    throw new Error("Invalid GitHub token configuration");
  const keyFile = loomEnv("GITHUB_SSH_KEY_FILE");
  const repository = loomEnv("GITHUB_SSH_REPOSITORY");
  const knownHosts = loomEnv("GITHUB_SSH_KNOWN_HOSTS");
  if (
    keyFile &&
    (!repository || !knownHosts || (statSync(keyFile).mode & 0o077) !== 0)
  )
    throw new Error("Invalid GitHub deploy key configuration");
  const githubDeployKey =
    keyFile && repository && knownHosts
      ? { keyFile, repository, knownHosts }
      : undefined;
  let configuredAgents;
  let toolConfig;
  const toolConfigFile = loomEnv("TOOL_CONFIG_FILE");
  try {
    configuredAgents = agents.parse(
      JSON.parse(overrides.edge ? "[]" : (loomEnv("AGENTS") ?? "[]")),
    );
    toolConfig = settings.parse(
      toolConfigFile ? JSON.parse(readFileSync(toolConfigFile, "utf8")) : {},
    );
  } catch {
    throw new Error(
      "Invalid NASHUB_AGENTS or LOOM_TOOL_CONFIG_FILE configuration",
    );
  }
  const identities: { token: string; identity: Identity }[] = [
    {
      token: adminToken.data,
      identity: { role: "human_admin", actor: "human:admin" },
    },
    ...configuredAgents.map(({ name, token, ...scope }) => ({
      token,
      identity: { role: "agent" as const, actor: `agent:${name}`, ...scope },
    })),
  ];
  if (
    new Set(identities.map((entry) => entry.token)).size !==
      identities.length ||
    new Set(identities.map((entry) => entry.identity.actor)).size !==
      identities.length
  ) {
    throw new Error("Token values and actor names must be unique");
  }
  const port = overrides.edge ? 0 : Number(loomEnv("PORT") ?? 3080);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Invalid LOOM_PORT");
  const tools = resolve(
    overrides.tools ?? loomEnv("TOOLS_DIR") ?? resolve(root, "tools"),
  );
  if (!existsSync(tools)) throw new Error("LOOM_TOOLS_DIR does not exist");
  const configuredWeb = loomEnv("WEB_DIR") ?? process.env.NAS_HUB_WEB_DIR;
  const web = resolve(configuredWeb ?? resolve(root, "web/dist"));
  const hasWeb = existsSync(resolve(web, "index.html"));
  if (configuredWeb && !hasWeb)
    throw new Error("Web build index.html does not exist");
  const data = resolve(
    overrides.data ??
      loomEnv("DATA_DIR") ??
      resolve(root, overrides.edge ? "node-data" : "data"),
  );
  const configuredProfile = overrides.profile ?? loomEnv("PROFILE_FILE");
  const profile = resolve(configuredProfile ?? resolve(data, "profile.yaml"));
  const defaultProfile =
    !configuredProfile && !overrides.tools && !loomEnv("TOOLS_DIR")
      ? resolve(root, "profiles/default.profile.yaml")
      : undefined;
  if (configuredProfile && !existsSync(profile))
    throw new Error("LOOM_PROFILE_FILE does not exist");
  return {
    identities,
    githubToken,
    githubDeployKey,
    gitProxy: loomEnv("GIT_PROXY"),
    tools,
    toolConfig,
    port,
    host: overrides.edge ? "127.0.0.1" : (loomEnv("HOST") ?? "127.0.0.1"),
    data,
    profile,
    defaultProfile,
    mock: loomEnv("MOCK") === "1",
    terminal: loomEnv("TERMINAL") === "1",
    web: hasWeb && !overrides.edge ? web : undefined,
    nodeSecret: overrides.nodeSecret,
  };
}

export type Config = Omit<
  ReturnType<typeof loadConfig>,
  "githubToken" | "githubDeployKey" | "gitProxy" | "nodeSecret" | "terminal"
> &
  Partial<
    Pick<
      ReturnType<typeof loadConfig>,
      "githubToken" | "githubDeployKey" | "gitProxy" | "nodeSecret" | "terminal"
    >
  >;
