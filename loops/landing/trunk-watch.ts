// The trunk, watched while `risa check-and-land`'s checks run side by side (check-side.ts, RISA-5195):
// another topic that lands meanwhile, into a conflict with the branch, makes `land` refuse the tip
// whatever the checks say. The builder is messaged as soon as that is known, not after the round, and resolves it
// in their own worktree while the checks finish: what they find belongs to the next tip too (RISA-5451).
//
// About once a minute (RISA_LAND_TRUNK_POLL_MS) it asks the remote for the trunk's commit
// (`ls-remote`: nothing fetched while it hasn't moved). A commit the tip lacks is fetched with no ref
// written, so no other command's fetch loses a ref's lock to it, and the landing's own trial merge
// (trial-merge.ts) says whether the tip still merges: what a sync settles itself is no conflict.
// A trunk that moved with none changes nothing here: `land` judges that drift. A remote that can't
// be read, or a git that can't say, is no evidence: the checks run on.
import { readFileSync } from "node:fs";
import { machineName } from "../config/machine-name.ts";
import { RISA_SENDER, deliverLocal, sessionMailbox } from "../messaging/door.ts";
import type { Attempt } from "./check-groups.ts";
import { ciListPaths } from "./ci-paths.ts";
import { gitIn } from "./phase-run.ts";
import { liveState, readRecordStrict, sessionsDirFor } from "../sessions/door.ts";
import { conflictedFiles, trialMerge } from "./trial-merge.ts";

/** How often the remote is asked. */
const POLL_MS = 60_000;

/** The trunk's commit the tip no longer merges with, and the files the merge stops on. */
export type Clash = { commit: string; files: string[] };

/**
 * A's worktree's `git ARGS` in one of the attempt's groups, which is in LIVE while it runs: its
 * stdout, or null when it failed.
 */
async function git(a: Attempt, args: string[], live: Set<number>): Promise<string | null> {
  const [out, log] = [a.file("trunk-watch.out"), a.file("trunk-watch.log")];
  let own = 0;
  const onStart = (pid: number) => void live.add((own = pid));
  const code = await a.groups.run("git", args, { cwd: a.dir, env: a.env, log, out, onStart });
  // Its number is another group's to take from here on.
  live.delete(own);
  return code === 0 ? readFileSync(out, "utf8") : null;
}

/**
 * One look: the clash of A's tip with the remote trunk as it is now, or null. JUDGED is the trunk's
 * commit the last look judged, which isn't judged again; NOTE keeps this look's. A moved trunk the
 * tip still merges with is said in a line. LIVE holds the groups of the commands running.
 */
export async function trunkClash(
  a: Attempt,
  judged: string | null,
  note: (commit: string) => void,
  live: Set<number>,
): Promise<Clash | null> {
  const ref = `refs/heads/${a.config.branches.trunk}`;
  const heads = await git(a, ["ls-remote", "--quiet", "origin", ref], live);
  const commit = /^[0-9a-f]{40,}/.exec(heads ?? "")?.[0];
  if (!commit || commit === judged) return null;
  const has = gitIn(a.dir, "ignore");
  if (has("merge-base", "--is-ancestor", commit, a.tip) !== null) {
    note(commit);
    return null;
  }
  // No ref and no FETCH_HEAD written: only the objects come.
  const fetch = ["fetch", "--quiet", "--no-write-fetch-head", "--refmap=", "origin", ref];
  if ((await git(a, fetch, live)) === null) return null;
  if (has("cat-file", "-e", `${commit}^{commit}`) === null) return null;
  note(commit);
  const lists = ciListPaths(a.config, () => {});
  if (!trialMerge(a.dir, commit, a.tip, lists, { settles: true }).conflicts) {
    a.out(
      `check-and-land: ${a.config.branches.trunk} moved to ${commit.slice(0, 9)} while the checks run, and ${a.tip.slice(0, 7)} still merges with it`,
    );
    return null;
  }
  return { commit, files: conflictedFiles(a.dir, commit, a.tip, lists, { settles: true }) };
}

