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
import { planFile, storedPlan } from "../planning/door.ts";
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
  unendedId,
} from "../sessions/door.ts";
import type { AccountBeside } from "../sessions/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { handoffPath } from "./handoff.ts";
import { Failure } from "./slice-git.ts";
import { liveHeadless, stopSlice, Taken, where } from "./slice-live.ts";
import { modelOf } from "./slice-model.ts";
import { fieldsOf, type SliceSources } from "./slice-prompt.ts";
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

/** What a start is handed: how scheduling picks the account, where its line goes, and the slice prompt's own lookup of a side project. */
export type StartGiven = { account: AccountBeside; say: (line: string) => void } & SliceSources;

/** None: started, its line said. */
export type StartOutcome = { held: string } | { failed: string } | null;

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

/** What `sliceHolder` says of a session that is recorded and not seen running, before its id. */
const UNSEEN = "unseen:";

/**
 * Stops slice N's session, then starts it again, going on. WAS is what `sliceHolder` said as the command began, "" for
 * a slice nobody had started: a rotation under way, or a session that isn't that one, holds the slice, one in no list
 * yet too (RISA-4352). Undefined: nobody asked, so whoever has it now is WAS.
 */
export const restartSlice = (topic: string, n: string, was: string | undefined, given: StartGiven) =>
  outcomeOf(async () => {
    const w = where(topic, n);
    const refuseHeld = (then: string | undefined) => {
      const record = readRecord(w.sessions, w.name);
      const id = sessionIdOf(record);
      const live = recordLive(record);
      const open = live ? id : unendedId(record);
      const seen = then?.startsWith(UNSEEN) ? then.slice(UNSEEN.length) : then;
      const came = then !== undefined && ((open !== "" && open !== seen) || (live && then !== id));
      if (rotatingNow(w.sessions, w.name, record) || came)
        throw new Held(startHolder(w.sessions, w.name) ?? `${w.name} was just started, session ${id}`);
      return record;
    };
    const first = refuseHeld(was);
    // Before the stop: a refused restart leaves the session it would have ended. The fetch takes seconds, and a
    // rotation may end in them: who holds the slice is asked again, and the stop is of the first session alone.
    const holder = holderIn(first);
    await refusePlan(w.worktree, topic, n, given);
    refuseHeld(holder);
    try {
      if (first) stopSlice(w, first);
    } catch (e) {
      throw e instanceof Taken ? new Held(e.message) : e;
    }
    await start(topic, n, { continuing: true, brief: null, planRead: true }, given);
  });

/** Whose RECORD is: the id of a live session, one not seen running marked as such, "" for none. */
const holderIn = (record: ReturnType<typeof readRecord>) =>
  recordLive(record) ? sessionIdOf(record) : record ? `${UNSEEN}${sessionIdOf(record)}` : "";

/** Whose slice N is now, for a later restart to name (`was`): a word to hand back, not to read. */
export const sliceHolder = (topic: string, n: string) => {
  const { sessions, name } = where(topic, n);
  return holderIn(readRecord(sessions, name));
};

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
  w: ReturnType<typeof where>,
  topic: string,
  n: string,
  { continuing, brief: led, rotation, planRead }: StartOptions,
  given: StartGiven,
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
  const stale = continuing && rotation ? await staleNote(w.worktree, topic, n, given) : null;
  if (stale) console.error(`slice ${topic}-${n}: ${stale}`);
  if (continuing && !rotation && !planRead) await refusePlan(w.worktree, topic, n, given);
  const brief = leadingBrief(w, topic, n, { given: led, continuing });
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

/** Slice N can't go on by the saved plan: it has no such slice, or its prompt would refuse the section. */
class Unusable extends Error {}

/** Throws where slice N's prompt could make nothing of PLAN, as the prompt itself comes only once the old session is stopped. */
async function checkSection(plan: string | null, topic: string, n: string, given: StartGiven) {
  const { config } = loadConfig();
  let fields: ReturnType<typeof fieldsOf> | null;
  try {
    fields = plan === null ? null : fieldsOf(plan, topic, Number(n), config);
  } catch (e) {
    throw new Unusable(e instanceof Error ? e.message : String(e));
  }
  if (!fields?.found) throw new Unusable(`the saved plan of ${topic} has no slice ${n} to go on with`);
  if (!fields.repo || fields.repo === config.name) return;
  const side = await given.sideOf(fields.repo, { home: config.name, topic, env: process.env });
  if ("refusal" in side)
    throw new Unusable(`slice ${n} of ${topic} can't be worked on here: ${side.refusal}`);
}

/**
 * The store's plan as it is now over a slice's copy: a session that goes on read the section its worktree was made
 * with, and handed the old work off again (RISA-5744). STORED: the plan is the store's, not the repo's. WHY: the copy
 * was left as it was, as it couldn't be brought up or the saved plan has no slice N to go on with (RISA-5768);
 * MEND: what then comes before going by it. Both null once it is brought up.
 */
async function bringPlan(
  worktree: string,
  topic: string,
  n: string,
  given: StartGiven,
): Promise<{ stored: boolean; why: string | null; mend: string | null }> {
  try {
    const saved = storedPlan(loadConfig().config, topic, worktree);
    if (!saved) return { stored: false, why: null, mend: null };
    await checkSection(saved.plan, topic, n, given);
    saved.take();
    return { stored: true, why: null, mend: null };
  } catch (e) {
    const said = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");
    if (e instanceof Unusable) return { stored: true, why: said, mend: null };
    const why = `the plan in ${worktree} may be older than the saved one, as it couldn't be brought up: ${said}`;
    return { stored: true, why, mend: `${toolCmd.prd} backlog plans pull ${topic} --dir ${worktree}` };
  }
}

/** Throws where slice N would go on by an older plan, or by one its prompt could make nothing of. */
async function refusePlan(worktree: string, topic: string, n: string, given: StartGiven) {
  const brought = await bringPlan(worktree, topic, n, given);
  if (brought.why !== null)
    throw new Held(
      brought.mend
        ? `${brought.why}. Before going by it: ${brought.mend}, then start slice ${n} again`
        : brought.why,
    );
  if (brought.stored) return;
  const file = join(worktree, planFile(loadConfig().config, topic, "plan"));
  if (!existsSync(file)) return;
  try {
    await checkSection(readFileSync(file, "utf8"), topic, n, given);
  } catch (e) {
    throw new Held(e instanceof Error ? e.message : String(e));
  }
}

/** What the successor of a rotation is told first where its plan isn't the saved one: its old session has ended, so it starts all the same, by the copy there. */
async function staleNote(worktree: string, topic: string, n: string, given: StartGiven) {
  const brought = await bringPlan(worktree, topic, n, given);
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
