import { setTimeout as delay } from "node:timers/promises";
import { isObject } from "./contracts.js";

export async function waitForRun<T>(
  initial: T,
  read: (id: string, signal: AbortSignal) => T | Promise<T>,
  waitMs: number,
) {
  let run = initial;
  const deadline = performance.now() + waitMs;
  const expiration = AbortSignal.timeout(waitMs);
  let interval = 80;
  while (
    isObject(run) &&
    (run.status === "queued" || run.status === "running") &&
    typeof run.run_id === "string" &&
    performance.now() < deadline
  ) {
    const id = run.run_id;
    await delay(Math.max(0, Math.min(interval, deadline - performance.now())));
    if (performance.now() >= deadline) break;
    try {
      run = await read(id, expiration);
    } catch (error) {
      if (expiration.aborted) return run;
      throw error;
    }
    interval = Math.min(300, interval * 2);
  }
  return run;
}
