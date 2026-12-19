// The project config `risa backlog` reads, chosen in the caller's process (the launch, RISA-4555;
// the held PRDs in `status`, RISA-4483) by backlog-config.sh's rule, which the shell callers keep.
// Its own module, so the launch loads nothing of the backlog before the config is chosen.
import { configIn } from "../config/config.ts";
import { loadMachineConfig, mainOf, repoEntry } from "../config/machine.ts";

/**
 * The config `risa backlog` would take from MAIN, as backlog-config.sh chooses it: the main
 * checkout's when the machine config lists it and RISA_CONFIG is unset or only found
 * (RISA_CONFIG_FOUND); null: RISA_CONFIG stays as it is. MAIN undefined: the current
 * folder's, looked up only when the answer needs it. Throws on a machine config that doesn't
 * load and on a listed checkout with no config or both forms.
 */
export function backlogConfig(env: NodeJS.ProcessEnv, main?: string | null): string | null {
  if (env.RISA_CONFIG && env.RISA_CONFIG !== env.RISA_CONFIG_FOUND) return null;
  const machine = loadMachineConfig({ env });
  if (!machine) return null;
  const at = main === undefined ? mainOf(process.cwd()) : main;
  if (!at || !repoEntry(machine, at)) return null;
  const found = configIn(at);
  if (!found) throw new Error(`no project config in ${at}`);
  return found;
}
