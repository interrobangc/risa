// The wave's record after a step ended (lander-plan.ts): `applyResult` is the only code that changes a
// wave record's content. Pure.
import { AFTER_LAND_BACK } from "./lander-landing-steps.ts";
import { FINAL, LINES_KEPT, iso } from "./lander-wave.ts";
import type { Step, Wave } from "./lander-wave.ts";

/** A case no longer raised, still read in a stored wave: passed by code (RISA-2954). */
export const STORED_TIME_GATE = "time-gate";

// ---- the results --------------------------------------------------------------------

/** What a step's kind is applied on: the wave's copy, the step and its result, and the step line's parts. */
type Applying = {
  w: Wave;
  step: Step;
  r: any;
  at: string;
  slice: any;
  line: Record<string, any>;
  startJob: () => void;
  said: string;
};

/** A slice's check: started, or passed. */
function applyCheck(c: Applying): string {
  const { w, step, slice, startJob } = c;
  let said = c.said;
  if (step.ended) {
    delete w.jobs[step.key!];
    slice.passed.check = step.head;
    said = "passed";
  } else startJob();
  return said;
}

/** A slice's restart: limited, ended by the drain, or restarted. */
function applyRestart(c: Applying): string {
  const { step, at, slice } = c;
  let said: string;
  if (step.limited) {
    slice.limited = true;
    said = "limited: waits for the reset";
  } else if (step.drained) {
    slice.deadRestartAt = null;
    said = "ended by the drain: not counted dead";
  } else {
    if (slice.limited) slice.limitedRestarted = true;
    slice.limited = false;
    slice.restartAt = at;
    if (step.dead) slice.deadRestartAt = at;
    slice.passed = {};
    said = step.dead ? "restarted: no live session and no final hand-off" : "restarted";
  }
  return said;
}

/** A review agent started for a slice. */
function applyReview(c: Applying): string {
  const { step, r, slice } = c;
  if (step.ended) slice.reviewEnds += 1;
  else if (slice.reviewAgent?.head !== step.head) slice.reviewEnds = 0;
  slice.reviewAgent = { id: r.agent, head: step.head };
  const said = `review agent ${r.agent}`;
  return said;
}

/** A slice's merge: begun, aborted, conflicted or done. */
function applyMerge(c: Applying): string {
  const { w, step, r, at, slice, line } = c;
  let said: string;
  line.merge = step.id ?? r.id ?? r.begun;
  if (r.begun) said = "begun";
  else if (step.abort || r.aborted) said = "aborted";
  else if (r.conflict) {
    open(w, { case: "conflict", slice: step.slice, evidence: { files: r.conflict }, head: step.head }, at);
    said = "conflict";
  } else {
    slice.state = "merged";
    slice.head = step.head;
    slice.mergeSha = r.sha;
    said = `merged ${r.sha}`;
  }
  if (r.begun) line.merge = r.begun;
  return said;
}

/** A merged slice is done. */
function applyDone(c: Applying): string {
  const { slice } = c;
  slice.state = "done";
  return c.said;
}

/** An exception raised. */
function applyRaise(c: Applying): string {
  const { w, step, at } = c;
  if (step.jobKey) delete w.jobs[step.jobKey];
  const ex = open(
    w,
    {
      case: step.case,
      slice: step.slice,
      evidence: step.evidence,
      key: step.key ?? null,
      head: step.head,
      held: step.held === true,
    },
    at,
  );
  let said = `${step.case} ${ex.id}${ex.held ? "; held: the coordinator told" : ""}`;
  if (step.key === AFTER_LAND_BACK && w.backAsked) {
    w.backAsked = null;
    said += "; the wave landed: the hand-back asked for is dropped";
  }
  return said;
}

/** A wake started for an exception. */
function applyWake(c: Applying): string {
  const { w, step, r } = c;
  const ex = w.exceptions.find((e: any) => e.id === step.exception);
  if (step.answered) {
    ex.ask = null;
    ex.tries = 0;
  }
  ex.wakes.push(r.agent);
  ex.tries += 1;
  w.wakes += 1;
  const said = `wake ${r.agent} for ${ex.id}`;
  return said;
}

