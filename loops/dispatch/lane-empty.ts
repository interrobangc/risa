// What is in hand in a parked lane's folder (RISA-6336): an empty standing one gives up its claim, so any machine may
// take the topic; the folder, its stack and its database stay. Read by the lane step (step-lanes.ts), which asks it
// only of the topics scheduling's emptyLanes names.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { branchKinds, configPath, loadConfig } from "../config/config.ts";
import { journalOf, unlandedWork } from "../landing/door.ts";
import { copyStatus } from "../planning/door.ts";
import { oursIn } from "../providers/door.ts";
import type { StepFacts } from "./step.ts";
import { runLimit } from "./worktrees.ts";

type Facts = Pick<StepFacts, "p" | "g" | "env">;

/** The unsaved edits of TOPIC's plan copy, or null; throws when they can't be told. FETCH false: against the store as last fetched. */
export function planEdits(topic: string, { p, env }: Pick<Facts, "p" | "env">, fetch = true): string | null {
  const { config } = loadConfig({ path: configPath(env, p.main) });
  const { lines } = copyStatus(config, topic, join(p.loops, topic), { env, fetch });
  return lines[0]?.startsWith("unsaved:") ? lines[0] : null;
}

/**
 * What is in hand in TOPIC's worktree, or null: an edit, a commit not landed, a landing cut off, a plan not
 * saved, a session no record names. Throws for one that can't be read: whoever asks leaves the lane as it is.
 */
export function inHand(
  topic: string,
  { p, g, env }: Facts,
  journal: Pick<ReturnType<typeof journalOf>, "list"> = journalOf({ env, root: p.loops }),
): string | null {
  const dir = join(p.loops, topic);
  const edits = execFileSync(
    "git",
    ["--no-optional-locks", "-C", dir, "status", "--porcelain", "--untracked-files=all"],
    { encoding: "utf8", timeout: runLimit(), killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (edits.trim()) return "uncommitted changes";
  const unlanded = unlandedWork(p.main, topic);
  if (unlanded === null) throw new Error("git can't say whether its commits are landed");
  if (unlanded) return "a commit that isn't landed";
  const branch = branchKinds().branch("prd", topic);
  if (journal.list().some((r) => r.branch === branch)) return "a landing that isn't finished";
  if (planEdits(topic, { p, env }, false)) return "a plan that isn't saved";
  const { live, unread } = oursIn(dir, { table: g.processes(), env });
  if (unread.length) throw new Error(`the folder of pid ${unread.join(", ")} can't be read`);
  return live.length ? `a session in it (pid ${live.join(", ")})` : null;
}
