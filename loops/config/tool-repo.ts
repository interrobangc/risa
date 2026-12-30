// The machine config's repos with their configs, and the one among them that is Risa's own: its config sets
// `tool.self`. Whose backlog a report goes to (`--risa`) and which project's backlog chat is the main one
// (fleet's shared-backlog.ts) both ask here.
import { join } from "node:path";
import { CONFIG_NAME, ConfigError, configIn, loadConfig } from "./config.ts";
import { loadMachineConfig } from "./machine.ts";

/** A repo the machine config names, with its loaded config. */
export type ConfiguredRepo = { path: string; config: Record<string, any> };

/** The machine config's repos with their configs (a repo whose config won't load is left out). */
export function configuredRepos(env: Record<string, string | undefined>): ConfiguredRepo[] {
  const machine = loadMachineConfig({ env });
  if (!machine) return [];
  return machine.repos.flatMap((r: { path: string }) => {
    try {
      const path = configIn(r.path) ?? join(r.path, CONFIG_NAME);
      return [{ path: r.path, config: loadConfig({ path, env }).config }];
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      return [];
    }
  });
}

/** Risa's own repo among REPOS, or null: none of them sets `tool.self`. Pure. */
export const toolRepo = (repos: ConfiguredRepo[]): ConfiguredRepo | null =>
  repos.find((r) => r.config?.tool?.self === true) ?? null;
