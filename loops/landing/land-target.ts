// What a landing is of (landing-call-1): a topic's branch or a hotfix's, worked out once, with
// the names its steps know it by. A hotfix is told by its branch, never by a name that starts
// "hotfix-": a topic may have one. `risa check-and-land` (check-and-land.ts) and the skeptic's
// command line (commands/review-facts.ts) read it.
import { branchKinds, type loadConfig } from "../config/config.ts";
import { readRecord, sessionsDirOf, userFacing } from "../sessions/door.ts";

type Config = ReturnType<typeof loadConfig>["config"];

export type LandTarget = {
  branch: string;
  /** its worktree's folder under `.loops`, its session's record and the topic its reviews are recorded under */
  topic: string;
  /** what `risa pr`, `review` and `land` are given */
  name: string;
  hotfix: boolean;
};

/** The hotfix BRANCH is, or null for any other branch. Its topic is the one its code review is recorded under. */
export function hotfixOf(branch: string | null | undefined, config: Config): LandTarget | null {
  const name = branchKinds(config).nameOf(branch, "hotfix");
  if (!branch || !name) return null;
  return { branch, topic: `hotfix-${name.replaceAll("/", "-")}`, name: branch, hotfix: true };
}

/** The target GIVEN names: a hotfix's branch, else a topic. */
export const landTarget = (given: string, config: Config): LandTarget =>
  hotfixOf(given, config) ?? {
    branch: branchKinds(config).branch("prd", given),
    topic: given,
    name: given,
    hotfix: false,
  };

/**
 * What hotfix TOPIC's session record in MAIN says: its backlog `item` ("" with none), who
 * started it (`by`, "" with none), whether that is the user, and the words it was opened with
 * (`opening`, "" with none).
 */
export function hotfixRecord(
  topic: string,
  main: string,
  env: NodeJS.ProcessEnv = process.env,
): { item: string; by: string; users: boolean; opening: string } {
  const record = readRecord(env.RISA_SESSIONS_DIR || sessionsDirOf(main), topic);
  return {
    item: String(record?.item ?? ""),
    by: String(record?.by ?? ""),
    opening: String(record?.opening ?? ""),
    users: userFacing({ name: topic, kind: "hotfix", by: record?.by }),
  };
}
