import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import type { IPty, spawn } from "node-pty";
import type { Config } from "../config.js";
import type {
  TerminalEvent,
  TerminalSession,
  TerminalSize,
} from "./protocol.js";

const require = createRequire(import.meta.url);
const shellVariables = [
  "HOME",
  "PATH",
  "LANG",
  "LOGNAME",
  "USER",
  "SYSTEMROOT",
  "WINDIR",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  "TMPDIR",
  "COMSPEC",
  "PATHEXT",
];

export function terminalSpawner(config: Config): typeof spawn | undefined {
  if (!config.terminal || config.mock) return;
  try {
    return (require("node-pty") as typeof import("node-pty")).spawn;
  } catch {
    // Loom can still run on a host where the optional native module is absent.
  }
}

export function openShell(
  spawn: typeof import("node-pty").spawn,
  size: TerminalSize,
  emit: (event: TerminalEvent) => void,
): TerminalSession {
  const windows = process.platform === "win32";
  const shell = windows
    ? process.env.ComSpec || "cmd.exe"
    : process.env.SHELL || "/bin/sh";
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) =>
        value !== undefined &&
        (shellVariables.includes(key.toUpperCase()) ||
          /^LC_[A-Z_]+$/.test(key)),
    ),
  );
  const home = homedir();
  const pty: IPty = spawn(shell, windows ? [] : ["-i"], {
    cols: size.cols,
    rows: size.rows,
    name: "xterm-256color",
    cwd: existsSync(home) ? home : process.cwd(),
    env,
  });
  let exited = false;
  let closing = false;
  let forceKill: NodeJS.Timeout | undefined;
  const data = pty.onData((text) => emit({ type: "output", data: text }));
  const exit = pty.onExit(({ exitCode }) => {
    exited = true;
    clearTimeout(forceKill);
    data.dispose();
    exit.dispose();
    if (!closing) emit({ type: "exit", code: exitCode });
  });
  return {
    control(command) {
      if (exited || closing) return;
      if (command.type === "input") pty.write(command.data);
      else if (command.type === "resize")
        pty.resize(command.cols, command.rows);
      else if (command.paused) pty.pause();
      else pty.resume();
    },
    close() {
      if (exited || closing) return;
      closing = true;
      data.dispose();
      pty.kill();
      if (!windows && !exited)
        forceKill = setTimeout(() => pty.kill("SIGKILL"), 2000).unref();
    },
  };
}
