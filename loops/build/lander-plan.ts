// The lander's steps (fix-lander, PRD _The wave record_ and _The steps_), as pure functions:
// nothing here reads a file, a clock or the hub. `nextSteps` is the only code that chooses a
// step; `applyResult` the only code that changes a wave record's content.
// By subject: lander-wave.ts (the record and its kinds), lander-gates.ts (a job's standing, a raise),
// lander-slice-path.ts (one slice), lander-landing-steps.ts (the landing and a hand-back),
// lander-apply.ts (applyResult); this module keeps nextSteps and passes their names on.
//
//   newWave({ project, topic, wave, slices, subject, machine, now })   the record a start writes
//   nextSteps(wave, facts)                  the steps to take now (run twice on the same facts: none twice)
//   applyResult(wave, step, result, now)    the record after STEP ended with RESULT (a new object)
//   judgmentHits(files, prefixes)           the files at or below a paths.judgment prefix
//   writeStatusRows(planText, wave)         the plan with the wave's _Status_ rows written
//
// A step is `{ kind, slice?, key?, ... }`, kind one of KINDS. A job step (JOB_KINDS) is started
// as a job: its handler reports `{ job: <id> }`, and the job's end comes back through the facts
// (`facts.jobs[id]`: `{ state: "live" | "ended" | "lost", exit?, outcome?, cause?, why? }`, an id
// not there still running; an ended `land` or `codex` job carries `outcome`, what landing's door
// says it came to, and the plan decides on its state, never on the exit). A step with `record: true` is one the runner hands straight to
// `applyResult` with no handler run: a job's end (`ended`), a note, a hand-back asked for.
// Two steps come from commands, never from `nextSteps`: `resolve` (`risa lander resolve`) and
// `hand-back` with `ask` (`risa lander back`).
//
// The facts (each optional unless named):
//   now (ms, needed); row: the topic's row ({ lander }), null when it couldn't be read;
//   judgment: paths.judgment prefixes; codexOut: the Codex mark is set (out of credits);
//   markdownOnly: the wave's diff is ordinary docs only (landing's ordinaryDocs); mergeHalfDone: a merge stands half done in
//   the topic's worktree; jobs: { [id]: { state, exit, outcome, cause, why } };
//   agents: { [id]: { state: "live" | "ended" } } (wakes, review agents; an id not there is live);
//   topicHead: the topic branch's head and origin's, read while a retry's push check is due
//     ({ local, origin, relation: "level" | "ahead" | "behind" | "diverged" | null, why });
//   asks: { [id]: { open, answer } }; drain: the drain's state (draining, limited: no wake or review agent starts);
//   slices: { [n]: { handoff: { final, head, at }, tip, clean, check: { head, pass },
//     review: { head, verdict: "pass" | "send-back", at }, files: [...],
//     session: { live, started, rotating }, watch: { action, since }, limitMark } }.
import { sliceMark } from "../shared/slice-subjects.ts";
import { STORED_TIME_GATE } from "./lander-apply.ts";
import { STUCK_MS, WAKE_CAP, WAKE_TRIES, exceptionBrief } from "./lander-exceptions.ts";
import {
  agentLive,
  drained,
  held,
  jobStand,
  lastWake,
  liveWakes,
  openOf,
  raise,
  raisedBefore,
  sliceFacts,
  unrecognisedAgain,
} from "./lander-gates.ts";
import { backSteps, landingSteps } from "./lander-landing-steps.ts";
import { slicePath } from "./lander-slice-path.ts";
import { FINAL, ms } from "./lander-wave.ts";
import type { Facts, Step, Wave } from "./lander-wave.ts";

export { applyResult, closeEntry } from "./lander-apply.ts";
export {
  JOB_KINDS,
  KINDS,
  LINES_KEPT,
  judgmentHits,
  newWave,
  statusWord,
  writeStatusRows,
} from "./lander-wave.ts";
export type { Facts, Step, Wave } from "./lander-wave.ts";

// ---- the exceptions ---------------------------------------------------------------

/** The steps for the open exceptions: a wake each with none live, or a hand-back asked for. */
function exceptionSteps(wave: Wave, facts: Facts) {
  const steps: Step[] = [];
  let wakes = wave.wakes;
  for (const ex of openOf(wave)) {
    // A time-gate exception from before a time breach stopped failing a check (RISA-2910) is
    // passed by code, no wake: none is raised now (RISA-2954).
    if (ex.case === STORED_TIME_GATE) {
      steps.push({ kind: "resolve", record: true, exception: ex.id, slice: ex.slice, by: "pass" });
      continue;
    }
    let answered = null;
    if (ex.ask) {
      const ask = facts.asks?.[ex.ask];
      if (!ask || ask.open !== false) continue;
      answered = ex.ask;
    }
    // A held exception wakes no model: a person resolves it (RISA-2556).
    if (ex.held) continue;
    const last = lastWake(ex);
    if (!answered && last && agentLive(facts, last) && !wave.stopped.includes(last)) continue;
    if ((!answered && ex.tries >= WAKE_TRIES) || wakes >= WAKE_CAP) {
      const why =
        wakes >= WAKE_CAP
          ? `a ${WAKE_CAP + 1}th wake in one wave (${ex.case})`
          : `a wake ended twice without resolving ${ex.id} (${ex.case})`;
      return [{ kind: "hand-back", record: true, ask: why, by: "lander" }];
    }
    // While the drain says draining or limited no wake starts; the exception stays open.
    if (drained(facts)) continue;
    wakes++;
    steps.push({
      kind: "wake",
      exception: ex.id,
      case: ex.case,
      slice: ex.slice,
      brief: exceptionBrief(ex.case),
      ...(answered ? { answered, answer: facts.asks[answered].answer ?? null } : {}),
    });
  }
  return steps;
}

