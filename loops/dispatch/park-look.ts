// The last look before an idle lane's worktree goes (RISA-5240, RISA-5242): sessions/rotate.sh --park runs it
// first of all, and commands/rm.sh --park again right before the removal, which is never forced. Any doubt
// is a refusal: nothing it can't read counts as clean, pushed or idle.
//
//   node park-look.ts --dir <worktree> --branch <prd/topic> --trunk <trunk> --session <name> --sessions <dir>
//     [--since <epoch ms>] [--pushed 1]
//
// --since: the session's last event as the dispatcher read it; a later one is work resumed. --pushed: every
// commit past the trunk must be on origin (asked once the push is done). Silent and 0 when the worktree may
// go; else the reason on stdout, and 1.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { heartbeatDirOf } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { idleOf } from "./finish.ts";
import { onlyWaits } from "./live-work.ts";

type Beat = { pid?: number; running?: Record<string, { command?: string }> };

/** SESSION's heartbeats under FOLDER, or null when one is there that can't be read. */
function beatsOf(folder: string, session: string): Beat[] | null {
  const dir = join(folder, session);
  try {
    return readdirSync(dir)
      .filter((f: string) => f.endsWith(".json"))
      .map((f: string) => {
        const beat = JSON.parse(readFileSync(join(dir, f), "utf8"));
        if (!beat || typeof beat !== "object") throw new Error(`${f} is no heartbeat`);
        return beat;
      });
  } catch {
    // fallback: said by the caller, which acts on no session it can't read
    return null;
  }
}

/** Whether every heartbeat of SESSION under FOLDER can be read. */
export const beatsReadable = (folder: string, session: string): boolean => beatsOf(folder, session) !== null;

export type Look = {
  dir: string;
  branch: string;
  trunk: string;
  session: string;
  sessions: string;
  since?: number;
  pushed?: boolean;
};

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** Why the files or commits of LOOK's worktree stop its removal, or "". */
function workLeft({ dir, branch, trunk, pushed }: Look): string {
  try {
    const on = git(dir, "branch", "--show-current");
    if (on !== branch) return `its worktree is on ${on || "no branch"}, not ${branch}`;
    const left = git(dir, "status", "--porcelain", "--untracked-files=normal");
    if (left) return `${left.split("\n").length} uncommitted or untracked file(s): commit them first`;
    if (!pushed || !git(dir, "remote").split("\n").includes("origin")) return "";
    const there = git(dir, "for-each-ref", "--format=%(refname)", `refs/remotes/origin/${branch}`);
    const ahead = git(dir, "rev-list", "--count", "HEAD", `^${trunk}`, ...(there ? [`^${there}`] : []));
    return ahead === "0" ? "" : `${ahead} commit(s) of ${branch} aren't on origin`;
  } catch {
    // fallback: a worktree git can't answer for is refused
    return "its worktree can't be read";
  }
}

/** Why LOOK's session stops the removal (it is at work, or can't be read), or "". */
function atWork({ session, sessions, since }: Look, now: number): string {
  const beats = beatsOf(heartbeatDirOf(sessions), session);
  // By hand (no --since), a session with no heartbeat is the caller's to judge.
  if (!beats) return since === undefined ? "" : `${session}'s heartbeat can't be read`;
  const calls = beats.flatMap((b) => Object.values(b.running ?? {})).filter((c) => !onlyWaits(c?.command));
  if (calls.length) return `${session} is at work again`;
  if (since === undefined) return "";
  return now - idleOf(beats as Parameters<typeof idleOf>[0], now, 0).ago > since
    ? `${session} is at work again`
    : "";
}

/** Why the worktree may not go, or "". */
export const parkLook = (look: Look, now = Date.now()): string => workLeft(look) || atWork(look, now);

if (isMain(import.meta.url)) {
  const given: Record<string, string> = {};
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 2) given[(args[i] ?? "").slice(2)] = args[i + 1] ?? "";
  const { dir = "", branch = "", trunk = "", session = "", sessions = "", since = "", pushed } = given;
  const why = parkLook({
    ...{ dir, branch, trunk, session, sessions, pushed: pushed === "1" },
    since: since === "" ? undefined : Number(since),
  });
  if (why) {
    console.log(why);
    process.exitCode = 1;
  }
}
