// Whether a topic's start marks its row `builder` (RISA-4691): new topics and fix topics get one
// builder session unless a setting, the row or the topic's own state says otherwise. The setting
// is `builder.default`, in the project's config and the machine's; the project's wins, as
// `codexReview` does, and with neither set it is on. Only this module reads it, once a start, so
// every later reader goes by the row's mark and a topic keeps one way from plan to landing.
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
import { holdsCode, slicesLeft } from "../landing/landed.ts";
import { sliceSections } from "../prompts/slice-fields.ts";

type Setting = { builder?: { default?: boolean } } | null | undefined;

/** Whether topics get a builder by default, and what decided it, in words. */
export function builderDefault(config: Setting, machine: Setting): { on: boolean; why: string } {
  const own = config?.builder?.default;
  if (own !== undefined) return { on: own, why: "builder.default in the project's config" };
  const shared = machine?.builder?.default;
  if (shared !== undefined) return { on: shared, why: "builder.default in the machine config" };
  return { on: true, why: "the default" };
}

export type Start = {
  /** The worktree being made: a planner's, or the topic's own. */
  kind: "plan" | "prd";
  /** The row's flags; none for a topic with no row yet. */
  flags: string[];
  /** The topic's plan, empty when it has none. */
  plan: string;
  /** Whether the topic's branch holds code the trunk lacks (a `prd` start's). */
  unlanded: boolean;
  /** The setting (builderDefault). */
  on: boolean;
};

/** Whether this start marks the row `builder`, and why or why not. */
export function markBuilder({ kind, flags, plan, unlanded, on }: Start): { mark: boolean; why: string } {
  const leave = (why: string) => ({ mark: false, why });
  const own = ["builder", "slices", "lander"].find((f) => flags.includes(f));
  if (own) return leave(`its row has ${own}`);
  if (!on) return leave("builder.default is off");
  const sliced = sliceSections(plan).some((s) => s.kind === "slice");
  if (kind === "plan") {
    if (flags.includes("standing")) return leave("a standing topic has no planner");
    return sliced ? leave("its plan is in slices") : { mark: true, why: "a new topic" };
  }
  if (!flags.includes("standing")) return leave("its planner's start decided");
  if (unlanded) return leave("its branch holds code that hasn't landed");
  const left = slicesLeft(plan);
  if (left?.length) return leave(`its plan has work left (${left.join(", ")})`);
  if (!left && sliced) return leave("its plan has slices and no readable Status table");
  return { mark: true, why: "a fix topic's fresh run" };
}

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