// ---- the steps --------------------------------------------------------------------

/** The steps to take now, in order. */
export function nextSteps(wave: Wave, facts: Facts): Step[] {
  if (FINAL.includes(wave.state)) return [];
  if (facts.row == null) return [];
  if (wave.backAsked) return backSteps(wave, facts);
  if (facts.row.lander === false)
    return [{ kind: "hand-back", record: true, ask: "the topic's row lost the lander flag", by: "lander" }];

  const wakeLive = liveWakes(wave, facts).length > 0;
  const begun = openMerge(wave);
  if (facts.mergeHalfDone && begun && !wakeLive)
    return [{ kind: "merge", slice: begun.slice, abort: true, id: begun.id }];

  const steps: Step[] = [];
  const merges: Step[] = [];
  const open = openOf(wave);
  for (const slice of wave.slices) {
    if (slice.state === "dropped" || slice.state === "done") continue;
    if (slice.state === "merged") {
      steps.push({ kind: "done", slice: slice.n, id: slice.id, sha: slice.mergeSha });
      continue;
    }
    if (open.some((e: any) => e.slice === slice.n)) continue;
    const p = slicePath(wave, slice, facts);
    if (p.steps) steps.push(...p.steps);
    else if (p.ready && !wakeLive)
      merges.push({
        kind: "merge",
        slice: slice.n,
        head: p.ready,
        subject: `fix(${wave.topic}): ${slice.title ?? `slice ${slice.n}`} ${sliceMark(slice.n, slice.id ? [slice.id] : [])}`,
      });
  }
  steps.push(...merges);
  const ex = exceptionSteps(wave, facts);
  if (ex.some((s) => s.kind === "hand-back")) return ex;
  steps.push(...ex);

  const settled = wave.slices.every((s: any) => s.state === "done" || s.state === "dropped");
  const merged = wave.slices.some((s: any) => s.state === "done");
  if (settled && merged && open.length === 0) steps.push(...landingSteps(wave, facts));
  // Every slice dropped: nothing to land, so the wave goes back to the orchestrator.
  if (settled && !merged && open.length === 0)
    return [
      ...steps,
      {
        kind: "hand-back",
        record: true,
        ask: "every slice of the wave was dropped: nothing to land",
        by: "lander",
      },
    ];

  if (steps.length === 0 && stuck(wave, facts)) {
    const key = `stuck@${wave.lastStepAt}`;
    if (!raisedBefore(wave, "unrecognised", null, key))
      steps.push(raise("unrecognised", null, "no step for two hours with nothing running", { key }));
  }
  // An `unrecognised` raised again with no step since the last one is held, the coordinator told.
  if (unrecognisedAgain(wave))
    return steps.map((s) =>
      s.kind === "raise" && s.case === "unrecognised" && !s.held
        ? {
            ...s,
            ...held(
              wave,
              `unrecognised raised again with no step since the last one (${typeof s.evidence === "string" ? s.evidence : JSON.stringify(s.evidence)})`,
            ),
          }
        : s,
    );
  return steps;
}

/** Whether the wave has had no step for STUCK_MS with nothing running, no ask open and no slice limited. */
function stuck(wave: Wave, facts: Facts) {
  if (facts.now - (ms(wave.lastStepAt) ?? facts.now) < STUCK_MS) return false;
  // A wave waiting through a drain (no wake or review agent starts) isn't stuck.
  if (drained(facts)) return false;
  // A held exception waits for a person: the wave isn't raised again meanwhile.
  if (openOf(wave).some((e: any) => e.held)) return false;
  const working = wave.slices.filter((s: any) => !["done", "dropped"].includes(s.state));
  if (working.some((s: any) => sliceFacts(facts, s.n).session?.live)) return false;
  if (working.some((s: any) => s.limited || sliceFacts(facts, s.n).limitMark)) return false;
  if (Object.keys(wave.jobs).some((k) => jobStand(wave, facts, k).status === "live")) return false;
  if (liveWakes(wave, facts).length) return false;
  if (wave.slices.some((s: any) => s.reviewAgent && agentLive(facts, s.reviewAgent.id))) return false;
  if (openOf(wave).some((e: any) => e.ask && facts.asks?.[e.ask]?.open !== false)) return false;
  if (Object.values(facts.asks ?? {}).some((a: any) => a?.open)) return false;
  return true;
}

/** The newest merge-begun line with no result line, or null: the lander's own half-done merge. */
export function openMerge(wave: Wave) {
  const ended = new Set(
    wave.lines.filter((l: any) => l.merge && l.result !== "begun").map((l: any) => l.merge),
  );
  const begun = wave.lines.filter((l: any) => l.merge && l.result === "begun" && !ended.has(l.merge));
  return begun.length ? { id: begun[begun.length - 1].merge, slice: begun[begun.length - 1].slice } : null;
}
