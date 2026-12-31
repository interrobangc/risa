// What a landing makes of the CI gate on its tip, and of the unsynced landing after it: the merged
// result's typecheck, the trunk and its brake read again, and the report's words. The gate, its watcher
// and the children are tip-acts.ts's.
import type { Brake } from "./dev-brake.ts";
import type { PhaseResult } from "./phase-result.ts";
import { type Brought, type DriftFacts, type Tip, driftRefusal } from "./tip-judge.ts";

/** What `ci.mjs gate --out` wrote, with its exit. */
export type GateRead = {
  code: number;
  land: boolean;
  kind: string;
  ranTier: string;
  commit: string;
  run: string;
  flakes: string;
  /** the trunk's run on which the tests that failed here pass; "" with none */
  trunkPassed: string;
  /** the run GitHub started no job of, for billing; "" with none */
  refused: string;
};
export function gateRead(code: number, text: string): GateRead {
  const said = new Map<string, string>(
    text.split("\n").flatMap((line): [string, string][] => {
      const at = line.indexOf("=");
      return at < 0 ? [] : [[line.slice(0, at), line.slice(at + 1)]];
    }),
  );
  const of = (key: string) => said.get(key) ?? "";
  return {
    ...{ code, land: of("land") === "1", kind: of("kind"), ranTier: of("ranTier"), commit: of("commit") },
    ...{ run: of("run"), flakes: of("flakes"), trunkPassed: of("trunkPassed") },
    refused: of("refused"),
  };
}

export type GateAsk = {
  tier: string;
  /** the fresh runs asked for a flake so far */
  reruns: number;
  syncs: number;
  /** the trunk has changes the tip lacks */
  drifted(): boolean;
  /** what a landing whose run GitHub refused lands on, or why it doesn't (local-check.ts) */
  standIn(run: string): { word: string } | { no: string };
  say(line: string): void;
  warn(line: string): void;
};

/**
 * The gate's answer on the tip: go, or what a run GitHub refused leaves it to; `rerun`, once, for a flake in the branch's own files; `sync`, once,
 * for a red on a tip that lacks the trunk's changes, which may have fixed what failed (RISA-1691), but
 * not where the trunk's own run passed it (RISA-3845); else a refusal with the verdict's exit.
 */
export function gateSays(l: Tip, g: GateRead, a: GateAsk): PhaseResult | { rerun: string } {
  if (g.code === 0 && g.land) {
    return {
      outcome: "go",
      values: { checkline: `CI ${g.kind} at ${g.ranTier} on ${g.commit.slice(0, 7)} (run ${g.run})` },
    };
  }
  if (g.refused) {
    const said = a.standIn(g.refused);
    if ("word" in said) return { outcome: "go", values: { checkline: said.word } };
    return { outcome: "refuse", cause: "ci", why: `${said.no}: nothing landed`, exit: g.code || 5 };
  }
  if (g.kind === "flake" && a.reruns < 1) return { rerun: g.run };
  if (g.kind === "file" && !g.trunkPassed && a.syncs === 0 && !l.fixes && !l.onlySynced && a.drifted()) {
    a.say(
      `the ${a.tier} gate refused ${l.branch} on a tip that lacks ${l.base}'s changes (run ${g.run}): syncing once, then the gate on the synced tip`,
    );
    return { outcome: "sync", reason: `the ${a.tier} gate failed on a tip that lacks ${l.base}'s changes` };
  }
  const unfixed = g.trunkPassed
    ? `; its failing tests pass on ${l.base}'s tip (run ${g.trunkPassed}), so a sync can't fix them`
    : "";
  a.warn(`the ${a.tier} gate refused ${l.branch}${unfixed}: nothing landed`);
  const refused = {
    outcome: "refuse" as const,
    why: `the ${a.tier} gate refused ${l.branch} (${g.kind || "no verdict"})${unfixed}: nothing landed`,
    exit: g.code || 5,
    values: { said: "1" },
  };
  if (g.kind === "time" || g.code === 6) return { ...refused, cause: "time-gate" };
  return g.code === 1 ? { ...refused, cause: "brake" } : { ...refused, cause: "ci" };
}

export type CheckFacts = DriftFacts & {
  brought(): Brought;
  brake(sha: string): Brake;
  /** the merge of the trunk's SHA typechecked in the worktree under a check lease, linted too with LINT: unsynced.sh's exit */
  typecheck(sha: string, lint: boolean): Promise<number>;
  /** the trunk's tip now, after a fetch where it is origin's; null when it couldn't be fetched */
  trunkAgain(): string | null;
  tip(): string;
  commits(base: string, dev: string): number;
  say(line: string): void;
  warn(line: string): void;
};

