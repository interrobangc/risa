// Telling a project of turns that stay off the hub (messaging's publishTurns, tellStuck): a report to the user.
import { machineName } from "../config/machine-name.ts";
import type { StuckTurns } from "../messaging/door.ts";
import { projectEnv, reportOnce } from "./report-once.ts";

/**
 * Reports WHAT to its project, its checkout by REPOS, at most once a day from this machine however often it is told.
 * Answers whether it is told; one that couldn't be is said on stderr.
 */
export async function tellStuck(
  { project, session, file, why, since }: StuckTurns,
  {
    repos,
    env = process.env,
    now = Date.now(),
  }: { repos: Map<string, string>; env?: NodeJS.ProcessEnv; now?: number },
): Promise<boolean> {
  try {
    const main = repos.get(project);
    if (!main) throw new Error("this machine's config no longer names the project");
    const machine = machineName(env);
    const who = session ? `${project}/${session}` : `Codex sessions of ${project}`;
    const text = `Some of what ${who} on ${machine} said hasn't reached the hub since ${new Date(since).toISOString()}, so Risa Console doesn't show it: ${why}. It is in ${file}, which is tried again every few seconds: leave it there. If the reason is that it can't be read or renamed, give this user access to it. Any other is a fault of Risa's: send it with \`risa report\`.`;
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
