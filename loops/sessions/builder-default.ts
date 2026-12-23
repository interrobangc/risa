// Whether a topic's start marks its row `builder`: the program round planning's rule (builderDefault
// and markBuilder, RISA-4691). Only this program reads the setting, once a start, so every later
// reader goes by the row's mark and a topic keeps one way from plan to landing.
//
// commands/new.sh asks here as it makes a planner's or a standing topic's worktree, and writes
// the mark.
//
// CLI: node builder-default.ts <plan|prd> <topic> <main checkout> <flags, comma-separated or -> <plan file>
//   prints `mark <why>` or `leave <why>`; a plan file that isn't there is an empty plan; exit 2,
//   one line on stderr, when a config, the plan or the branch can't be read
import { readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { loadConfig } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { holdsCode } from "../landing/landed-slices.ts";
import { builderDefault, markBuilder } from "../planning/door.ts";

/** PATH's text, empty when there is no such file. */
function planText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw e;
  }
}

if (isMain(import.meta.url)) {
  const [kind, topic, main, flagList, planFile] = process.argv.slice(2);
  if ((kind !== "plan" && kind !== "prd") || !topic || !main || !flagList || !planFile) {
    console.error("usage: builder-default.ts <plan|prd> <topic> <main checkout> <flags or -> <plan file>");
    process.exit(2);
  }
  try {
    const setting = builderDefault(loadConfig().config, loadMachineConfig());
    const flags = flagList === "-" ? [] : flagList.split(",");
    const unlanded = kind === "prd" && holdsCode(main, topic);
    const { mark, why } = markBuilder({ kind, flags, plan: planText(planFile), unlanded, on: setting.on });
    console.log(mark ? `mark ${why}, by ${setting.why}` : `leave ${why}`);
  } catch (e) {
    console.error(`builder-default: ${(e instanceof Error ? e.message : String(e)).split("\n")[0]}`);
    process.exit(2);
  }
}
