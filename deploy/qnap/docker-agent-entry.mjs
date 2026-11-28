import { spawn } from "node:child_process";
import { createServer, connect } from "node:net";

const [entry, workbenchHost = "debian-runtime", workbenchPort = "3090"] =
  process.argv.slice(2);
const port = Number(workbenchPort);
if (!entry || !Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("Specify the Docker agent entry and Workbench upstream");

const child = spawn(process.execPath, [entry], { stdio: "inherit" });
const connections = new Set();
const gateway = createServer((client) => {
  connections.add(client);
  const upstream = connect({ host: workbenchHost, port });
  const release = () => {
    connections.delete(client);
    client.destroy();
    upstream.destroy();
  };
  for (const socket of [client, upstream]) {
    socket.setTimeout(120_000);
    socket.on("timeout", release);
    socket.on("error", release);
    socket.on("close", release);
  }
  client.pipe(upstream).pipe(client);
});
gateway.maxConnections = 128;
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  gateway.close();
  for (const connection of connections) connection.destroy();
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGTERM");
}
child.on("error", (error) => {
  console.error("Docker agent could not start:", error.code);
  process.exitCode = 1;
  stop();
});
child.on("exit", () => {
  if (!stopping) process.exitCode = 1;
  stop();
});
gateway.on("error", (error) => {
  console.error("Workbench forwarding could not start:", error.code);
  process.exitCode = 1;
  stop();
});
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, stop);
gateway.listen(3081, "0.0.0.0", () =>
  console.log("Workbench forwarding ready"),
);
