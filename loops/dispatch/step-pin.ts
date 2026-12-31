// The word of a new Risa release as a step of the tick (RISA-5650): a project pinning `risaVersion` below the
// newest Risa release on the hub has it told to its coordinator, once a release, which upgrades when it
// thinks it safe. The step opens nothing.
import { loadConfig } from "../config/config.ts";
import { pinMarkKey, releaseDue, releaseWord, sortNotices } from "../fleet/door.ts";
import type { Release } from "../landing/door.ts";
import { listMessages, markDone, ownMailbox } from "../messaging/door.ts";
import { newestOf } from "../shared/versions.ts";
import { listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import { machineOf } from "./facts.ts";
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
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The project's pin, the newest release and the one due a word, or null: no pin, or a hub that can't be read. */
function readPin({ env }: StepFacts, { list, marks }: Earlier, say: Say) {
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch (e) {
    say(`new release: the config failed to load: ${messageOf(e)}`);
    return null;
  }
  const pin = config.risaVersion ? String(config.risaVersion) : null;
  // A project with no pin, or Risa's own, is told of none: the hub isn't read for it.
  if (!pin || config.tool?.self === true) return null;
  const project = projectName(env);
  try {
    const newest = newestOf("risa", list({ env }))?.version ?? null;
    const due = releaseDue({ project, pin, newest, marks: marks.list({ env }).map((r) => r.record) });
    return { project, pin, newest, due };
  } catch (e) {
    say(`new release: couldn't read the hub (${messageOf(e)})`);
    return null;
  }
}

/** The release messages waiting in the project's own mailbox DIR, sorted; none, with a line, where it can't be read. */
function readNotices(dir: string, seen: { pin: string; newest: string | null; now: number }, say: Say) {
  try {
    return sortNotices({ messages: listMessages(dir, { now: seen.now }), ...seen });
  } catch (e) {
    say(`release notices not read: ${messageOf(e)}`);
    return { past: [], carried: [] };
  }
}

/** Forgets the releases told of (tellOnce's `pin:` keys), less KEEP. */
function forgetPinTells(told: string[], keep: string | null, door: Pick<StepDoor, "update">) {
  const gone = told.filter((k) => k.startsWith("pin:") && k !== keep);
  if (gone.length)
    door.update((s) => {
      for (const k of gone) delete s.coordinatorTold?.[k];
    });
}

/**
 * Tells the coordinator TEXT of VERSION through DOOR, once by TOLD (this machine's own note of it), then has MARK
 * say so on the hub, for the next lead. A message that didn't go is tried again by a later tick; a mark that
 * wasn't written too, with no second message. Returns whether it told it now.
 */
export function tellRelease(
  { version, text, told, now }: { version: string; text: string; told: string[]; now: number },
  door: Pick<StepDoor, "tellOnce" | "update">,
  mark: () => void,
  say: Say,
): boolean {
  const key = `pin:${version}`;
  forgetPinTells(told, key, door);
  const before = told.includes(key);
  const sent = !before && door.tellOnce(key, text, now, say);
  if (!before && !sent) {
    forgetPinTells([key], null, door);
    return false;
  }
  try {
    mark();
  } catch (e) {
    say(`new release: v${version} was told, but its mark wasn't written (${messageOf(e)})`);
  }
  return sent;
}

/**
 * The lead's, once a project. Nothing is queued, so what is told is the newest release at that moment: after an
 * outage or several releases, one word. Each tick sets aside the release messages with nothing left to answer.
 * The ship's notice of the release told goes into the word, and one that comes after it is left for the
 * coordinator. A down hub logs one line and skips the step. Returns whether it told one.
 */
export const pinStep: Step<Earlier> = {
  name: "new release",
  runs: (mode) => !mode.dryRun && !mode.notLead && !mode.hubDown,
  fails: "throws",
  step(facts, earlier, say) {
    const { p, g, env } = facts;
    const { now } = g.facts;
    const read = readPin(facts, earlier, say);
    if (!read) return false;
    const { project, pin, newest, due } = read;
    const dir = ownMailbox(p.main, env);
    const { past, carried } = readNotices(dir, { pin, newest, now }, say);
    const aside = ({ id, version, why }: (typeof past)[number]) => {
      try {
        markDone(dir, id, now);
        say(`release notice ${id} (v${version}) set aside: ${why}`);
      } catch (e) {
        say(`release notice ${id} (v${version}) not set aside: ${messageOf(e)}`);
      }
    };
    past.forEach(aside);
    const door = stepDoor(facts);
    const told = Object.keys(readState(p.state).coordinatorTold ?? {});
    if (!due || !project) {
      forgetPinTells(told, null, door);
      return false;
    }
    const mark = () => {
      const at = new Date(now).toISOString();
      const record = { project, version: due, from: pin, machine: machineOf(env), at };
      earlier.marks.put({ key: pinMarkKey(project, due), record, at, env });
    };
    const text = releaseWord(due, pin, carried);
    if (!tellRelease({ version: due, text, told, now }, door, mark, say)) return false;
    for (const { id } of carried)
      aside({ id, version: due, why: "its items are in the word to the coordinator" });
    return true;
  },
};
