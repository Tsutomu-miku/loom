import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

const target =
  process.env.LOOM_DEV_API_URL ??
  process.env.NASHUB_DEV_API_URL ??
  "http://127.0.0.1:3080";

export default defineConfig({
  plugins: [react(), tailwind()],
  server: { proxy: { "/api": { target, ws: true }, "/health": target } },
});
