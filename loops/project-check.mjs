// A door (mjs-to-ts): tooling-tests, check-tooling and `risa project-check` run this path, in CT
// from node_modules, where Node strips no types; it loads Risa's ts hook there, then
// loops/project-check.ts.
import { isMain } from "./shared/is-main.mjs";

if (import.meta.url.includes("/node_modules/")) await import("./commands/ts-hook.mjs");
const m = await import("./project-check.ts");
export const { projectProblems } = m;

if (isMain(import.meta.url)) m.main(process.argv.slice(2));
