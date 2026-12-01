import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { loadPty } from "@nas-hub/terminal-runtime";
import type { SpawnPty } from "@nas-hub/terminal-runtime";
import type { Config } from "../../config.js";
import type { StreamProvider } from "../../nodes/streams.js";
import { terminalControl, terminalSize } from "./protocol.js";
import type {
  TerminalEvent,
  TerminalSession,
  TerminalSize,
} from "./protocol.js";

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
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
];

export function terminalSpawner(config: Config): SpawnPty | undefined {
  if (!config.terminal || config.mock) return;
  return loadPty();
}

export function terminalStreamProvider(spawn: SpawnPty): StreamProvider {
  return (data, output) => {
    const session = openShell(spawn, terminalSize.parse(data), output);
    queueMicrotask(() => output({ type: "ready" }));
    return {
      input: (value) => session.control(terminalControl.parse(value)),
      close: session.close,
    };
  };
}

export function openShell(
  spawn: SpawnPty,
  size: TerminalSize,
  emit: (event: TerminalEvent) => void,
): TerminalSession {
  const windows = process.platform === "win32";
  const shell = windows
    ? process.env.ComSpec || "cmd.exe"
    : process.env.SHELL || "/bin/sh";
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => {
      const [key, value] = entry;
      return (
        value !== undefined &&
        (shellVariables.includes(key.toUpperCase()) || /^LC_[A-Z_]+$/.test(key))
      );
    }),
  );
  const home = homedir();
  const pty = spawn(shell, windows ? [] : ["-il"], {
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
