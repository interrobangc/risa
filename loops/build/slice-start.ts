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
import { fileURLToPath } from "node:url";
import { configPath, loadConfig, toolCmd } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { planFileIn, storedPlan } from "../planning/door.ts";
import { adapterFor } from "../providers/door.ts";
import { nameOf } from "../roles/door.ts";
import {
  programFor,
  readRecordStrict,
  rotatingNow,
  sessionIdOf,
  startHeadless,
  startHolder,
  startedSince,
} from "../sessions/door.ts";
import type { AccountBeside } from "../sessions/door.ts";
import { startOf } from "../shared/processes.ts";
import { shellWord } from "../shared/rerun-words.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { handoffPath } from "./handoff.ts";
import { Failure } from "./slice-git.ts";
import { liveHeadless, stopSlice, Taken, where } from "./slice-live.ts";
import { modelOf, modelUnread } from "./slice-model.ts";
import { sectionOf, type SliceSources } from "./slice-prompt.ts";
import { dropStored, leadingBrief } from "./start-brief.ts";

const PROMPT = fileURLToPath(new URL("../prompt.sh", import.meta.url));

/** Build's fragment NAME, its VALUES filled in. */
const words = (name: string, values: Record<string, string> = {}) =>
  fragmentText(name, wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map(Object.entries(values)),
    on: new Set(),
  });

/** The headless slice's first prompt: the brief (when given), the slice prompt, the addendum. Pure. */
export function headlessPrompt({ prompt, brief }: { prompt: string; brief?: string | null }) {
  const addendum = words("headless");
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
  /** A restart's, its plan brought up: stops the session the slice still has, once what this one starts with is made. */
  takeOver?: () => void;
};

/** What a start is handed: how scheduling picks the account, where its line goes, and the slice prompt's own lookup of a side project. */
export type StartGiven = { account: AccountBeside; say: (line: string) => void } & SliceSources;

/** None: started, its line said. */
export type StartOutcome = { held: string } | { failed: string } | null;

const saidOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");

