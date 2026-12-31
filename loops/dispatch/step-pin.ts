// The word of a new Risa release as a step of the tick (RISA-5650): a project pinning `risaVersion` below the
// newest Risa release on the hub has it told to its coordinator, once a release, which upgrades when it
// thinks it safe. The step opens nothing.
import { createHash } from "node:crypto";
import { loadConfig } from "../config/config.ts";
import { pinMarkKey, releaseDue, releaseWord, sortNotices } from "../fleet/door.ts";
import type { Release } from "../landing/door.ts";
import { listMessages, markDone, ownMailbox } from "../messaging/door.ts";
import { newestOf } from "../shared/versions.ts";
import { listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import { machineOf } from "./facts.ts";
import { projectName } from "./state.ts";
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

/**
 * Tells the coordinator TEXT of VERSION through DOOR, then has MARK say so on the hub, for the next lead. The message's
 * id is made of its words: sent again by a later tick, its mark not written or the tick cut off between the two, the
 * same words arrive once, and others (a notice came meanwhile) arrive as a message of their own, never dropped as a
 * repeat. Returns whether it went and was marked.
 */
export function tellRelease(
  { project, version, text }: { project: string; version: string; text: string },
  door: Pick<StepDoor, "mail">,
  mark: () => void,
  say: Say,
): boolean {
  try {
    const words = createHash("sha256").update(text).digest("hex").slice(0, 12);
    door.mail(text, undefined, `new-release-${project}-${version}-${words}`, true);
  } catch (e) {
    say(
      `new release: v${version} couldn't be told to the coordinator, a later tick retries (${messageOf(e)})`,
    );
    return false;
  }
  say(`new release: v${version} told to the coordinator`);
  try {
    mark();
  } catch (e) {
    say(
      `new release: v${version} was told, but its mark wasn't written, a later tick sends it again (${messageOf(e)})`,
    );
    return false;
  }
  return true;
}

/**
 * The lead's, once a project. Nothing is queued, so what is told is the newest release at that moment: after an
 * outage or several releases, one word, which says what the notices and the unread words before it said they carry
 * and takes their place. Each tick sets aside the release messages at or below the pin. A notice that comes after
 * the word, or that didn't fit in it, is left for the coordinator. A down hub logs one line and skips the step. Returns whether it told one.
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
    const aside = (messages: { id: string }[], why: string) => {
      for (const { id } of messages)
        try {
          markDone(dir, id, now);
          say(`release notice ${id} set aside: ${why}`);
        } catch (e) {
          say(`release notice ${id} not set aside: ${messageOf(e)}`);
        }
    };
    aside(past, `it is at or below the pin v${pin}`);
    if (!due || !project) return false;
    const mark = () => {
      const at = new Date(now).toISOString();
      const record = { project, version: due, from: pin, machine: machineOf(env), at };
      earlier.marks.put({ key: pinMarkKey(project, due), record, at, env });
    };
    const { text, told } = releaseWord(due, pin, carried);
    // Unmarked, the notices stay: the next tick's words are the same with them, and arrive no second time.
    if (!tellRelease({ project, version: due, text }, stepDoor(facts), mark, say)) return false;
    aside(told, `the word of v${due} takes its place`);
    return true;
  },
};
