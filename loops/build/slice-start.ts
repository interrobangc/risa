// A slice run as its own headless session (RISA-912), in place of a subagent inside its orchestrator's: a
// record slice-<topic>-<n>, in the slice's worktree. commands/new.sh starts it where the machine config's
// `headless` lists `slice`; what a session is started with is sessions' (startHeadless).
//
// The start: its brief first (start-brief.ts), then the slice prompt (`prompt.sh slice`), then the addendum
// (words.md's `headless`); the model its plan names, or its rerun's; the folder and account of its
// orchestrator's session. A fresh start first removes the slice's old hand-off file. A start that fails puts
// a brief it read from the local draft back there. A slice on another program runs with the role's own
// model, and with no RISA_SLICE_HEADLESS where nothing left in the background wakes it: the prompt then
// waits in the foreground. While another session holds the slice (live, starting, or a rotation under way
// within the grace; sessions' startHolder) it starts nothing (RISA-3511): asked as it begins, again after
// the prompt (which waits for a slice slot, minutes), and under the start claim (`alone`).
//
// prompt.sh's stderr is this process's as it is written: a continuing prompt's slot wait shows while it
// waits (RISA-3527).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, toolCmd } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { planFile, refreshPlan } from "../planning/door.ts";
import { adapterFor } from "../providers/door.ts";
import { nameOf } from "../roles/door.ts";
import {
  programFor,
  readRecord,
  recordLive,
  rotatingNow,
  sessionIdOf,
  startHeadless,
  startHolder,
} from "../sessions/door.ts";
import type { AccountBeside } from "../sessions/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { handoffPath } from "./handoff.ts";
import { Failure } from "./slice-git.ts";
import { liveHeadless, liveId, stopSlice, Taken, where } from "./slice-live.ts";
import { modelOf } from "./slice-model.ts";
import { fieldsOf } from "./slice-prompt.ts";
import { handoffMarker } from "./slice-name.ts";
import { dropStored, leadingBrief } from "./start-brief.ts";

const PROMPT = fileURLToPath(new URL("../prompt.sh", import.meta.url));

/** The headless slice's first prompt: the brief (when given), the slice prompt, the addendum. Pure. */
export function headlessPrompt({
  prompt,
  brief,
  n,
}: {
  prompt: string;
  brief?: string | null;
  n: number | string;
}) {
  const addendum = fragmentText("headless", wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map([["marker", handoffMarker(n)]]),
    on: new Set(),
  });
  const parts = [];
  if (brief && brief.trim()) parts.push(brief.trim());
  parts.push(prompt.trim());
  parts.push(addendum);
  return `${parts.join("\n\n")}\n`;
}

/** Another session holds the slice, or its plan can't be brought up: nothing started, and no agent to spawn. */
class Held extends Error {}

/**
 * The program and model a slice runs on (sessions' programFor): the machine config's `agents.slice`
 * names them, the default program with none, or with a config that doesn't load. An entry the choice
 * refuses (a model no program runs) fails the start with its reason.
 */
function sliceAgent() {
  let machine = null;
  try {
    machine = loadMachineConfig();
  } catch {
    // fallback: a machine config that doesn't load names no agent: the slice runs on the default program
  }
  return programFor({ role: "slice", machine });
}

export type StartOptions = {
  continuing: boolean;
  brief: string | null;
  /** The rotation's own start, which its marking never refuses. */
  rotation?: boolean;
  /** The worktree's copy of the plan was brought up already. */
  planRead?: boolean;
};

/** What a start is handed: how scheduling picks the account, and where its line goes. */
export type StartGiven = { account: AccountBeside; say: (line: string) => void };

/** None: started, its line said. */
export type StartOutcome = { held: string } | { failed: string } | null;

/** ACT's outcome: another's hold and a failure as values. */
function outcomeOf(act: () => void): StartOutcome {
  try {
    act();
    return null;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return e instanceof Held ? { held: why } : { failed: why };
  }
}

/** Starts slice N of TOPIC. */
export const startSlice = (topic: string, n: string, options: StartOptions, given: StartGiven) =>
  outcomeOf(() => start(topic, n, options, given));

/**
 * Stops slice N's session, then starts it again, going on. WAS is the session live as the command began: a
 * rotation under way, or a live session that isn't WAS, holds the slice.
 */
