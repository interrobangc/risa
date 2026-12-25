// This machine's own as steps of the tick (RISA-5075), whoever leads the project: its move to the newest release,
// and its record, by the inbox keeper's dispatcher alone: fleet's door says when one is due and writes it; here is
// what it is built from.
import { accountsOf, laneCapOf, loadMachineConfig, tagsOf } from "../config/machine.ts";
import { loadConfig } from "../config/config.ts";
import type { Release } from "../landing/door.ts";
import { moveStep } from "../landing/machine-move.ts";
import { accountKey } from "../providers/door.ts";
import { accountNameOf } from "../scheduling/door.ts";
import { runningLanes } from "../sessions/door.ts";
import { readAccounts, staleMsOf, usageFolders } from "../usage/door.ts";
import { accountsNow } from "./drain-reading.ts";
import type { FleetDigest } from "./project-load.ts";
import { updateState } from "./state.ts";
import type { Mode, Step, StepFacts } from "./step.ts";

type Releases = (opts: { env: NodeJS.ProcessEnv }) => Release[];

/**
 * The machine move (self-healing-3): the `risa` link follows the hub's newest release (LIST), whatever the work
 * switch says and whoever leads (the link is the machine's).
 */
export const machineMoveStep: Step<{ list: Releases }, void> = {
  name: "move",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "throws",
  step: ({ p, g, env, handed }, { list }, say) =>
    void moveStep(p, { env, out: say, list, now: g.facts.now, signal: handed.signalReport }),
};

type Facts = Pick<StepFacts, "p" | "g" | "env"> & { mode: Pick<Mode, "dryRun" | "hubDown"> };
type Earlier = { fleet: FleetDigest; machine: string };

/** Each account's merged reading, and its last use, over every configured repo's folder; with none listed, the current one's. */
function accountsRead({ p, g, env }: Facts, m: ReturnType<typeof loadMachineConfig>) {
  const listed = accountsOf(m).map((a) => ({ name: a.name, key: accountKey(a.dir, env) }));
  const own = listed.length ? null : accountsNow(env).account;
  const keys = listed.length ? listed : [{ name: accountNameOf(own, env), key: own }];
  const byAccount = readAccounts({
    folders: usageFolders(p.usage, m?.repos),
    accounts: keys.map((a) => a.key),
    now: g.facts.now,
    staleMs: staleMsOf(env),
  });
  return keys.map(({ name, key }) => {
    const read = byAccount.get(key);
    return { name, usage: read?.usage ?? null, last: read?.last };
  });
}

export const machineRecordStep: Step<Earlier, void, Facts> = {
  name: "fleet",
  runs: ({ hubDown }) => !hubDown,
  fails: "said",
  step(facts, { fleet, machine }, say) {
    const { p, g, env, mode } = facts;
    const now = g.facts.now;
    const { machineStep, machineRecordOf, readyAll } = fleet;
    if (!machineStep || !machineRecordOf || !readyAll) return;
    const target = fleet.targetOf(loadConfig({ env }).config, env);
    if (!target) return;
    /** The load gate, the lanes, the accounts, the tags and each repo's readiness (last fetched copy). */
    const build = () => {
      const m = loadMachineConfig({ env });
      return machineRecordOf({
        machine,
        now,
        load: g.gate,
        lanes: { cap: laneCapOf(m), running: runningLanes(m, { now }) },
        accounts: accountsRead(facts, m),
        tags: tagsOf(m),
        projects: readyAll({ env, fetch: false, machine: m }).map(({ main: _main, ...r }) => r),
      });
    };
    // Before the machines cutover, the row goes on the hub too, for the console (RISA-2933).
    const r = machineStep({
      store: target.store,
      machine,
      state: g.state.machine,
      build,
      now,
      dryRun: mode.dryRun,
      env,
      mirror: true,
    });
    if (!mode.dryRun && r.state !== g.state.machine) updateState(p.state, (s) => void (s.machine = r.state));
    r.lines.forEach(say);
  },
};
