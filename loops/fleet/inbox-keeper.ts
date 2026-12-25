// The inbox keeper: which checkout on this machine keeps the one inbox session, a choice made
// from the machine config alone (moved from home.ts with fleet-reconciler, RISA-1333; which
// machine keeps it is the `inbox` lease's, lead.ts).
//
//   node inbox-keeper.ts inbox-repo   the inbox keeper's main checkout (else the machine
//                                      config's first repo with inbox); exit 1: none
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StoreError } from "../store/private-store-read.ts";
import { storeProjects } from "../store/private-store-write.ts";
import { MachineConfigError, WORK_VAR, loadMachineConfig, workSwitch } from "../config/machine.ts";

type Env = Record<string, string | undefined>;

/**
 * The inbox keeper: the machine config's first repo with `inbox` whose work switch is
 * on (read without RISA_WORK_SELF, so a dispatcher and a shell agree), or null.
 */
export function inboxKeeper({ env = process.env }: { env?: Env } = {}) {
  const machine = loadMachineConfig({ env });
  const { [WORK_VAR]: _self, ...plain } = env;
  return (
    storeProjects({ env }).find(
      (p) => workSwitch({ main: p.main, config: p.config, machine, env: plain }).on,
    ) ?? null
  );
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: a path that can't be resolved isn't this file run as a program
    return false;
  }
};

if (isMain()) {
  try {
    if (process.argv[2] !== "inbox-repo") throw new StoreError("usage: inbox-keeper.ts inbox-repo");
    const p = inboxKeeper() ?? storeProjects()[0] ?? null;
    if (!p) process.exit(1);
    console.log(p.main);
  } catch (e) {
    if (!(e instanceof StoreError || e instanceof MachineConfigError)) throw e;
    console.error(`inbox-keeper: ${e.message.replace(/\n/g, "; ")}`);
    process.exit(1);
  }
}
