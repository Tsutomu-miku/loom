import { writeFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
const { input } = JSON.parse(await text(process.stdin));
const status = input.stack === "network" ? "protected" : "update_available";
await writeFile(
  process.env.NASHUB_RESULT_FILE,
  JSON.stringify({
    ok: true,
    summary: "Synthetic fixture result",
    data: {
      checked_count: 1,
      updates_available: status === "protected" ? 0 : 1,
      items: [{ status }],
    },
  }),
);
