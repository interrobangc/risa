// Where this machine's own files of Risa's are: its folder, `~/.risa`, and the machine config, that
// folder's `machine.json` or the file RISA_MACHINE_CONFIG names. The one rule for it (RISA-5808): the
// config's loader (config/machine.ts) and the leases' folder (lease-root.ts) both read it here.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

type Env = Record<string, string | undefined>;

export const MACHINE_NAME = "machine.json";
export const MACHINE_DIR = ".risa";

/** ENV's folder of the machine's own files, `~/.risa`. */
export const machineHome = (env: Env = process.env): string => join(env.HOME || homedir(), MACHINE_DIR);

/** Where the machine config is, or null when RISA_MACHINE_CONFIG is set empty (none). */
export function machineConfigPath(env: Env = process.env): string | null {
  if (env.RISA_MACHINE_CONFIG !== undefined)
    return env.RISA_MACHINE_CONFIG ? resolve(env.RISA_MACHINE_CONFIG) : null;
  return join(machineHome(env), MACHINE_NAME);
}
