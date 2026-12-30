// Where this machine's leases are (RISA-5771): one folder for every project on it, so that a check in
// one waits for the others' too. Beside the machine config, `~/.risa/leases`.
import { dirname, join } from "node:path";
import { machineConfigPath } from "./machine-path.ts";

type Env = Record<string, string | undefined>;

/** The folder of the machine's leases; null when RISA_MACHINE_CONFIG is empty: no machine of Risa's, as in tests. */
export function machineLeases(env: Env = process.env): string | null {
  const config = machineConfigPath(env);
  return config && join(dirname(config), "leases");
}

/** The leases a command in the main checkout MAIN takes: RISA_LEASE_ROOT's, else the machine's, else the checkout's own. */
export const leaseRoot = (main: string, env: Env = process.env): string =>
  env.RISA_LEASE_ROOT || machineLeases(env) || join(main, ".loops", ".lease");
