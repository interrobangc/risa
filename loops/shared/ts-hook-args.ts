// Node's arguments before a Risa module whose imports reach .ts files: under node_modules, where
// Node strips no types, the preload of loops/commands/ts-hook.mjs, as bin/risa gives its own
// children (RISA-2654); else none.
import { join } from "node:path";

export const TS_HOOK_ARGS: string[] = import.meta.url.includes("/node_modules/")
  ? ["--import", join(import.meta.dirname, "..", "commands", "ts-hook.mjs")]
  : [];