/** The merged result's typecheck, by its exit: passed (null), a refusal, or `sync` where one fixes it. */
export async function typecheckMerge(
  l: Tip,
  f: Pick<CheckFacts, "typecheck" | "keepPlace" | "hasWorktree" | "noneOwed" | "tail">,
  sha: string,
  lint: boolean,
): Promise<PhaseResult | null> {
  const code = await f.typecheck(sha, lint);
  const refuse = (why: string, kept = "") => driftRefusal(l, f, why, { kept });
  if (code === 0) return null;
  if (code === 3) return refuse(`the merge with ${l.base} conflicts`, f.keepPlace());
  if (code === 4)
    return {
      outcome: "sync",
      reason: lint
        ? "the merged result doesn't pass its typecheck and lint"
        : "the merged result doesn't typecheck",
    };
  if (code === 5) return refuse("its worktree holds a check or browser lease");
  if (code === 6) return refuse(`${l.worktree} isn't clean at ${l.branch}'s tip`);
  if (code === 75) return { outcome: "sync", reason: "no check lease came free for the typecheck" };
  return refuse(`the typecheck stopped (exit ${code})`);
}

/** The trunk's brake just before an unsynced merge: a refusal, `sync` for a fixed one, or null; an unread state warns, once. */
function brakeNow(l: Tip, f: CheckFacts, sha: string): PhaseResult | null {
  if (l.force) return null;
  const brake = f.brake(sha);
  f.state.brake = brake;
  if (brake.why && brake.fixed)
    return { outcome: "sync", reason: `${brake.why}, and its fix is on ${l.trunk}` };
  if (brake.why) return driftRefusal(l, f, brake.why, { cause: "brake" });
  if (brake.unread && !f.state.brakeSaid) {
    f.warn(
      `warning: dev's brake state couldn't all be read (${brake.unread}): going on as if there's no brake`,
    );
    f.state.brakeSaid = true;
  }
  return null;
}

/**
 * After the gate, for a tip that lands unsynced: the trunk and its brake judged, the merge typechecked,
 * and both read again; a trunk that moved meanwhile is judged once more. A go names the merge body's
 * line and the report's.
 */
export async function landUnsynced(l: Tip, f: CheckFacts): Promise<PhaseResult> {
  if (f.state.gate === "brake")
    return driftRefusal(l, f, "CI reads a brake, so it lands only synced", { cause: "brake" });
  const tip = f.tip();
  for (let again = false; ; again = true) {
    const brought = f.brought();
    if (brought.goes === false) return { outcome: "sync", reason: brought.why };
    const { dev, lint } = brought;
    const typechecks = f.state.unsynced === "typecheck" || Boolean(brought.over);
    const stopped = brakeNow(l, f, dev) ?? (typechecks ? await typecheckMerge(l, f, dev, lint) : null);
    if (stopped) return stopped;
    const now = f.trunkAgain();
    if (now === null) return driftRefusal(l, f, `couldn't read origin/${l.trunk} again`);
    if (now !== dev) {
      if (again) return { outcome: "sync", reason: "it moved again during the typecheck" };
      f.say(`${l.base} moved during the typecheck: judging it once more`);
      continue;
    }
    const braked = typechecks ? brakeNow(l, f, dev) : null;
    if (braked) return braked;
    if (f.tip() !== tip)
      return {
        outcome: "refuse",
        cause: "tip-moved",
        why: `${l.branch}'s tip moved during the typecheck: nothing landed`,
        exit: 1,
      };
    return { outcome: "go", values: unsyncedLines(l, brought, typechecks, f.commits(brought.base, dev)) };
  }
}

function unsyncedLines(
  l: Tip,
  { lint, markdown, over }: Extract<Brought, { goes: true }>,
  typechecked: boolean,
  n: number,
) {
  const commits = `${n} commit${n === 1 ? "" : "s"}`;
  // Markdown both sides changed isn't shared, but the merge took it (RISA-1482).
  // `no second test run` is what a count of such landings looks for in the trunk's log (RISA-5785).
  const shared = over
    ? `with no second test run though ${over}`
    : markdown.length
      ? `sharing no code file with it (the merge also took ${markdown.length} Markdown file${markdown.length === 1 ? "" : "s"} both changed: ${markdown[0]})`
      : "sharing no file with it";
  const ran = !typechecked
    ? "Markdown only, so no typecheck ran"
    : lint
      ? "only the merged result's typecheck and lint ran"
      : "only the merged result's typecheck ran";
  return {
    unsynced_line: `Landed on an unsynced tip: ${l.trunk} had ${commits} since the last sync, ${shared}${lint && typechecked ? "; only the merged result's typecheck and lint ran" : ""}`,
    unsynced_report: `landed on an unsynced tip: \`${l.trunk}\` had ${commits} since the last sync, ${shared}; ${ran}`,
  };
}
