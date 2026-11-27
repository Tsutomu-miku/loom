import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { loadManifest } from "./contracts.js";
import type { Action, Manifest } from "./contracts.js";
import { Redactor } from "./secrets.js";

export interface Tool {
  directory: string;
  status: "loaded" | "disabled" | "invalid";
  manifest?: Manifest;
  revision?: string;
  errors: string[];
}

export interface CatalogFilters {
  tag?: string;
  kind?: string;
  keyword?: string;
  enabled?: boolean;
}

export interface Scope {
  tags?: string[];
  tools?: string[];
}

const validId = /^[a-z][a-z0-9-]{1,48}$/;

export function canSee(scope: Scope, tool: Tool): boolean {
  return (
    (!scope.tools ||
      scope.tools.includes(tool.manifest?.id ?? basename(tool.directory))) &&
    (!scope.tags ||
      tool.manifest?.tags?.some((tag) => scope.tags?.includes(tag)) === true)
  );
}

export class Registry {
  private tools = new Map<string, Tool>();

  constructor(
    private readonly root: string,
    private readonly redact: Redactor,
  ) {
    this.reload();
  }

  reload() {
    const tools = new Map<string, Tool>();
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !validId.test(entry.name)) continue;
      const directory = join(this.root, entry.name);
      let tool: Tool;
      try {
        const manifestEntry = readdirSync(directory, {
          withFileTypes: true,
        }).find((file) => file.name === "manifest.yaml");
        if (!manifestEntry) continue;
        if (!manifestEntry.isFile())
          throw new Error("manifest.yaml must be a regular file");
        const { manifest, errors } = loadManifest(
          readFileSync(join(directory, "manifest.yaml"), "utf8"),
        );
        if (manifest && manifest.id !== entry.name)
          errors.push("/id must match the directory name");
        const status =
          !manifest || errors.length
            ? "invalid"
            : manifest.enabled === false
              ? "disabled"
              : "loaded";
        tool = {
          directory,
          status,
          manifest,
          revision:
            status === "invalid" ? undefined : packageRevision(directory),
          errors: errors.map((error) => this.redact.text(error)),
        };
      } catch {
        tool = {
          directory,
          status: "invalid",
          errors: ["manifest.yaml could not be read as a regular file"],
        };
      }
      tools.set(entry.name, tool);
    }
    this.tools = tools;
  }

  catalog(scope: Scope, filters: CatalogFilters) {
    const keyword = filters.keyword?.toLowerCase();
    return Array.from(this.tools.entries()).flatMap(([id, tool]) => {
      const { manifest, status, errors } = tool;
      if (
        !canSee(scope, tool) ||
        (filters.enabled !== undefined &&
          (status === "loaded") !== filters.enabled) ||
        (filters.kind && filters.kind !== manifest?.kind) ||
        (filters.tag && !manifest?.tags?.includes(filters.tag))
      )
        return [];
      const actions = (
        status === "invalid" ? [] : (manifest?.actions ?? [])
      ).map(({ id: actionId, name, risk, description }) => ({
        id: actionId,
        name,
        risk,
        description,
        fqn: `${id}.${actionId}`,
      }));
      if (
        keyword &&
        ![
          id,
          manifest?.name,
          manifest?.description,
          ...(manifest?.tags ?? []),
          ...actions.flatMap((action) => [
            action.id,
            action.name,
            action.description,
          ]),
        ].some((value) => value?.toLowerCase().includes(keyword))
      )
        return [];
      return [
        {
          id,
          name: manifest?.name ?? id,
          version: manifest?.version,
          kind: manifest?.kind,
          description: manifest?.description,
          tags: manifest?.tags ?? [],
          status,
          ui: status === "invalid" ? undefined : manifest?.ui,
          health: "unchecked",
          errors,
          actions,
        },
      ];
    });
  }

  find(
    scope: Scope,
    fqn: string,
  ): { tool: Tool; action: Action; manifest: Manifest } | undefined {
    const [toolId, actionId, ...extra] = fqn.split(".");
    if (!toolId || !actionId || extra.length) return;
    const tool = this.tools.get(toolId);
    if (!tool?.manifest || tool.status === "invalid" || !canSee(scope, tool))
      return;
    const action = tool.manifest.actions.find(
      (candidate) => candidate.id === actionId,
    );
    if (action) return { tool, action, manifest: tool.manifest };
  }
}

// Include helper scripts in the approval fingerprint, including their relative names.
export function packageRevision(root: string): string {
  if (!lstatSync(root).isDirectory())
    throw new Error("tool package must be a regular directory");
  const hash = createHash("sha256");
  const visit = (directory: string, prefix: string) => {
    const files = readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, "en"),
    );
    for (const file of files) {
      const relative = prefix + file.name;
      const absolute = join(directory, file.name);
      if (file.isDirectory()) visit(absolute, relative + "/");
      else if (file.isFile())
        hash.update(
          JSON.stringify([
            relative,
            createHash("sha256").update(readFileSync(absolute)).digest("hex"),
          ]),
        );
      else
        throw new Error(
          "tool packages may contain only regular files and directories",
        );
    }
  };
  visit(root, "");
  return hash.digest("hex");
}