export const restartSlice = (topic: string, n: string, was: string | undefined, given: StartGiven) =>
  outcomeOf(() => {
    const w = where(topic, n);
    const refuseHeld = () => {
      const record = readRecord(w.sessions, w.name);
      const id = sessionIdOf(record);
      const now = recordLive(record) ? id : "";
      // One that took WAS's place and hasn't ended holds it too, though no list has it yet (RISA-4352).
      const replaced = record && !record.ended && was && id !== was;
      if (rotatingNow(w.sessions, w.name, record) || replaced || (now && now !== (was ?? now)))
        throw new Held(startHolder(w.sessions, w.name) ?? `${w.name} was just held by session ${id}`);
      return { record, now };
    };
    const first = refuseHeld();
    was = first.now;
    // Before the stop: a refused restart leaves the session it would have ended. The fetch takes seconds, and a
    // rotation may end in them: who holds the slice is asked again, and the stop is of the first session alone.
    refusePlan(w.worktree, topic, n);
    const { record } = refuseHeld();
    if (!first.record && record) throw new Held(`${w.name} was just started by another command`);
    try {
      if (first.record) stopSlice(w, first.record);
    } catch (e) {
      throw e instanceof Taken ? new Held(e.message) : e;
    }
    start(topic, n, { continuing: true, brief: null, planRead: true }, given);
  });

/** The id of the session slice N runs in now, or "". */
export const sliceHolder = (topic: string, n: string) => liveId(where(topic, n));

/** Whether slice N's record is live and headless. */
export function sliceLive(topic: string, n: string) {
  const { sessions, name } = where(topic, n);
  return liveHeadless(sessions, name);
}

/**
 * The start, its line said once the session is live. The private store's copy of the brief goes after that
 * line (a network call of seconds), so a caller reads the start as soon as it happened (RISA-4485). A fresh
 * start that failed drops it too, so a later one never leads with an earlier attempt's; one that found the
 * slice held leaves it: it may be the holder's.
 */
function start(topic: string, n: string, options: StartOptions, given: StartGiven) {
  const w = where(topic, n);
  const left: { drop: string | null } = { drop: null };
  try {
    launch(w, topic, n, options, given.account, left);
    // The record's name is also the one SendMessage reaches it by.
    given.say(`started headless: ${w.name} (${w.name}); spawn no agent for this slice`);
  } catch (e) {
    if (e instanceof Held) left.drop = null;
    throw e;
  } finally {
    if (left.drop !== null) dropStored(w.main, w.name, left.drop);
  }
}

/** The start itself. LEFT.drop: why the store's brief is to go after it, or null. */
function launch(
  w: ReturnType<typeof where>,
  topic: string,
  n: string,
  { continuing, brief: given, rotation, planRead }: StartOptions,
  account: AccountBeside,
  left: { drop: string | null },
) {
  if (!existsSync(w.worktree)) throw new Failure(`no worktree ${w.worktree}`);
  const agent = sliceAgent();
  const refuseHeld = () => {
    const holder = startHolder(w.sessions, w.name, { rotation });
    if (holder) throw new Held(holder);
  };
  refuseHeld();
  // A rotation has ended the old session: its successor starts all the same, and is told.
  const stale = continuing && rotation ? staleNote(w.worktree, topic, n) : null;
  if (stale) console.error(`slice ${topic}-${n}: ${stale}`);
  if (continuing && !rotation && !planRead) refusePlan(w.worktree, topic, n);
  const brief = leadingBrief(w, topic, n, { given, continuing });
  if (!continuing) {
    rmSync(handoffPath(w.main, topic, n), { force: true });
    // A brief left from an earlier attempt never leads a later prompt.
    left.drop = "left there, a fresh start never reads it";
  }
  const prompt = headlessPrompt({
    prompt: slicePromptText(w, topic, n, { continuing, rerun: brief.rerun, program: agent.cli }),
    brief: [stale, brief.text].filter(Boolean).join("\n\n"),
    n,
  });
  // The continuing prompt waits for a slice slot: a rotation's successor may be up by now.
  refuseHeld();
  const env = { ...process.env };
  // new.sh's, for this start alone.
  for (const k of ["RISA_SLICE_WAITED", "RISA_SLICE_SLOT_HELD", "RISA_SLICE_ITEMS"]) delete env[k];
  const went = startHeadless({
    name: w.name,
    kind: "slice",
    topic,
    folder: w.worktree,
    sessions: w.sessions,
    program: agent.cli,
    model: agent.cli !== DEFAULT_PROGRAM ? (agent.model ?? "") : modelOf(w.main, w.worktree, topic, n),
    prompt,
    beside: nameOf("prd", topic),
    account,
    continuing,
    alone: rotation ? "rotation" : "start",
    env,
  });
  if (went && "held" in went) throw new Held(went.held);
  if (went && "failed" in went) {
    brief.putBack();
    throw new Failure(went.failed);
  }
  brief.taken();
  // The fresh session has its brief: the store's copy goes (rotate-into.sh drops its own --brief's).
  if (continuing && brief.found) left.drop = "left there, only a --continue start under 24 hours reads it";
}

