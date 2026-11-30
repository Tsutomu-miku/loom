import { z } from "zod";

const plugin = "[a-z][a-z0-9-]{1,48}";
const writable = new RegExp(
  `^(?:sources/(?:inspect|install)|packs/install|plugins/reload|(?:packs|plugins)/${plugin}/(?:toggle|update))$`,
);
const removable = new RegExp(`^(?:packs|plugins)/${plugin}$`);

export const manageFields = z
  .object({
    method: z.enum(["GET", "POST", "DELETE"]),
    path: z.string().max(120),
    body: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(({ method, path }) => {
    if (method === "GET") return path === "packs" || path === "plugins";
    return method === "POST" ? writable.test(path) : removable.test(path);
  });

export const manageResult = z.object({
  type: z.literal("plugin.manage.result"),
  req_id: z.uuid(),
  status: z.number().int().min(200).max(599),
  data: z.unknown(),
});
