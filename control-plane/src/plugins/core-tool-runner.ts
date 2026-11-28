import { join } from "node:path";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { loadManifest } from "../contracts.js";
import { packageRevision } from "../registry.js";
import type { Tool } from "../registry.js";

export const toolRunner = {
  id: "core-tool-runner",
  name: "Action Runner",
  scan(root: string, reserved: ReadonlySet<string>) {
    const tools = new Map<string, Tool>();
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        reserved.has(entry.name) ||
        !/^[a-z][a-z0-9-]{1,48}$/.test(entry.name)
      )
        continue;
      const directory = join(root, entry.name);
      const file = join(directory, "manifest.yaml");
      try {
        if (!lstatSync(file).isFile())
          throw new Error("manifest.yaml must be a regular file");
        tools.set(entry.name, toolRunner.load(directory, entry.name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          tools.set(entry.name, {
            directory,
            status: "invalid",
            errors: ["manifest.yaml could not be read as a regular file"],
          });
      }
    }
    return tools;
  },
  load(directory: string, id: string): Tool {
    const { manifest, errors } = loadManifest(
      readFileSync(join(directory, "manifest.yaml"), "utf8"),
    );
    if (manifest && manifest.id !== id)
      errors.push("/id must match the directory name");
    const status =
      !manifest || errors.length
        ? "invalid"
        : manifest.enabled === false
          ? "disabled"
          : "loaded";
    return {
      directory,
      status,
      manifest,
      errors,
      revision: status === "invalid" ? undefined : packageRevision(directory),
    };
  },
};
