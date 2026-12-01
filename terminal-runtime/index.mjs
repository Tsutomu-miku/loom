import { createRequire } from "node:module";

const loadNativeModule = createRequire(import.meta.url);

export function loadPty() {
  try {
    return loadNativeModule("node-pty").spawn;
  } catch {
    return undefined;
  }
}