/** Slice N can't go on by the saved plan: it has no such slice, or its prompt would refuse the section. */
class Unusable extends Error {}

/** Throws where slice N's prompt could make nothing of PLAN, as the prompt itself comes only once the old session is stopped. */
function checkSection(plan: string | null, topic: string, n: string, config: Record<string, any>) {
  let found: boolean;
  try {
    found = plan !== null && fieldsOf(plan, topic, Number(n), config).found;
  } catch (e) {
    throw new Unusable(e instanceof Error ? e.message : String(e));
  }
  if (!found) throw new Unusable(`the saved plan of ${topic} has no slice ${n} to go on with`);
}

/**
 * The store's plan as it is now over a slice's copy: a session that goes on read the section its worktree was made
 * with, and handed the old work off again (RISA-5744). STORED: the plan is the store's, not the repo's. WHY: the copy
 * was left as it was, as it couldn't be brought up or the saved plan has no slice N to go on with (RISA-5768);
 * MEND: what then comes before going by it. Both null once it is brought up.
 */
function bringPlan(
  worktree: string,
  topic: string,
  n: string,
): { stored: boolean; why: string | null; mend: string | null } {
  const { config } = loadConfig();
  try {
    const usable = (plan: string | null) => checkSection(plan, topic, n, config);
    return { stored: refreshPlan(config, topic, worktree, { usable }), why: null, mend: null };
  } catch (e) {
    const said = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");
    if (e instanceof Unusable) return { stored: true, why: said, mend: null };
    const why = `the plan in ${worktree} may be older than the saved one, as it couldn't be brought up: ${said}`;
    return { stored: true, why, mend: `${toolCmd.prd} backlog plans pull ${topic} --dir ${worktree}` };
  }
}

/** Throws where slice N would go on by an older plan, or the saved one has no such slice to go on with. */
function refusePlan(worktree: string, topic: string, n: string) {
  const brought = bringPlan(worktree, topic, n);
  if (brought.why !== null)
    throw new Held(
      brought.mend
        ? `${brought.why}. Before going by it: ${brought.mend}, then start slice ${n} again`
        : brought.why,
    );
  if (brought.stored) return;
  const { config } = loadConfig();
  const file = join(worktree, planFile(config, topic, "plan"));
  if (!existsSync(file)) return;
  try {
    fieldsOf(readFileSync(file, "utf8"), topic, Number(n), config);
  } catch (e) {
    throw new Held(e instanceof Error ? e.message : String(e));
  }
}

/** What the successor of a rotation is told first where its plan isn't the saved one: its old session has ended, so it starts all the same, by the copy there. */
function staleNote(worktree: string, topic: string, n: string): string | null {
  const brought = bringPlan(worktree, topic, n);
  if (brought.why === null) return null;
  return brought.mend
    ? `${brought.why}. Before going by it: ${brought.mend}`
    : `${brought.why}. The older plan in ${worktree} is left as it was: ask your orchestrator whether slice ${n} still stands before you go on by it`;
}

/**
 * The slice prompt's text, from prompt.sh in the worktree. RISA_SLICE_HEADLESS: the prompt's check waits in
 * the background on 75, as a headless session is woken by the notification; a subagent's turn ending would
 * end it (RISA-3695). RISA_REDO_BRIEF_LED: a rerun's brief this start leads with isn't named again.
 */
function slicePromptText(
  w: ReturnType<typeof where>,
  topic: string,
  n: string,
  { continuing, rerun, program }: { continuing: boolean; rerun: boolean; program: string },
) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RISA_SLICE_HEADLESS: "1",
    ...(rerun ? { RISA_REDO_BRIEF_LED: "1" } : {}),
  };
  if (!adapterFor(program).can.background) delete env.RISA_SLICE_HEADLESS;
  const p = spawnSync("bash", [PROMPT, "slice", topic, n, ...(continuing ? ["--continue"] : [])], {
    cwd: w.worktree,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (p.status !== 0 || !p.stdout.trim())
    throw new Failure(`prompt.sh slice ${topic} ${n} exited ${p.status ?? p.signal} (its stderr above)`);
  return p.stdout;
}
