type Disposal = { dispose(): void };

export interface Pty {
  onData(listener: (data: string) => void): Disposal;
  onExit(listener: (event: { exitCode: number }) => void): Disposal;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(signal?: string): void;
}

export type SpawnPty = (
  file: string,
  args: string[],
  options: {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: Record<string, string>;
  },
) => Pty;

export function loadPty(): SpawnPty | undefined;
