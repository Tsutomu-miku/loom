import { createServer } from "./api.js";
import { loadConfig } from "./config.js";

try {
  const config = loadConfig();
  const app = createServer(config);
  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    void app.close().catch(() => {
      process.exitCode = 1;
    });
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const address = await app.listen({ host: config.host, port: config.port });
    console.log(`nas-hub listening at ${address}`);
  } catch {
    await app.close();
    throw new Error("HTTP server could not start");
  }
} catch (error) {
  const reason =
    error instanceof Error &&
    "code" in error &&
    error.code === "ERR_SQLITE_ERROR"
      ? "SQLite initialization failed. Check the data directory and whether another instance is running"
      : error instanceof Error
        ? error.message
        : "Initialization failed";
  console.error(reason);
  process.exitCode = 1;
}