/** The PR's job, or the push before a retry. */
function applyPr(c: Applying): string {
  const { w, step, r, startJob } = c;
  let said = c.said;
  if (step.push && (step.ended || step.level)) {
    delete w.jobs.pr;
    w.landing.pushCheck = false;
    if (step.level) said = "level with origin: nothing to push";
    else {
      // A new head on origin needs Codex's verdict again; a passed one stands.
      if (w.landing.codex === "clean") w.landing.codex = null;
      w.landing.codexRuns = 0;
      said = "pushed the topic branch";
    }
  } else if (step.ended) {
    delete w.jobs.pr;
    w.landing.pr = r.pr ?? true;
  } else {
    startJob();
    w.state = "landing";
  }
  return said;
}

/** Codex's review: asked, or its verdict. */
function applyCodex(c: Applying): string {
  const { w, step, startJob } = c;
  let said = c.said;
  if (step.ended) {
    delete w.jobs.codex;
    if (step.ended.off) {
      w.landing.noReview = true;
      said = "out of credits: the diff review, then --no-review";
    } else {
      w.landing.codex = "clean";
      said = "clean";
    }
  } else {
    startJob();
    w.landing.codexRuns += 1;
  }
  return said;
}

/** Codex asked again for a tip. */
function applyRecheck(c: Applying): string {
  const { w, step } = c;
  // Codex is asked again for this tip: the gate above starts its job (RISA-3943).
  w.landing.codexRecheck = step.tip;
  w.landing.noReview = false;
  w.landing.codex = null;
  w.landing.codexRuns = 0;
  delete w.jobs.codex;
  const said = `ask Codex again for ${String(step.tip).slice(0, 12)}`;
  return said;
}

/** The landing's job: started, run again after a refusal, or landed. */
function applyLand(c: Applying): string {
  const { w, step, r, startJob } = c;
  let said = c.said;
  if (step.ended) {
    delete w.jobs.land;
    w.landing.landed = r.sha ?? true;
    said = "landed";
  } else {
    if (step.refusal) {
      if (step.busy) w.landing.busyRuns += 1;
      else w.landing.refusals += 1;
      said = `refused (${step.refusal.cause ?? `exit ${step.refusal.exit}`}): again, job ${r.job}`;
    }
    startJob();
  }
  return said;
}

/** The work after the landing: started, or the wave landed. */
function applyAfterLand(c: Applying): string {
  const { w, step, at, startJob } = c;
  let said = c.said;
  if (step.ended) {
    delete w.jobs["after-land"];
    w.state = "landed";
    closeAtEnd(w, at);
    if (step.dropBack || w.backAsked) {
      w.backAsked = null;
      said = "landed; the hand-back asked for is dropped";
    } else said = "landed";
  } else startJob();
  return said;
}

/** Jobs and agents stopped. */
function applyStop(c: Applying): string {
  const { w, step } = c;
  w.stopped.push(...(step.ids ?? []));
  const said = `stopped ${(step.ids ?? []).join(", ")}`;
  return said;
}

/** A hand-back: asked for, started, or the wave back. */
function applyHandBack(c: Applying): string {
  const { w, step, at, startJob } = c;
  let said = c.said;
  if (step.ask) {
    if (!w.backAsked) w.backAsked = { why: step.ask, by: step.by ?? null, at };
    said = `hand-back asked: ${step.ask}`;
  } else if (step.ended) {
    delete w.jobs["hand-back"];
    w.state = "back";
    w.backAsked = null;
    closeAtEnd(w, at);
    said = "back";
  } else startJob();
  return said;
}

/** The wave back with no hand-back job's end. */
function applyForceBack(c: Applying): string {
  const { w, step, at } = c;
  delete w.jobs["hand-back"];
  w.state = "back";
  w.backAsked = null;
  closeAtEnd(w, at);
  const said = `back: ${step.why ?? "the hand-back's job was lost twice"}; Status not written`;
  return said;
}

