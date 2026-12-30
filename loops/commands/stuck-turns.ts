// Telling a project of turns that stay off the hub (messaging's publishTurns, tellStuck): a report to the user.
import { machineName } from "../config/machine-name.ts";
import type { StuckTurns } from "../messaging/door.ts";
import { projectEnv, reportOnce } from "./report-once.ts";

/** What to do about each kind of file in the way. A live one isn't moved: the place read to in it would be taken for one in the next. */
const WAYS: Record<StuckTurns["kind"], string> = {
  live: "Leave the file where it is while the session runs. Once it has ended or started again the file is set aside, and if it still fails then, a second report says how to go on without it.",
  ended:
    "The session that wrote the file has ended, and the file can't be renamed: give this user write access to its folder.",
  aside:
    "The session that wrote the file has ended. Moving it out of its folder lets the later turns through; those in it then stay out of Risa Console.",
  log: "The file is the program's own: leave it where it is. If the reason is that it can't be read, give this user access to it again. If the hub refuses a turn in it, that is a fault of Risa's: send it with `risa report`; the file keeps what was said.",
  folder:
    "If the reason is that the folder can't be read, give this user access to it again. Every Codex session of the project waits for it.",
};

/**
 * Reports WHAT to its project, its checkout by REPOS, at most once a day from this machine however often it is told.
 * Answers whether it is told; one that couldn't be is said on stderr.
 */
export async function tellStuck(
  what: StuckTurns,
  {
    repos,
    env = process.env,
    now = Date.now(),
  }: { repos: Map<string, string>; env?: NodeJS.ProcessEnv; now?: number },
): Promise<boolean> {
  const { project, session, file, kind, why, since } = what;
  try {
    const main = repos.get(project);
    if (!main) throw new Error("this machine's config no longer names the project");
    const machine = machineName(env);
    const who = session ? `${project}/${session}` : `the Codex sessions of ${project}`;
    const text = `What is said by ${who} on ${machine} hasn't reached the hub since ${new Date(since).toISOString()}: ${why}. Risa Console doesn't show it. It is tried again every few seconds, from ${file}. ${WAYS[kind]}`;
    const key = `turns ${machine} ${file} ${new Date(now).toISOString().slice(0, 10)}`;
    await reportOnce({ main, env: projectEnv(main, env) }, { topic: "state-tender", text, key });
    return true;
  } catch (e) {
    console.error(
      `state-tender: the stuck turns of ${file} couldn't be told: ${e instanceof Error ? e.message : e}`,
    );
    return false;
  }
}
