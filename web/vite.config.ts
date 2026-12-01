import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const target =
  process.env.LOOM_DEV_API_URL ??
  process.env.NASHUB_DEV_API_URL ??
  "http://127.0.0.1:3080";

export default defineConfig({
  plugins: [react(), tailwind()],
  build: {
    rollupOptions: {
      input: {
        workbench: fileURLToPath(new URL("./index.html", import.meta.url)),
        terminal: fileURLToPath(
          new URL("./terminal-frame.html", import.meta.url),
        ),
      },
    },
  },
  server: { proxy: { "/api": { target, ws: true }, "/health": target } },
});
