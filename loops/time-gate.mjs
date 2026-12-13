// A door (mjs-to-ts): CT imports this path from
// node_modules, where Node strips no types; it loads Risa's ts hook there, then loops/time-gate.ts.
import { isMain } from "./shared/is-main.mjs";

if (import.meta.url.includes("/node_modules/")) await import("./commands/ts-hook.mjs");
const m = await import("./time-gate.ts");
export const {
  DEFAULT_LIMITS,
  DEFAULT_LOCAL_MODES,
  DEFAULT_QUIET_LOAD_PER_CORE,
  LOCAL_MEASURE,
  MEASURES,
  gatesFrom,
  gatesProblems,
  measureForMode,
  timeGate,
} = m;

if (isMain(import.meta.url)) m.main(process.argv.slice(2));