/** ACT's outcome: another's hold and a failure as values. */
async function outcomeOf(act: () => Promise<void>): Promise<StartOutcome> {
  try {
    await act();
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
 * Stops slice N's session, then starts it again, going on. BY is the process of the command asking for it: a rotation
 * under way, or a session started since that process did, holds the slice, one in no list yet too.
 */
export const restartSlice = (topic: string, n: string, by: number, given: StartGiven) =>
  outcomeOf(async () => {
    const w = where(topic, n);
    const begun = startOf(by);
    if (begun === null)
      throw new Held(
        `ps doesn't say when this command (pid ${by}) began, so whether ${w.name} came up since isn't known: run it again`,
      );
    // SEEN: the session this found as it began; a record that names another by now is another's too.
    const refuseHeld = (seen?: string) => {
      let record: ReturnType<typeof readRecordStrict>;
      try {
        record = readRecordStrict(w.sessions, w.name);
      } catch (e) {
        throw new Held(`${w.name}'s record can't be read (${saidOf(e)}), so whose session it is isn't known`);
      }
      if (rotatingNow(w.sessions, w.name, record) || startedSince(record, begun, seen))
        throw new Held(
          startHolder(w.sessions, w.name) ??
            `${w.name}'s session ${sessionIdOf(record)} was just started, or its record doesn't say when it was`,
        );
      return record;
    };
    const seen = sessionIdOf(refuseHeld());
    // Before the stop, as the prompt is: a refused restart leaves the session it would have ended. Both take seconds,
    // and a rotation may end in them: who holds the slice is asked again, and the stop is of that one session alone.
    await refusePlan(w, topic, n, given);
    const takeOver = () => {
      const was = refuseHeld(seen);
      try {
        if (was) stopSlice(w, was);
      } catch (e) {
        throw e instanceof Taken ? new Held(e.message) : e;
      }
    };
    await start(topic, n, { continuing: true, brief: null, takeOver }, given);
  });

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
async function start(topic: string, n: string, options: StartOptions, given: StartGiven) {
  const w = where(topic, n);
  const left: { drop: string | null } = { drop: null };
  try {
    await launch(w, topic, n, options, given, left);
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
async function launch(
  w: Where,
  topic: string,
  n: string,
  { continuing, brief: led, rotation, takeOver }: StartOptions,
  given: StartGiven,
  left: { drop: string | null },
) {
  if (!existsSync(w.worktree)) throw new Failure(`no worktree ${w.worktree}`);
  const agent = sliceAgent();
  const refuseHeld = () => {
    const holder = startHolder(w.sessions, w.name, { rotation });
    if (holder) throw new Held(holder);
  };
  if (!takeOver) refuseHeld();
  // The old session has ended already (a rotation's, a rerun's, one that died): this starts all the same, and is told.
  const plan =
    continuing && !takeOver ? await planGoingOn(w, topic, n, given) : { stale: null, unread: null };
  if (plan.stale) console.error(`slice ${topic}-${n}: ${plan.stale}`);
  const brief = leadingBrief(w, topic, n, { given: led, continuing });
  if (!continuing) {
    rmSync(handoffPath(w.main, topic, n), { force: true });
    // A brief left from an earlier attempt never leads a later prompt.
    left.drop = "left there, a fresh start never reads it";
  }
  const { text, model } = opening(w, topic, n, agent, {
    ...{ continuing, unread: plan.unread, rerun: brief.rerun },
    live: Boolean(takeOver),
  });
  const prompt = headlessPrompt({
    prompt: text,
    brief: [plan.stale, brief.text].filter(Boolean).join("\n\n"),
  });
  takeOver?.();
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
    model,
    prompt,
    beside: nameOf("prd", topic),
    account: given.account,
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

/**
 * The prompt slice N's session opens with and the model it runs on. Where they can't be made: LIVE, the slice's
 * session runs yet, so it is left; a fresh start fails; any other that goes on has lost its session, so it is told to
 * put the plan right in the prompt's place, as where the plan is UNREAD already.
 */
function opening(
  w: Where,
  topic: string,
  n: string,
  agent: ReturnType<typeof sliceAgent>,
  {
    continuing,
    unread,
    rerun,
    live,
  }: { continuing: boolean; unread: string | null; rerun: boolean; live: boolean },
): { text: string; model: string } {
  const modelBy = (planned: () => string) =>
    agent.cli === DEFAULT_PROGRAM ? planned() : (agent.model ?? "");
  let why = unread;
  if (why === null)
    try {
      const text = slicePromptText(w, topic, n, { continuing, rerun, program: agent.cli });
      return { text, model: modelBy(() => modelOf(w.main, w.worktree, topic, n)) };
    } catch (e) {
      if (live) throw new Held(`${saidOf(e)}: ${w.name} is left as it was`);
      if (!continuing) throw e;
      why = saidOf(e);
      console.error(
        `slice ${topic}-${n}: ${why}; its session starts all the same, told to put that right first`,
      );
    }
  // As slicePromptText runs it: this release's own prompt, whichever one the worktree pins, for the live session itself.
  const waits = adapterFor(agent.cli).can.background ? "RISA_SLICE_HEADLESS=1 " : "";
  const text = words("plan-unread", {
    ...{ topic, n, worktree: w.worktree, why, backlog: toolCmd.backlog },
    again: `RISA_SLICE_OWN_START=1 ${waits}bash ${shellWord(PROMPT)} slice ${topic} ${n} --continue`,
  });
  return { text, model: modelBy(() => modelUnread(w.main, topic, n)) };
}

/** Slice N can't go on by the saved plan: it has no such slice, or its prompt would refuse the section. */
class Unusable extends Error {}

type Where = ReturnType<typeof where>;

/**
 * The config slice N's prompt reads in its own checkout, and what the store's plan is read and kept by: the project's
 * store, as its main checkout names it, and the plans folder of the slice's.
 */
function configsOf(w: Where) {
  const at = (dir: string) => loadConfig({ path: configPath(process.env, dir) }).config;
  const own = at(w.worktree);
  return { own, plans: { ...at(w.main), paths: own.paths } };
}

/** Throws where slice N's prompt could make nothing of PLAN, as the prompt itself comes only once the old session is stopped. */
async function checkSection(plan: string | null, w: Where, topic: string, n: string, given: StartGiven) {
  let found = false;
  try {
    const at = { config: configsOf(w).own, env: process.env };
    if (plan !== null) found = (await sectionOf(plan, topic, Number(n), at, given)).fields.found;
  } catch (e) {
    throw new Unusable(saidOf(e));
  }
  if (!found) throw new Unusable(`the saved plan of ${topic} has no slice ${n} to go on with`);
}

/**
 * The store's plan as it is now over a slice's copy: a session that goes on read the section its worktree was made
 * with, and handed the old work off again (RISA-5744). STORED: the plan is the store's, not the repo's. WHY: the copy
 * was left as it was, as it couldn't be brought up or the saved plan has no slice N to go on with (RISA-5768);
 * MEND: what then comes before going by it. Both null once it is brought up.
 */
async function bringPlan(
  w: Where,
  topic: string,
  n: string,
  given: StartGiven,
): Promise<{ stored: boolean; why: string | null; mend: string | null }> {
  try {
    const saved = storedPlan(configsOf(w).plans, topic, w.worktree);
    if (!saved) return { stored: false, why: null, mend: null };
    await checkSection(saved.plan, w, topic, n, given);
    saved.take();
    return { stored: true, why: null, mend: null };
  } catch (e) {
    const said = saidOf(e);
    if (e instanceof Unusable) return { stored: true, why: said, mend: null };
    const why = `the plan in ${w.worktree} may be older than the saved one, as it couldn't be brought up: ${said}`;
    return { stored: true, why, mend: `${toolCmd.prd} backlog plans pull ${topic} --dir ${w.worktree}` };
  }
}

/** Slice N's copy of the plan, null with none. */
function copyOf(w: Where, topic: string): string | null {
  const file = planFileIn(w.worktree, topic, "plan");
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** Throws where slice N would go on by an older plan, or by one its prompt could make nothing of. */
async function refusePlan(w: Where, topic: string, n: string, given: StartGiven) {
  const brought = await bringPlan(w, topic, n, given);
  if (brought.why !== null)
    throw new Held(
      brought.mend
        ? `${brought.why}. Before going by it: ${brought.mend}, then start slice ${n} again`
        : brought.why,
    );
  const copy = brought.stored ? null : copyOf(w, topic);
  if (copy === null) return;
  try {
    await checkSection(copy, w, topic, n, given);
  } catch (e) {
    throw new Held(saidOf(e));
  }
}

/**
 * What a session that goes on with slice N is told of its plan, its old session gone. STALE: first, that its plan isn't
 * the saved one: it goes by the copy there. UNREAD: why its prompt could make nothing of that copy either, so it is
 * told to put the plan right in the prompt's place.
 */
async function planGoingOn(
  w: Where,
  topic: string,
  n: string,
  given: StartGiven,
): Promise<{ stale: string | null; unread: string | null }> {
  const { stored, why, mend } = await bringPlan(w, topic, n, given);
  if (stored && why === null) return { stale: null, unread: null };
  let kept = true;
  let unread: string | null = null;
  try {
    const copy = copyOf(w, topic);
    kept = copy !== null;
    if (copy !== null)
      await sectionOf(copy, topic, Number(n), { config: configsOf(w).own, env: process.env }, given);
    else if (stored) unread = `there is no copy of the plan in ${w.worktree}`;
  } catch (e) {
    unread = saidOf(e);
  }
  if (why === null) return { stale: null, unread };
  const next = mend
    ? `Before going by it: ${mend}`
    : `${kept ? `The older plan in ${w.worktree} is left as it was: ask` : "Ask"} your orchestrator whether slice ${n} still stands before you go on by it`;
  return { stale: `${why}. ${next}`, unread };
}

/**
 * The slice prompt's text, from prompt.sh in the worktree. RISA_SLICE_HEADLESS: the prompt's check waits in
 * the background on 75, as a headless session is woken by the notification; a subagent's turn ending would
 * end it (RISA-3695). RISA_REDO_BRIEF_LED: a rerun's brief this start leads with isn't named again.
 */
function slicePromptText(
  w: Where,
  topic: string,
  n: string,
  { continuing, rerun, program }: { continuing: boolean; rerun: boolean; program: string },
) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RISA_SLICE_HEADLESS: "1",
    // A restart asks it while the session it follows runs yet.
    RISA_SLICE_OWN_START: "1",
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
