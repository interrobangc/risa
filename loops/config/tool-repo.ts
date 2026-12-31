// The machine config's repos with their configs, and the one among them that is Risa's own: its config sets
// `tool.self`. Whose backlog a report goes to (`--risa`) and which project's backlog chat is the main one
// (shared-backlog.ts) both ask here.
import { join } from "node:path";
import { CONFIG_NAME, ConfigError, configIn, loadConfig } from "./config.ts";
import { loadMachineConfig } from "./machine.ts";

/** A repo the machine config names, with its loaded config. */
export type ConfiguredRepo = { path: string; config: Record<string, any> };

type Env = Record<string, string | undefined>;

/** The machine config's repos: those whose config loads, and of each other the ConfigError. */
function readRepos(env: Env): { repos: ConfiguredRepo[]; unread: ConfigError[] } {
  const repos: ConfiguredRepo[] = [];
  const unread: ConfigError[] = [];
  for (const { path: repo } of loadMachineConfig({ env })?.repos ?? []) {
    try {
      const path = configIn(repo) ?? join(repo, CONFIG_NAME);
      repos.push({ path: repo, config: loadConfig({ path, env, peer: true }).config });
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      unread.push(e);
    }
  }
  return { repos, unread };
}

/** The machine config's repos with their configs (a repo whose config won't load is left out). */
export const configuredRepos = (env: Env): ConfiguredRepo[] => readRepos(env).repos;

/**
 * configuredRepos for who asks which project's backlog chat is the main one. Throws when none of them is Risa's own
 * and one didn't load: that one may be it, so "there is none" isn't known.
 */
export function reposWithTool(env: Env): ConfiguredRepo[] {
  const { repos, unread } = readRepos(env);
  if (unread[0] && !toolRepo(repos)) throw unread[0];
  return repos;
}

/** Risa's own repo among REPOS, or null: none of them sets `tool.self`. Pure. */
export const toolRepo = (repos: ConfiguredRepo[]): ConfiguredRepo | null =>
  repos.find((r) => r.config?.tool?.self === true) ?? null;
