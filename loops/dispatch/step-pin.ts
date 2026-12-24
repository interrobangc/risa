// The pin bump as a step of the tick (RISA-5075, RISA-1608, RISA-3587): a project pinning
// `risaVersion` below the newest safe Risa release on the hub, with no mark holding that version back, opens
// the hotfix `pin-v<x>-<y>-<z>` on the bump's brief, then marks the version on the hub.
import { branchKinds, loadConfig } from "../config/config.ts";
import { noticesAside, pinBumpBrief, pinBumpDue, pinMarkKey, pinName } from "../fleet/door.ts";
import { isSafe } from "../landing/door.ts";
import type { Release } from "../landing/door.ts";
import { listMessages, markDone, ownMailbox } from "../messaging/door.ts";
import { topicOfName } from "../roles/door.ts";
import { newestOf } from "../shared/versions.ts";
import { listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import { machineOf } from "./facts.ts";
import { workOffWhy } from "./keep-alive.ts";
import { run } from "./run.ts";
import { projectName, readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";

/** The marks' hub record kind. */
const PIN_BUMP_KIND = "pin-bump";

/** The hub's `pin-bump` marks, read and written (injected in tests). */
export type PinMarks = {
  list: (opts: { env: NodeJS.ProcessEnv }) => { key: string; record: any }[];
  put: (args: { key: string; record: any; at: string; env: NodeJS.ProcessEnv }) => unknown;
};

/** The hub's `pin-bump` marks, through loops/store/hub-kinds.ts. */
export const hubPinMarks: PinMarks = {
  list: ({ env }) => listHubRecords({ kind: PIN_BUMP_KIND, env }),
  put: ({ key, record, at, env }) => putHubRecord({ kind: PIN_BUMP_KIND, key, record, at, env }),
};

type Earlier = { list: (opts: { env: NodeJS.ProcessEnv }) => Release[]; marks: PinMarks };
type TickFacts = StepFacts["g"]["facts"];
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A pin bump's hotfix session and worktree (`hotfix-pin-v0-2-0`, pinName's form). */
const pinHotfix = (name: string) => /^pin-v\d/.test(topicOfName(name, "hotfix") ?? "");

/** Why the tick's gates hold the pin bump, or null: the urgent hotfix's, less the lane cap. Pure. */
export function pinHeldWhy(facts: Pick<TickFacts, "paused" | "work" | "drain" | "busy">): string | null {
  if (facts.paused) return "the dispatcher is paused";
  const workOff = workOffWhy(facts.work);
  if (workOff) return workOff;
  if (facts.drain && facts.drain.state !== "normal")
    return `usage is ${facts.drain.state}: ${facts.drain.why}`;
  return facts.busy ? "the machine is busy" : null;
}

/**
 * Why another pin bump stops NAME's, or null: a pin hotfix live here (one whose liveness can't be
 * read counts), or another version's worktree with changes or commits not on TRUNK. NAME's own
 * leftover worktree doesn't: its opening reuses it.
 */
function pinRunningWhy(facts: TickFacts, name: string, trunk: string) {
  const live = facts.sessions.find((s) => pinHotfix(s.name) && (s.live || s.unknown));
  if (live) return `${live.name} is live`;
  for (const w of facts.worktrees) {
    if (!pinHotfix(w.name) || w.name === `hotfix-${name}`) continue;
    const changes = run("git", ["-C", w.dir, "status", "--porcelain"]);
    const ahead = run("git", ["-C", w.dir, "rev-list", "--count", `${trunk}..HEAD`]);
    if (!changes.ok || !ahead.ok)
      return `${w.name}'s worktree couldn't be read (${(changes.ok ? ahead : changes).err.split("\n").pop()})`;
    if (changes.out || ahead.out !== "0") return `${w.name}'s worktree holds unlanded work`;
  }
  return null;
}

/**
 * Marks done every Risa release notice in the project's own mailbox (fleet's noticesAside),
 * one line each naming the release that answers it: the pin bump alone acts on releases, so no
 * backlog or coordinator session takes a notice, and after an outage none is acted on one by
 * one (RISA-3910, RISA-3912). An unreadable mailbox is one line; the pin bump goes on.
 */
function setNoticesAside({ p, g, env }: StepFacts, seen: { pin: string; newest: string | null }, say: Say) {
  const { now } = g.facts;
  const dir = ownMailbox(p.main, env);
  let aside;
  try {
    aside = noticesAside({ messages: listMessages(dir, { now }), ...seen });
  } catch (e) {
    return say(`release notices not read: ${messageOf(e)}`);
  }
  for (const n of aside) {
    try {
      markDone(dir, n.id, now);
      say(`release notice ${n.id} (v${n.version}) set aside: ${n.why}`);
    } catch (e) {
      say(`release notice ${n.id} (v${n.version}) not set aside: ${messageOf(e)}`);
    }
  }
}

/** The version whose bump is due, and what it bumps, or null: nothing to do, or a hub that can't be read. */
function readPin(facts: StepFacts, { list, marks }: Earlier, say: Say) {
  const { g, env } = facts;
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch (e) {
    say(`resume: the config failed to load: ${messageOf(e)}`);
    return null;
  }
  const pin = config.risaVersion ? String(config.risaVersion) : null;
  const self = config.tool?.self === true;
  // A project with no pin (or Risa's own) has no pin bump: the hub isn't read for it.
  if (!pin || self) return null;
  const project = projectName(env);
  try {
    const newest = newestOf("risa", list({ env }), isSafe)?.version ?? null;
    setNoticesAside(facts, { pin, newest }, say);
    const held = marks.list({ env }).map((r) => r.record);
    const version = pinBumpDue({ project, pin, newest, marks: held, self, now: g.facts.now });
    return { project, pin, version, trunk: () => branchKinds(config).trunk };
  } catch (e) {
    say(`pin bump skipped: couldn't read the hub (${messageOf(e)})`);
    return null;
  }
}

/** Forgets TOLD's failed openings (tellOnce's `pin:` keys), less KEEP. */
export function forgetPinTells(told: string[], keep: string | null, door: Pick<StepDoor, "update">) {
  const gone = told.filter((k) => k.startsWith("pin:") && k !== keep);
  if (gone.length)
    door.update((s) => {
      for (const k of gone) delete s.coordinatorTold?.[k];
    });
}

/** TOLD: the failed openings the coordinator was told of. */
type Bump = { version: string; pin: string; told: string[]; now: number };

/**
 * Opens the hotfix of B through DOOR, then has MARK hold its version. A failed opening marks nothing (a later
 * tick tries again) and is told to the coordinator once. Returns whether it opened.
 */
export function openPinBump(
  { version, pin, told, now }: Bump,
  door: StepDoor,
  mark: () => void,
  say: Say,
): boolean {
  const name = pinName(version);
  const what = `the pin bump (${pin} to ${version})`;
  const brief = pinBumpBrief(version, pin);
  if (!door.hotfix({ name, by: "coordinator", what, brief, key: `pin:${name}` }, now, say)) return false;
  forgetPinTells(told, null, door);
  try {
    mark();
  } catch (e) {
    say(`pin bump: hotfix-${name} opened, but its mark wasn't written (${messageOf(e)})`);
  }
  return true;
}

/**
 * Run only where the home gate lets work start; held by the pause, the work switch, the usage limit and the
 * load gate (pinHeldWhy), and by another pin bump still running (pinRunningWhy), each one line. Nothing is
 * queued, so what opens is the newest safe release at that moment. A down hub logs one line and skips the
 * step. Each tick first sets the mailbox's Risa release notices aside: this step alone answers them.
 * Returns whether it opened one.
 */
export const pinStep: Step<Earlier> = {
  name: "pin bump",
  runs: (mode) => !mode.dryRun && !mode.homeBlocked && !mode.hubDown,
  fails: "throws",
  step(facts, earlier, say) {
    const { p, g, env } = facts;
    const { now } = g.facts;
    const due = readPin(facts, earlier, say);
    if (!due) return false;
    const { version, project, pin } = due;
    const name = version ? pinName(version) : null;
    const door = stepDoor(facts);
    const told = Object.keys(readState(p.state).coordinatorTold ?? {});
    const key = name && `pin:${name}`;
    forgetPinTells(told, key, door);
    if (!version || !name || !project) return false;
    const why = pinHeldWhy(g.facts) ?? pinRunningWhy(g.facts, name, due.trunk());
    if (why) {
      say(`pin bump to v${version} not opened: ${why}`);
      return false;
    }
    const mark = () => {
      const at = new Date(now).toISOString();
      const record = { project, version, from: pin, machine: machineOf(env), at };
      earlier.marks.put({ key: pinMarkKey(project, version), record, at, env });
    };
    return openPinBump({ version, pin, told: told.filter((k) => k === key), now }, door, mark, say);
  },
};
