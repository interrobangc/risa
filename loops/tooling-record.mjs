// A door (mjs-to-ts): CT's ci/ci-runs.mjs reaches this path through loops/dispatch/job.mjs from
// node_modules, where Node strips no types; it loads Risa's ts hook there, then
// loops/tooling-record.ts. No top-level await: job.mjs loads it with require().
import { createRequire } from "node:module";
import { isMain } from "./shared/is-main.mjs";

const require = createRequire(import.meta.url);
if (import.meta.url.includes("/node_modules/")) require("./commands/ts-hook.mjs");
/** @type {typeof import("./tooling-record.ts")} */
const m = require("./tooling-record.ts");
export const { toolingRunEnd, toolingRunStart, worktreeTree } = m;

if (isMain(import.meta.url)) m.main(process.argv.slice(2));
