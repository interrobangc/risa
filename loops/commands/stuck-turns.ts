// Telling a project of turns that stay off the hub (messaging's publishTurns, tellStuck): a report to the user.
import { machineName } from "../config/machine-name.ts";
import type { StuckTurns } from "../messaging/door.ts";
import { projectEnv, reportOnce } from "./report-once.ts";

/** What is said of WHAT, on MACHINE. */
function wordsOf({ project, session, file, own, why, since }: StuckTurns, machine: string): string {
  const from = `since ${new Date(since).toISOString()}: ${why}`;
  if (!session)
    return `Codex sessions' new turns in ${project} on ${machine} don't reach the hub, as their folder can't be read ${from}. Risa Console doesn't show them until it can: ${file}.`;
  const way = own
    ? " Moving that file out of its folder lets the later ones through; those in it then stay out of Risa Console."
    : "";
  return `What ${project}/${session} says on ${machine} doesn't reach the hub, ${from}. Risa Console doesn't show it, nor what comes after it in that conversation; other sessions go on. It is tried again every few seconds, from ${file}.${way}`;
}

/**
 * Reports WHAT to its project, its checkout by REPOS, once a day however often it is told. Answers whether it is told;
 * one that couldn't be is said on stderr.
 */
export async function tellStuck(
  what: StuckTurns,
  { repos, env = process.env }: { repos: Map<string, string>; env?: NodeJS.ProcessEnv },
): Promise<boolean> {
  const { project, file, since } = what;
  try {
    const main = repos.get(project);
    if (!main) throw new Error("this machine's config no longer names the project");
    const key = `turns ${file} ${new Date(since).toISOString().slice(0, 10)}`;
    const text = wordsOf(what, machineName(env));
    await reportOnce({ main, env: projectEnv(main, env) }, { topic: "state-tender", text, key });
    return true;
  } catch (e) {
    console.error(
      `state-tender: the stuck turns of ${file} couldn't be told: ${e instanceof Error ? e.message : e}`,
    );
    return false;
  }
}