/** A wake's resolve. */
function applyResolve(c: Applying): string {
  const { w, step, at } = c;
  const said = resolve(w, step, at);
  return said;
}

/** What each kind of step does to the record. */
const APPLY: Record<string, (c: Applying) => string> = {
  check: applyCheck,
  restart: applyRestart,
  review: applyReview,
  merge: applyMerge,
  done: applyDone,
  raise: applyRaise,
  wake: applyWake,
  pr: applyPr,
  codex: applyCodex,
  recheck: applyRecheck,
  land: applyLand,
  "after-land": applyAfterLand,
  stop: applyStop,
  "hand-back": applyHandBack,
  "force-back": applyForceBack,
  resolve: applyResolve,
};

/**
 * The record after STEP ended with RESULT, at NOW (ms): a new object, WAVE untouched.
 * A job step's handler reports `{ job }`; a merge `{ begun: id }`, then `{ id, sha }` or
 * `{ id, conflict: [files] }`, an abort `{ id, aborted: true }`; a wake or review agent
 * `{ agent }`. A `resolve` step carries `exception`, `by` (pass, retry, send-back, drop, ask),
 * `reason`, `ask`.
 */
export function applyResult(wave: Wave, step: Step, result: any = {}, now: number = Date.now()): Wave {
  const w = structuredClone(wave);
  const at = iso(now);
  const r = result ?? {};
  const slice = step.slice == null ? null : w.slices.find((s: any) => s.n === step.slice);
  const line: Record<string, any> = {};
  const startJob = () => {
    const prev = w.jobs[step.key!] ?? {};
    w.jobs[step.key!] = {
      id: r.job,
      lost: (prev.lost ?? 0) + (step.lost ? 1 : 0),
      ...(step.head ? { head: step.head } : {}),
      ...(step.slice != null ? { slice: step.slice } : {}),
    };
  };

  const apply = Object.hasOwn(APPLY, step.kind) ? APPLY[step.kind] : null;
  if (!apply) throw new Error(`applyResult: no step kind ${JSON.stringify(step.kind)}`);
  const said = apply({ w, step, r, at, slice, line, startJob, said: r.job ? `job ${r.job}` : "done" });
  w.lines.push({ at, slice: step.slice ?? null, step: step.kind, result: said, job: r.job ?? null, ...line });
  if (w.lines.length > LINES_KEPT) w.lines = w.lines.slice(-LINES_KEPT);
  w.lastStepAt = at;
  return w;
}

/**
 * A wave that ends (landed or back) closes every exception still open, `by: "wave-ended"`, its
 * evidence kept; slices and lines stay as they are, since code reads the stored slice states
 * (RISA-2373).
 */
function closeAtEnd(w: Wave, at: string) {
  for (const e of w.exceptions)
    if (e.state === "open") {
      e.state = "closed";
      e.by = "wave-ended";
      e.closedAt = at;
    }
}

/**
 * WAVE with its open exception ID closed as a pass at AT and nothing else changed: a new object.
 * The wake's resolve takes it on a final wave, where `resolve` refuses (RISA-2563).
 */
export function closeEntry(wave: Wave, id: string, at: string): Wave {
  const w = structuredClone(wave);
  const ex = w.exceptions.find((e: any) => e.id === id);
  if (!ex || ex.state !== "open") throw new Error(`no open exception ${id}`);
  ex.state = "closed";
  ex.by = "pass";
  ex.closedAt = at;
  return w;
}

/** Open an exception on W; returns it. */
function open(w: Wave, e: Record<string, any>, at: string) {
  const ex = {
    id: `e${w.nextException++}`,
    case: e.case,
    slice: e.slice ?? null,
    evidence: e.evidence ?? null,
    key: e.key ?? null,
    head: e.head ?? null,
    ...(e.held ? { held: true } : {}),
    at,
    state: "open",
    wakes: [],
    tries: 0,
    ask: null,
    by: null,
  };
  w.exceptions.push(ex);
  return ex;
}

