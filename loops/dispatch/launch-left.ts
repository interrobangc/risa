// What a start cut off at its time limit leaves behind (RISA-4610): a session that came up with no
// record naming it, or a worktree whose removal was itself cut off. Both are records the dispatcher
// wrote that name no pid. Each tick settles them before the pick's facts are read: a live session
// is adopted, and a cut-off removal is finished, so neither is planned over nor counted as a planner.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { releaseCommand } from "../sessions/release-script.ts";
import { findLaunched } from "../sessions/launch-find.ts";
import type { LaunchFound } from "../sessions/launch-find.ts";
import { pendingPid, readRecords, writeRecord } from "../sessions/sessions.ts";
import { launchBin } from "./base.ts";
import { resultOf } from "./steps.ts";
import { nowOf, run, runLimit } from "./run.ts";
import { updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";

/** How long after a removal began a cut-off one is tried again: past any try still running. */
export const REMOVAL_RETRY_MS = 5 * 60_000;
/** A removal's own limit: one killed part way leaves a half-deleted worktree, so it gets longer than a tick's other commands. */
export const REMOVAL_TIMEOUT_MS = 10 * 60_000;

type Paths = ReturnType<typeof pathsOf>;
type Find = typeof findLaunched;

/**
 * Puts the live session a failed launch of SESSION in worktree NAME left running into its record,
 * saying so. What was found: on `none` alone may the worktree go.
 */
export function adoptLaunched(
  p: Paths,
  session: string,
  name: string,
  out: (l: string) => void,
  find: Find = findLaunched,
): LaunchFound["state"] {
  const found = find(p.sessions, session, join(p.loops, name));
  if (found.state === "live") {
    writeRecord(p.sessions, session, found.fields);
    out(`  ${session}: its launch failed, but its session is live (pid ${found.pid}): adopted`);
  } else if (found.state === "unknown")
    out(`  ${session}: can't tell whether its session came up (${found.cause}); its worktree stays`);
  return found.state;
}

const runRm = (p: Paths, bin: string, name: string, force = false) =>
  run("bash", [releaseCommand(bin, "rm.sh"), name, "--no-registry", ...(force ? ["--force"] : [])], {
    cwd: p.main,
    timeout: Math.max(REMOVAL_TIMEOUT_MS, runLimit()),
  });

/**
 * Removes worktree NAME of a start that came to nothing (commands/rm.sh, the registry row left
 * alone), its record naming no pid. rm marks it `removing` once past its refusals: cut off part way,
 * that is what a later tick finishes it by. Only a forced removal (which may have no record yet) and
 * a RESUMED one are marked here: an unforced first try's refusals must not read as rm's own deletions.
 */
export function removeStart(
  p: Paths,
  {
    kind,
    topic,
    name,
    force = false,
    resumed = false,
  }: { kind: "prd" | "plan"; topic: string; name: string; force?: boolean; resumed?: boolean },
  { bin, now }: { bin: string; now: number },
): string {
  writeRecord(p.sessions, `${kind}-${topic}`, {
    kind,
    topic,
    managed: true,
    auto: true,
    pid: undefined,
    started: undefined,
    ended: undefined,
    exit: undefined,
    removing: force || resumed ? new Date(now).toISOString() : undefined,
  });
  const gone = runRm(p, bin, name, force);
  return gone.ok ? `${name} removed` : `removing ${name} ${resultOf(gone)}`;
}

/**
 * Settles every start left with a record that names no pid. Returns the sessions that may be live
 * unrecorded: none of them is reopened this tick. A removal is never forced here: files that are
 * not its own deletions are somebody's, and rm refuses them.
 */
export function settleLeft(
  p: Paths,
  { env, out, find = findLaunched }: { env: NodeJS.ProcessEnv; out: (l: string) => void; find?: Find },
): Set<string> {
  const unsettled = new Set<string>();
  const now = nowOf(env);
  for (const { name: session, record } of readRecords(p.sessions)) {
    const { kind, topic, removing } = record;
    if ((kind !== "prd" && kind !== "plan") || !topic || !record.managed || record.pid || record.ended)
      continue;
    if (pendingPid(p.sessions, session) !== null) continue;
    const name = kind === "plan" ? session : topic;
    const dir = join(p.loops, name);
    try {
      if (existsSync(dir)) {
        const state = adoptLaunched(p, session, name, out, find);
        // It came up after all: its failed launch no longer counts toward the ask.
        if (state === "live")
          updateState(p.state, (st) => {
            if (st.codexFailed?.[session] === undefined) return;
            delete st.codexFailed[session];
            if (kind === "plan") delete st.planRestarts?.[topic];
            else delete st.reopens?.[session];
          });
        if (state === "unknown") unsettled.add(session);
        if (state !== "none" || !removing) continue;
        // A mark that doesn't parse is old.
        if (now - Date.parse(removing) < REMOVAL_RETRY_MS) continue;
        const bin = launchBin({ main: p.main, env });
        out(
          `  ${session}: its removal was cut off: ${removeStart(p, { kind, topic, name, resumed: true }, { bin, now })}`,
        );
      } else if (removing) {
        // Cut off past the folder: rm releases what is left of it (services, slot, dev server), then
        // says there is no worktree. Cut off again, the record stays for the next try.
        const r = runRm(p, launchBin({ main: p.main, env }), name);
        if (r.code === null) {
          out(`  ${session}: its removal was cut off past the worktree: ${resultOf(r)}`);
          continue;
        }
        // Git's entry for it, if left, reads as a worktree still.
        const listed = execFileSync("git", ["-C", p.main, "worktree", "list", "--porcelain"], {
          encoding: "utf8",
          timeout: runLimit(),
        });
        if (listed.split("\n").includes(`worktree ${dir}`))
          execFileSync("git", ["-C", p.main, "worktree", "remove", "--force", dir], {
            timeout: runLimit(),
            stdio: "pipe",
          });
        rmSync(join(p.sessions, `${session}.json`), { force: true });
        out(`  ${session}: its removal was cut off past the worktree: its record cleared`);
      }
    } catch (e) {
      out(`  ${session}: settling its cut-off start failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return unsettled;
}
