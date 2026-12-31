// Whether a topic's start marks its row `builder` (RISA-4691): new topics and fix topics get one
// builder session unless a setting, the row or the topic's own state says otherwise. The setting
// is `builder.default`, in the project's config and the machine's; the project's wins, as
// `codexReview` does, and with neither set it is on. loops/commands/builder-default.ts, which
// commands/new.sh runs, hands in both configs and whether the branch holds unlanded code.
import { sliceSections } from "./slice-fields.ts";
import { slicesLeft } from "./status.ts";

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
  /** Whether it is a fix topic, by its name (isFixTopic): a numbered one's row isn't `standing` (RISA-6282). */
  fixes: boolean;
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
export function markBuilder({ kind, fixes, flags, plan, unlanded, on }: Start): {
  mark: boolean;
  why: string;
} {
  const leave = (why: string) => ({ mark: false, why });
  const own = ["builder", "slices", "lander"].find((f) => flags.includes(f));
  if (own) return leave(`its row has ${own}`);
  if (!on) return leave("builder.default is off");
  const sections = sliceSections(plan);
  const sliced = sections.some((s) => s.kind === "slice");
  const standing = flags.includes("standing");
  if (kind === "plan") {
    if (standing) return leave("a standing topic has no planner");
    return sliced ? leave("its plan is in slices") : { mark: true, why: "a new topic" };
  }
  if (!standing && !fixes) return leave("its planner's start decided");
  if (unlanded) return leave("its branch holds code that hasn't landed");
  // Its planner cut it in parts, which only a builder builds.
  if (!standing && sections.length && !sliced) return { mark: true, why: "a fix topic planned in parts" };
  const left = slicesLeft(plan);
  if (left?.length) return leave(`its plan has work left (${left.join(", ")})`);
  if (!left && sliced) return leave("its plan has slices and no readable Status table");
  return { mark: true, why: "a fix topic's fresh run" };
}
