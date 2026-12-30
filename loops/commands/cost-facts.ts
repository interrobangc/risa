// What the token rows need and no log says (usage's SessionFacts), for the commands that collect them:
// whether a name is a topic here (its prd branch, else the backlog's topics) and the role a first prompt
// opens with.
import { execFileSync } from "node:child_process";
import { readBacklog } from "../../backlog/door.ts";
import { branchKinds, loadConfig } from "../config/config.ts";
import { roleOfPrompt } from "../roles/door.ts";
import type { SessionFacts } from "../usage/door.ts";

/**
 * MAIN's registry topics (the backlog's), else
 * an empty set. Reading it takes about half a second, so a caller asking of many
 * topics reads it once (registryOnce). Never throws: an unreadable registry is empty.
 */
export function registryTopics(main: string): Set<string> {
  try {
    return new Set(
      readBacklog(loadConfig().config, main)
        .topics()
        .map((r) => r.topic),
    );
  } catch {
    // fallback: a backlog that can't be read names no topic
    return new Set();
  }
}

/** MAIN's registryTopics, read on the first call only. */
export const registryOnce = (main: string) => {
  let topics: Set<string> | undefined;
  return () => (topics ??= registryTopics(main));
};

/**
 * Whether NAME is a topic in MAIN: a prd/<name> branch is there, or a registry row
 * (REGISTRY's topics, read only when there's no branch) names it. Never throws: an
 * unreadable registry or repo is no.
 */
export function isTopic(
  main: string,
  name: string,
  kinds = branchKinds(),
  registry = () => registryTopics(main),
) {
  try {
    execFileSync(
      "git",
      ["-C", main, "rev-parse", "--verify", "--quiet", `refs/heads/${kinds.branch("prd", name)}`],
      {
        stdio: "ignore",
      },
    );
    return true;
  } catch {
    // fallback: no such branch: the registry decides, below
  }
  return registry().has(name);
}

/** MAIN's facts, its registry read once and only when a name has no prd branch. */
export function costFacts(main: string): SessionFacts {
  const registry = registryOnce(main);
  return { isTopic: (name) => isTopic(main, name, branchKinds(), registry), roleOf: roleOfPrompt };
}