/**
 * A pass or retry on a dead slice's held stall: the slice may be restarted by code once more, so
 * the plan reads a changed slice, never the wave as it was.
 */
function deadMovesOn(ex: any, slice: any) {
  if (slice && ex.case === "stalled" && String(ex.key ?? "").startsWith("dead@")) slice.deadRestartAt = null;
}

/** A wake's resolve on W; returns the step line's result. */
function resolve(w: Wave, step: Step, at: string) {
  if (FINAL.includes(w.state) || w.backAsked)
    throw new Error(`the wave is ${w.backAsked ? "asked back" : w.state}`);
  const ex = w.exceptions.find((e: any) => e.id === step.exception);
  if (!ex || ex.state !== "open") throw new Error(`no open exception ${step.exception}`);
  const slice = ex.slice == null ? null : w.slices.find((s: any) => s.n === ex.slice);
  const head = step.head ?? ex.evidence?.head ?? ex.head ?? null;
  // A drop with no slice would close the exception and leave the wave as it was (RISA-2556).
  if (step.by === "drop" && !slice) throw new Error(`${ex.id} names no slice: nothing to drop`);
  const close = () => {
    ex.state = "closed";
    ex.by = step.by;
    ex.closedAt = at;
  };
  switch (step.by) {
    case "pass":
      close();
      deadMovesOn(ex, slice);
      if (slice && head) {
        if (ex.case === "red-check" || ex.case === STORED_TIME_GATE) slice.passed.check = head;
        if (ex.case === "judgment-path") slice.passed.judgment = head;
        if (ex.case === "send-back") slice.passed.review = head;
      }
      if (ex.case === "review-finding") w.landing.codex = "pass";
      break;
    case "retry":
      close();
      deadMovesOn(ex, slice);
      if (slice) {
        slice.reviewSince = at;
        slice.reviewEnds = 0;
      }
      // A wake's fix may stand only in the local topic branch: it is pushed before the step
      // runs again (pushSteps).
      if (ex.case === "land-refused" || ex.case === "review-finding") w.landing.pushCheck = true;
      if (ex.case === "land-refused") {
        w.landing.refusals = 0;
        w.landing.busyRuns = 0;
      }
      if (ex.case === "review-finding") w.landing.codexRuns = 0;
      break;
    case "send-back":
      close();
      if (slice) {
        slice.restartAt = at;
        slice.passed = {};
        slice.reason = step.reason ?? null;
        slice.reviewSince = at;
        slice.reviewEnds = 0;
        // A merged slice (the fallback review at the landing) is reopened: its next hand-off
        // goes through from the start and is merged again.
        if (slice.state === "done" || slice.state === "merged") slice.state = "working";
      }
      break;
    case "drop":
      for (const e of w.exceptions)
        if (e.state === "open" && slice && e.slice === slice.n) {
          e.state = "closed";
          e.by = "drop";
          e.closedAt = at;
        }
      close();
      if (slice) slice.state = "dropped";
      // A slice whose merge already stands in the topic branch (merged, or reopened by a
      // send-back after its merge) can't leave the wave by code: its merge would ship. Code
      // undoes no merge, so the wave is handed back for the merge to be undone by hand.
      if (slice?.mergeSha && !w.backAsked) {
        const why = `slice ${slice.n} was dropped after its merge ${String(slice.mergeSha).slice(0, 7)} into the topic branch: undo the merge by hand`;
        w.backAsked = { why, by: "lander", at };
        return `${ex.id} resolved: drop; ${why}, so the wave is handed back`;
      }
      break;
    case "ask":
      ex.ask = step.ask;
      return `${ex.id} waits on ask ${step.ask}`;
    default:
      throw new Error(`resolve: no way ${JSON.stringify(step.by)}`);
  }
  return `${ex.id} resolved: ${step.by}${step.reason ? ` (${step.reason})` : ""}`;
}
