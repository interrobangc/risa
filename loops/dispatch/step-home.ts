// The project's home as a step of the tick (RISA-5075; a project with `inbox` only), and what is done at it before
// the pick: this machine's move to the newest release, the tag proposal, and the answers given on other machines.
import { listAsks } from "../attention/door.ts";
import { signalReport } from "../commands/report-facts.ts";
import { loadConfig } from "../config/config.ts";
import { answerStep, tagHere, tagStep } from "../landing/door.ts";
import type { Release } from "../landing/door.ts";
import { moveStep } from "../landing/machine-move.ts";
import { isLateCard } from "../planning/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { START_GRACE_MS, workOffWhy } from "./keep-alive.ts";
import { HOME_SESSION } from "./names.ts";
import type { FleetDigest, homeModule } from "./project-load.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { Step } from "./step.ts";

/** What the home step read, for the steps after it. */
export type HomeNow = {
  /** Why the project's home isn't this machine, or null. */
  homeBlocked: string | null;
  /** Why the inbox session isn't kept here, or null. */
  homeInbox: string | null;
  /** Whether this machine holds the project's home (null: no home step ran). */
  holds: boolean | null;
  /** This machine's name, as the home step has it. */
  homeMe: string;
  /** Whether this repo is the machine's inbox keeper (the machine record's writer). */
  keepsInbox: boolean;
  /** Whether the homes file, read, names another machine as the project's home (fleet-placement-2). */
  away: boolean;
  /** Whether the home step read the home (away or unknown included): the message watcher may run. */
  homeRead: boolean;
};

/** Another machine's home stops this one: nothing starts, plans, reopens or is kept alive here. */
export const homeGateStep: Step<{ home: typeof homeModule }, HomeNow> = {
  name: "home",
  runs: () => true,
  fails: "throws",
  step(facts, { home }, say) {
    const { p, g, env, mode } = facts;
    const now: HomeNow = {
      homeBlocked: null,
      homeInbox: null,
      holds: null,
      homeMe: "unknown",
      keepsInbox: false,
      away: false,
      homeRead: false,
    };
    if (!home) return now;
    const door = stepDoor(facts);
    const report = (text: string) => {
      const failed = door.report({ topic: "dispatch", text, session: HOME_SESSION });
      if (failed !== null) say(`home: filing the report failed: ${failed}`);
      return failed === null;
    };
    try {
      const about = { state: g.state.home, now: g.facts.now, dryRun: mode.dryRun, env, report };
      const h = home.homeTick({ main: p.main, ...about });
      if (!h) return now;
      h.lines.forEach(say);
      const away = Boolean(h.away?.[h.name]);
      const holds = !away && !(h.unknown ?? []).includes(h.name);
      const keepsInbox = h.keepsInbox === true;
      const homeMe = h.me ?? now.homeMe;
      Object.assign(now, { homeBlocked: h.blocked, homeInbox: h.inboxWhy, holds, homeMe });
      Object.assign(now, { keepsInbox, away, homeRead: true });
      if (!mode.dryRun)
        door.update((s) => {
          s.home = h.state;
          s.homeHeld = holds;
        });
    } catch (e) {
      const why = `the home couldn't be read (${e instanceof Error ? e.message : String(e)})`;
      Object.assign(now, { homeBlocked: why, homeInbox: why, holds: false });
      say(`home: ${why}: nothing starts, plans, reopens or is kept alive here`);
    }
    return now;
  },
};

type Releases = (opts: { env: NodeJS.ProcessEnv }) => Release[];

/**
 * The machine move (self-healing-3): the `risa` link follows the hub's newest release (LIST), whatever the work
 * switch and the home gate say (the link is the machine's).
 */
export const machineMoveStep: Step<{ list: Releases }, void> = {
  name: "move",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "throws",
  step: ({ p, g, env }, { list }, say) =>
    void moveStep(p, { env, out: say, list, now: g.facts.now, signal: signalReport }),
};

/**
 * The tag proposal (self-healing-3): Risa's own repo, at its home, with the work switch on; its answer first (a
 * yes goes to the live coordinator, else a ship task request), then a new proposal.
 */
export const tagProposalStep: Step<object, void> = {
  name: "tag proposal",
  runs: ({ dryRun, homeBlocked, hubDown }) => !dryRun && !homeBlocked && !hubDown,
  fails: "throws",
  step(facts, _earlier, say) {
    const { p, g, env } = facts;
    if (workOffWhy(g.facts.work) || !tagHere(env)) return;
    const { update } = stepDoor(facts);
    const handed = { env, out: say, asker: DISPATCH_SESSION, update };
    answerStep(p, g, { ...handed, startGraceMs: START_GRACE_MS, signal: signalReport });
    tagStep(p, { ...g, state: readState(p.state) }, handed);
  },
};

/** The answers given on other machines (attention's answersStep), applied before the pick, so this tick's sees them. */
export const otherAnswersStep: Step<{ fleet: FleetDigest }, void> = {
  name: "fleet",
  runs: ({ hubDown }) => !hubDown,
  fails: "said",
  step({ p, g, env, mode }, { fleet }, say) {
    const target = fleet.targetOf(loadConfig({ env }).config, env);
    if (!target) return;
    const { store, project } = target;
    const r = fleet.answersStep({ store, project, asksDir: p.asks, now: g.facts.now, dryRun: mode.dryRun });
    r.lines.forEach(say);
    if (r.applied) g.facts.asks = listAsks(p.asks, { owed: isLateCard });
  },
};