type Noted = Pick<Attempt, "config" | "home" | "tip">;

/** What moved: the trunk's commit, and the files the tip conflicts in. */
const movedLine = (a: Noted, { commit, files }: Clash): string =>
  `${a.config.branches.trunk} moved to ${commit.slice(0, 9)} while the checks ran, and ${a.tip.slice(0, 7)} no longer merges with it: a conflict in ${files.join(", ") || "its files"}.`;

/** What a clash's check says: the commit, the files, and the way on. TOLD: the builder was, and the checks ran on. */
export const clashNote = (a: Noted, clash: Clash, told: boolean): string =>
  [
    movedLine(a, clash),
    told
      ? "The checks ran on: what they found holds for the next tip too, so fix it all in one go."
      : "The checks were ended: `land` would refuse this tip whatever they said.",
    `Run \`risa sync --force\` in ${a.home}, unless you did when it was told, resolve the conflict, commit, then run the same command again.`,
  ].join("\n");

/** Why SESSION isn't known to be live, or null when it is. */
function notLive(a: Attempt, session: string): string | null {
  let cause: string;
  try {
    const live = liveState(readRecordStrict(sessionsDirFor(a.main, a.env), session));
    if (live.state === "live") return null;
    if (live.state === "dead") return "that session is down";
    cause = live.cause;
  } catch (e) {
    cause = `its record can't be read: ${e instanceof Error ? e.message : String(e)}`;
  }
  return `it can't be told whether that session is live (${cause})`;
}

/**
 * Messages the builder's session of CLASH, the checks still running: whether it was told. A session that
 * is down, or not known to be live, may read nothing until another opens, nor does one whose message is queued for a hub that is
 * down: neither is told, though the message waits for them (RISA-5509).
 */
export function tellClash(a: Attempt, clash: Clash): boolean {
  const session = a.env.RISA_SESSION_NAME;
  if (!session) return false;
  const project = a.config.name;
  const text = [
    `The landing of ${a.branch} can't land this tip: ${movedLine(a, clash)}`,
    `Run \`risa sync --force\` in ${a.home} now, resolve the conflict and commit. If the landing's job still runs, its checks go on, and it ends with all they found: fix that too (to start over without waiting for them, end that job with \`risa job stop <id>\`). Then make the same call again.`,
  ].join("\n");
  try {
    const from = { project, machine: machineName(a.env), session: RISA_SENDER };
    const box = sessionMailbox(a.main, session, a.env);
    const sent = deliverLocal(box, { from, to: project, text }, { env: a.env });
    const why = sent?.queued ? "the hub is down" : notLive(a, session);
    if (why) a.out(`check-and-land: ${why}, so the message to ${session} only waits`);
    return !why;
  } catch (e) {
    // fallback: a builder who can't be told hears of it by the call's end, which then comes at once
    a.out(`check-and-land: ${session} couldn't be told: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/**
 * Watches the trunk for attempt A until the returned function is called: FOUND hears of a clash,
 * once, and the watch ends with it. Stopped, it gives the groups of its commands still running, to end.
 */
export function watchTrunk(a: Attempt, found: (c: Clash) => void): () => number[] {
  const every = Number(a.env.RISA_LAND_TRUNK_POLL_MS) || POLL_MS;
  let stopped = false;
  let judged: string | null = null;
  const live = new Set<number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = async (): Promise<void> => {
    let clash: Clash | null = null;
    try {
      clash = await trunkClash(a, judged, (commit) => (judged = commit), live);
    } catch (e) {
      // fallback: a look that can't be made is no evidence, and the next one is made as ever
      a.out(`check-and-land: the trunk couldn't be looked at: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (stopped) return;
    if (clash) return found(clash);
    timer = setTimeout(() => void look(), every);
  };
  timer = setTimeout(() => void look(), every);
  return () => {
    stopped = true;
    clearTimeout(timer);
    return [...live];
  };
}
