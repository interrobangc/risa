// The unblock pass as a step of the tick (RISA-1268, RISA-5075): `backlog unblock --tell --json` from the main
// checkout, at most once every UNBLOCK_EVERY_MS (`lastUnblock` in the state, stamped on a try, a failed one
// too); a dry run passes `--dry-run` and stamps nothing.
import { join } from "node:path";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { HERE } from "./code-stamp.ts";
import { unblockDue } from "./cadence.ts";
import { run } from "./run.ts";
import { updateState } from "./state.ts";
import type { Mode, Step, StepFacts } from "./step.ts";

type Facts = Pick<StepFacts, "p" | "g" | "env"> & { mode: Pick<Mode, "dryRun" | "hubDown"> };
/** HOME: the project has an inbox store. HOLDS: this machine leads it; null: no lease in use. */
type Earlier = { home: boolean; holds: boolean | null };
type Unblocked = {
  items?: { id: string; flip?: boolean; flipped?: boolean; note?: string | null }[];
  warning?: string | null;
  told?: string | null;
};

/** What the pass did, in lines: each item flipped (or that would be), its warning, its tell. Pure. */
export function unblockWords({ items, warning, told }: Unblocked, dryRun: boolean): string[] {
  const verb = dryRun ? "would unblock" : "unblocked";
  return [
    ...(items ?? [])
      .filter((i) => (dryRun ? i.note : i.flipped))
      .map((i) => `unblock: ${i.id} ${verb}: ${String(i.note ?? "").replace(/^unblocked: /, "")}`),
    ...(warning ? [`unblock: ${warning}`] : []),
    ...(told ? [`unblock: ${told}`] : []),
  ];
}

const lastOf = (t: string) => t.split("\n").filter(Boolean).pop() ?? "";

/** The pass, in lines. */
function pass({ p, env, mode: { dryRun } }: Facts): string[] {
  const words = ["unblock", "--tell", "--json", ...(dryRun ? ["--dry-run"] : [])];
  const front = join(HERE, "commands/backlog-front.ts");
  const r = run("node", [...TS_HOOK_ARGS, front, ...words], { cwd: p.main, env });
  if (!r.ok) return [`unblock: failed (exit ${r.code ?? "timeout"}): ${lastOf(r.err || r.out)}`];
  let did: Unblocked;
  try {
    did = JSON.parse(r.out);
  } catch {
    return [`unblock: failed: its output isn't JSON: ${lastOf(r.out)}`];
  }
  return unblockWords(did, dryRun);
}

/**
 * Only on the project's lead, or anywhere for a project with no lease in use, so one machine a project flips
 * and tells. With the backlog read finding no blocked item it has nothing to flip: no child
 * (RISA-3725).
 */
export const unblockStep: Step<Earlier, void, Facts> = {
  name: "unblock: failed",
  runs: ({ hubDown }) => !hubDown,
  fails: "said",
  step(facts, { holds }, say) {
    const { p, g, mode } = facts;
    const now = g.facts.now;
    if (g.blocked === 0) return;
    if (holds === false) return;
    if (!unblockDue(g.state, now)) return;
    if (!mode.dryRun) updateState(p.state, (s) => void (s.lastUnblock = now));
    pass(facts).forEach(say);
  },
};
