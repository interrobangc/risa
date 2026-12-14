// A door (mjs-to-ts): Claude's status line and stop hook run this path with plain node
// (context-settings.json); under node_modules it loads Risa's ts hook, then loops/cost/usage.ts.
import { isMain } from "../shared/is-main.mjs";

if (import.meta.url.includes("/node_modules/")) await import("../commands/ts-hook.mjs");
const m = await import("./usage.ts");
export const {
  clock,
  mergeReadings,
  readUsage,
  stallHolds,
  staleMsOf,
  statusLine,
  timeOf,
  usageDirOf,
} = m;

if (isMain(import.meta.url)) m.main(process.argv.slice(2));
