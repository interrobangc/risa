// A door (mjs-to-ts): CT runs or imports this path from node_modules, where Node strips no
// types; it loads Risa's ts hook there, then loops/docs-budget.ts.
import { isMain } from "./shared/is-main.mjs";

if (import.meta.url.includes("/node_modules/")) await import("./commands/ts-hook.mjs");
const m = await import("./docs-budget.ts");
export const { BUDGETS, ENFORCED, overBudget } = m;

if (isMain(import.meta.url)) await m.main(process.argv.slice(2));
