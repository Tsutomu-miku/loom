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

export function loadConfig() {
  const adminToken = token.safeParse(process.env.NASHUB_ADMIN_TOKEN);
  if (!adminToken.success)
    throw new Error(
      "Set NASHUB_ADMIN_TOKEN to a random token of at least 24 characters",
    );
  const tokenFile = process.env.NASHUB_GITHUB_TOKEN_FILE;
  let githubToken = process.env.NASHUB_GITHUB_TOKEN?.trim() || undefined;
  if (tokenFile) {
    if ((statSync(tokenFile).mode & 0o077) !== 0)
      throw new Error("GitHub token file must be private");
    githubToken = readFileSync(tokenFile, "utf8").trim();
  }
  if (githubToken && !token.safeParse(githubToken).success)
    throw new Error("Invalid GitHub token configuration");
  const keyFile = process.env.NASHUB_GITHUB_SSH_KEY_FILE;
  const repository = process.env.NASHUB_GITHUB_SSH_REPOSITORY;
  const knownHosts = process.env.NASHUB_GITHUB_SSH_KNOWN_HOSTS;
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
  try {
    configuredAgents = agents.parse(
      JSON.parse(process.env.NASHUB_AGENTS ?? "[]"),
    );
    toolConfig = settings.parse(
      process.env.NASHUB_TOOL_CONFIG_FILE
        ? JSON.parse(readFileSync(process.env.NASHUB_TOOL_CONFIG_FILE, "utf8"))
        : {},
    );
  } catch {
    throw new Error(
      "Invalid NASHUB_AGENTS or NASHUB_TOOL_CONFIG_FILE configuration",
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
  const port = Number(process.env.NASHUB_PORT ?? 3080);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Invalid NASHUB_PORT");
  const tools = resolve(process.env.NASHUB_TOOLS_DIR ?? resolve(root, "tools"));
  if (!existsSync(tools)) throw new Error("NASHUB_TOOLS_DIR does not exist");
  const configuredWeb =
    process.env.NASHUB_WEB_DIR ?? process.env.NAS_HUB_WEB_DIR;
  const web = resolve(configuredWeb ?? resolve(root, "web/dist"));
  const hasWeb = existsSync(resolve(web, "index.html"));
  if (configuredWeb && !hasWeb)
    throw new Error("Web build index.html does not exist");
  const data = resolve(process.env.NASHUB_DATA_DIR ?? resolve(root, "data"));
  const profile = resolve(
    process.env.NASHUB_PROFILE_FILE ?? resolve(data, "profile.yaml"),
  );
  const defaultProfile =
    !process.env.NASHUB_PROFILE_FILE && !process.env.NASHUB_TOOLS_DIR
      ? resolve(root, "profiles/default.profile.yaml")
      : undefined;
  if (process.env.NASHUB_PROFILE_FILE && !existsSync(profile))
    throw new Error("NASHUB_PROFILE_FILE does not exist");
  return {
    identities,
    githubToken,
    githubDeployKey,
    gitProxy: process.env.NASHUB_GIT_PROXY,
    tools,
    toolConfig,
    port,
    host: process.env.NASHUB_HOST ?? "127.0.0.1",
    data,
    profile,
    defaultProfile,
    mock: process.env.NASHUB_MOCK === "1",
    web: hasWeb ? web : undefined,
  };
}

export type Config = Omit<
  ReturnType<typeof loadConfig>,
  "githubToken" | "githubDeployKey" | "gitProxy"
> &
  Partial<
    Pick<
      ReturnType<typeof loadConfig>,
      "githubToken" | "githubDeployKey" | "gitProxy"
    >
  >;
