// The lander's steps (fix-lander, PRD _The wave record_ and _The steps_), as pure functions:
// nothing here reads a file, a clock or the hub. `nextSteps` is the only code that chooses a
// step; `applyResult` the only code that changes a wave record's content.
//
//   newWave({ project, topic, wave, slices, subject, machine, now })   the record a start writes
//   nextSteps(wave, facts)                  the steps to take now (run twice on the same facts: none twice)
//   applyResult(wave, step, result, now)    the record after STEP ended with RESULT (a new object)
//   judgmentHits(files, prefixes)           the files at or below a paths.judgment prefix
//   writeStatusRows(planText, wave)         the plan with the wave's _Status_ rows written
//
// A step is `{ kind, slice?, key?, ... }`, kind one of KINDS. A job step (JOB_KINDS) is started
// as a job: its handler reports `{ job: <id> }`, and the job's end comes back through the facts
// (`facts.jobs[id]`: `{ state: "live" | "ended" | "lost", exit?, cause?, why? }`, an id not
// there still running). A step with `record: true` is one the runner hands straight to
// `applyResult` with no handler run: a job's end (`ended`), a note, a hand-back asked for.
// Two steps come from commands, never from `nextSteps`: `resolve` (`risa lander resolve`) and
// `hand-back` with `ask` (`risa lander back`).
//
// The facts (each optional unless named):
//   now (ms, needed); row: the topic's row ({ lander }), null when it couldn't be read;
//   judgment: paths.judgment prefixes; codexOut: the Codex mark is set (out of credits);
//   markdownOnly: the wave's diff is Markdown only; mergeHalfDone: a merge stands half done in
//   the topic's worktree; jobs: { [id]: { state, exit, cause, why } };
//   agents: { [id]: { state: "live" | "ended" } } (wakes, review agents; an id not there is live);
//   topicHead: the topic branch's head and origin's, read while a retry's push check is due
//     ({ local, origin, relation: "level" | "ahead" | "behind" | "diverged" | null, why });
//   asks: { [id]: { open, answer } }; drain: the drain's state (draining, limited: no wake or review agent starts);
//   slices: { [n]: { handoff: { final, head, at }, tip, clean, check: { head, pass },
//     review: { head, verdict: "pass" | "send-back", at }, files: [...],
//     session: { live, started, rotating }, watch: { action, since }, limitMark } }.
import {
  CODEX_WAITS,
  ROTATING_GRACE_MS,
  STUCK_MS,
  WAKE_CAP,
  WAKE_TRIES,
  exceptionBrief,
  landRefusal,
} from "./lander-exceptions.ts";

export const KINDS = [
  "check",
  "restart",
  "review",
  "merge",
  "done",
  "raise",
  "wake",
  "pr",
  "codex",
  "recheck",
  "land",
  "after-land",
  "stop",
  "hand-back",
  "force-back",
];
export const JOB_KINDS = ["check", "pr", "codex", "land", "after-land", "hand-back"];
/** The step lines a record keeps. */
export const LINES_KEPT = 200;
const FINAL = ["landed", "back"];

export type Step = { kind: string; slice?: number | null; key?: string; record?: boolean; [k: string]: any };
export type Wave = Record<string, any>;
export type Facts = Record<string, any>;

const ms = (t: any) => (t == null ? null : typeof t === "number" ? t : Date.parse(t));
const iso = (t: number) => new Date(t).toISOString();
/** Whether time A is later than B (no B: yes). */
const later = (a: any, b: any) => b == null || (ms(a) ?? -Infinity) > (ms(b) ?? -Infinity);

/** The record a start writes. SLICES: numbers, or `{ n, id, title }`. */
export function newWave({
  project,
  topic,
  wave,
  slices,
  subject,
  machine,
  now,
}: {
  project: string;
  topic: string;
  wave: number;
  slices: (number | { n: number; id?: string; title?: string })[];
  subject?: string;
  machine: string;
  now: number;
}): Wave {
  const list = slices.map((s) => (typeof s === "number" ? { n: s } : s)).sort((a, b) => a.n - b.n);
  const ids = list.map((s) => s.id).filter(Boolean);
  return {
    v: 1,
    project,
    topic,
    wave,
    startedAt: iso(now),
    machine,
    subject: subject || `fix(${topic}): wave ${wave}${ids.length ? ` (${ids.join(", ")})` : ""}`,
    state: "running",
    slices: list.map((s) => ({
      n: s.n,
      id: s.id ?? null,
      title: s.title ?? null,
      state: "working",
      head: null,
      mergeSha: null,
      restartAt: null,
      deadRestartAt: null,
      limited: false,
      limitedRestarted: false,
      passed: {},
      reviewAgent: null,
      reviewEnds: 0,
      reviewSince: null,
      reason: null,
    })),
    exceptions: [],
    nextException: 1,
    landing: {
      pr: null,
      codex: null,
      codexRuns: 0,
      noReview: false,
      codexRecheck: null,
      refusals: 0,
      busyRuns: 0,
      landed: null,
      pushCheck: false,
    },
    jobs: {},
    wakes: 0,
    backAsked: null,
    stopped: [],
    lines: [],
    lastStepAt: iso(now),
  };
}

/** The files at or below one of PREFIXES (a path equal to a prefix, or under it). */
export function judgmentHits(files: string[], prefixes: string[]) {
  const ps = (prefixes ?? []).map((p) => p.replace(/\/+$/, "")).filter(Boolean);
  return (files ?? []).filter((f) => ps.some((p) => f === p || f.startsWith(`${p}/`)));
}

// ---- reading the facts ----------------------------------------------------------

const jobOf = (facts: Facts, id: string) => facts.jobs?.[id] ?? { state: "live" };
const agentLive = (facts: Facts, id: string | null | undefined) =>
  id != null && (facts.agents?.[id]?.state ?? "live") === "live";
const sliceFacts = (facts: Facts, n: number) => facts.slices?.[n] ?? {};
const openOf = (wave: Wave) => wave.exceptions.filter((e: any) => e.state === "open");
const lastWake = (ex: any) => (ex.wakes.length ? ex.wakes[ex.wakes.length - 1] : null);

/** The live wakes of the wave, not stopped: every wake of every exception, not only its last. */
function liveWakes(wave: Wave, facts: Facts) {
  return wave.exceptions
    .flatMap((ex: any) => ex.wakes)
    .filter((id: any) => id && agentLive(facts, id) && !wave.stopped.includes(id));
}

/** A job's standing; `rec` is set unless none started, the rest once ended. */
type Stand = { status: string; rec?: any; exit?: number; cause?: any; why?: any; head?: any };
type Gate = { start?: true; steps?: Step[]; ended?: Stand };

/**
 * Where the job for KEY stands: none started, live, ended (exit), lost, or ended in 75 (given
 * again, not lost).
 */
function jobStand(wave: Wave, facts: Facts, key: string): Stand {
  const rec = wave.jobs[key];
  if (!rec) return { status: "none" };
  const f = jobOf(facts, rec.id);
  if (f.state === "lost") return { status: "lost", rec };
  if (f.state !== "ended") return { status: "live", rec };
  return {
    status: "ended",
    rec,
    exit: Number(f.exit),
    cause: f.cause ?? null,
    why: f.why ?? null,
    head: f.head ?? rec.head ?? null,
  };
}

/**
 * The generic part of a job step: null when there's none to read (start one), [] while it
 * runs, the step given again (lost once; exit 75 where 75 means "couldn't get the lock"), or
 * `unrecognised` (lost twice; a hand-back's: `force-back`). Else { ended } for the caller.
 */
function jobGate(wave: Wave, facts: Facts, key: string, step: Step, { own75 = false } = {}): Gate {
  const s = jobStand(wave, facts, key);
  if (s.status === "none") return { start: true };
  if (s.status === "live") return { steps: [] };
  if (s.status === "lost") {
    if ((s.rec.lost ?? 0) >= 1)
      return {
        steps: [
          step.kind === "hand-back"
            ? { kind: "force-back", key, slice: null }
            : raise("unrecognised", step.slice ?? null, `the ${step.kind} job was lost twice`, {
                jobKey: key,
              }),
        ],
      };
    return { steps: [{ ...step, key, lost: true }] };
  }
  if (s.exit === 75 && !own75) return { steps: [{ ...step, key, again: true }] };
  return { ended: s };
}

/** A raise step. */
function raise(name: string, slice: number | null, evidence: any, more: Record<string, any> = {}) {
  return { kind: "raise", case: name, slice, evidence, ...more };
}

/**
 * Whether the latest `unrecognised` exception of the wave was followed by no step: only raises,
 * wakes, resolves and stops since it. A second `unrecognised` then is held (no wake) and told to
 * the coordinator (RISA-2556): a model woken again would close it again with nothing moved.
 */
function unrecognisedAgain(wave: Wave) {
  const prev = [...wave.exceptions].reverse().find((e: any) => e.case === "unrecognised");
  if (!prev || prev.state !== "closed") return false;
  const quiet = ["raise", "wake", "resolve", "stop"];
  return !wave.lines.some((l: any) => l.at >= prev.at && !quiet.includes(l.step));
}

/** A held raise: no wake starts for it, and its raise tells the coordinator TELL. */
const held = (wave: Wave, tell: string) => ({
  held: true,
  tell: `the ${wave.topic} lander, wave ${wave.wave}: ${tell}`,
});

/**
 * Whether slice F's session is dead: no live session and not rotating inside the grace. A
 * session not there yet (no record since the wave's start, or only one older than the slice's
 * last restart) gets the grace to appear.
 */
function sessionDead(wave: Wave, slice: any, f: any, now: number) {
  const s = f.session;
  if (s?.live) return false;
  const rotating = ms(s?.rotating);
  if (rotating != null && now - rotating < ROTATING_GRACE_MS) return false;
  const restart = ms(slice.restartAt);
  const before = restart != null && (ms(s?.started) ?? -Infinity) < restart;
  if (s && !before) return true;
  const since = Math.max(ms(wave.startedAt) ?? 0, restart ?? 0);
  return now - since >= ROTATING_GRACE_MS;
}

/** Whether the wave has an exception of NAME on SLICE with KEY, open (or, with any, closed too). */
const raisedBefore = (wave: Wave, name: string, slice: number | null, key: string) =>
  wave.exceptions.some((e: any) => e.case === name && e.slice === slice && e.key === key);

// ---- one slice ------------------------------------------------------------------

/** Whether the drain says draining or limited: no wake or review agent starts. */
const drained = (facts: Facts) => facts.drain === "draining" || facts.drain === "limited";

/** The review step for SLICE at HEAD: [] passed, a step, or null to wait. */
function reviewFor(wave: Wave, slice: any, facts: Facts, head: string) {
  if (slice.passed.review === head) return [];
  const rv = sliceFacts(facts, slice.n).review;
  if (rv && rv.head === head && later(rv.at, slice.reviewSince)) {
    if (rv.verdict === "pass") return [];
    if (rv.verdict === "send-back") {
      const key = `review@${head}@${rv.at ?? ""}`;
      if (raisedBefore(wave, "send-back", slice.n, key)) return null;
      return [raise("send-back", slice.n, { head, findings: rv.findings ?? null }, { key })];
    }
  }
  const agent = slice.reviewAgent;
  if (agent && agent.head === head && !wave.stopped.includes(agent.id)) {
    if (agentLive(facts, agent.id)) return null;
    if (slice.reviewEnds >= 1)
      return raisedBefore(wave, "unrecognised", slice.n, `review@${head}`)
        ? null
        : [
            raise("unrecognised", slice.n, "the review agent ended twice with no verdict", {
              key: `review@${head}`,
            }),
          ];
    if (drained(facts)) return null;
    return [{ kind: "review", slice: slice.n, head, ended: agent.id }];
  }
  // While the drain says draining or limited, no review agent starts (PRD _The wake_).
  if (drained(facts)) return null;
  return [{ kind: "review", slice: slice.n, head }];
}

/** SLICE's step on its way to its merge: { steps } or { ready: head }. */
function slicePath(wave: Wave, slice: any, facts: Facts): { steps?: Step[]; ready?: any } {
  const n = slice.n;
  const f = sliceFacts(facts, n);
  const none = { steps: [] };
  if (f.limitMark) {
    if (slice.limitedRestarted) {
      const key = `limit@${slice.restartAt}`;
      return raisedBefore(wave, "stalled", n, key)
        ? none
        : { steps: [raise("stalled", n, "stopped by a usage limit a second time", { key })] };
    }
    return slice.limited ? none : { steps: [{ kind: "restart", slice: n, record: true, limited: true }] };
  }
  if (slice.limited) return { steps: [{ kind: "restart", slice: n }] };

  const h = f.handoff;
  const fresh = h && h.final && later(h.at, slice.restartAt) && later(h.at, f.session?.started);
  if (!fresh) {
    const dead = sessionDead(wave, slice, f, facts.now);
    // A watch restart on a slice with no live session (a lost hand-off, `handoff-missing`,
    // included) takes the dead slice's way below: code restarts it once it reads dead (a
    // restarted one gets its grace first), no model is woken for it (RISA-2556).
    if (f.watch?.action && !(f.watch.action === "restart" && !f.session?.live)) {
      const key = `${f.watch.action}@${f.watch.since ?? ""}`;
      if (raisedBefore(wave, "stalled", n, key)) return none;
      return { steps: [raise("stalled", n, `the watch: ${f.watch.action}`, { key })] };
    }
    if (!dead) return none;
    // While the drain says draining or limited it ends headless slices on purpose and nothing
    // opens a claude: no restart, and a slice it ended isn't counted dead (its code restart
    // is given back); once the drain lifts the rule below applies.
    if (drained(facts))
      return slice.deadRestartAt
        ? { steps: [{ kind: "restart", slice: n, record: true, drained: true }] }
        : none;
    // A dead slice (no live session, no final hand-off) is restarted once by code (RISA-2556);
    // dead again after that, it is held and the coordinator told: no model is woken for it.
    if (!slice.deadRestartAt) return { steps: [{ kind: "restart", slice: n, dead: true }] };
    const key = `dead@${slice.deadRestartAt}`;
    if (raisedBefore(wave, "stalled", n, key)) return none;
    const why = `slice ${n} has no live session and no final hand-off again after the lander restarted it`;
    return { steps: [raise("stalled", n, why, { key, ...held(wave, why) })] };
  }
  const head = h.head;
  if (f.tip != null && head !== f.tip) {
    const key = `tip@${h.at}`;
    return raisedBefore(wave, "unrecognised", n, key)
      ? none
      : {
          steps: [
            raise("unrecognised", n, `the hand-off's head ${head} isn't the branch tip ${f.tip}`, { key }),
          ],
        };
  }
  if (f.clean === false) {
    const key = `dirty@${h.at}`;
    return raisedBefore(wave, "unrecognised", n, key)
      ? none
      : { steps: [raise("unrecognised", n, "the slice's worktree isn't clean", { key })] };
  }

  const checked = slice.passed.check === head || (f.check?.head === head && f.check?.pass === true);
  if (!checked) {
    const key = `check:${n}`;
    const step = { kind: "check", slice: n, head, key };
    const g = jobGate(wave, facts, key, step);
    if (g.start) return { steps: [step] };
    if (g.steps) return { steps: g.steps };
    const { exit, rec } = g.ended!;
    // The head the check ran on, not the newest hand-off's: a pass on the raise passes that head.
    const ran = rec.head ?? head;
    if (exit === 0) return { steps: [{ ...step, head: ran, record: true, ended: { exit } }] };
    return { steps: [raise("red-check", n, { exit, head: ran }, { jobKey: key })] };
  }

  const hits = judgmentHits(f.files ?? [], facts.judgment ?? []);
  if (hits.length && slice.passed.judgment !== head)
    return { steps: [raise("judgment-path", n, { paths: hits, head }, { key: `judgment@${head}` })] };

  if (facts.codexOut) {
    const r = reviewFor(wave, slice, facts, head);
    if (r === null) return none;
    if (r.length) return { steps: r };
  }
  return { ready: head };
}

// ---- the exceptions ---------------------------------------------------------------

/** A case no longer raised, still read in a stored wave: passed by code (RISA-2954). */
const STORED_TIME_GATE = "time-gate";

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

// ---- the wave's landing -------------------------------------------------------------

/** The steps of the landing, once every slice is merged or dropped. */
function landingSteps(wave: Wave, facts: Facts) {
  const L = wave.landing;
  if (!L.pr) {
    const step = { kind: "pr", slice: null, subject: wave.subject };
    const g = jobGate(wave, facts, "pr", step);
    if (g.start) return [{ ...step, key: "pr" }];
    if (g.steps) return g.steps;
    const ended = g.ended!;
    return ended.exit === 0
      ? [{ ...step, key: "pr", record: true, ended: { exit: 0 } }]
      : [raise("unrecognised", null, `risa pr ended with exit ${ended.exit}`, { jobKey: "pr" })];
  }
  if (L.pushCheck && !L.landed) return pushSteps(wave, facts);
  if (!facts.markdownOnly && !L.noReview && !L.codex) {
    const step = { kind: "codex", slice: null };
    const g = jobGate(wave, facts, "codex", step, { own75: true });
    if (g.start) return [{ ...step, key: "codex" }];
    if (g.steps) return g.steps;
    const ended = g.ended!;
    const exit = ended.exit;
    if (exit === 0) return [{ ...step, key: "codex", record: true, ended: { exit } }];
    // The head Codex reviewed: a pass stands only on it (RISA-2234, dispatch/lander-wake.ts resolveCmd).
    if (exit === 1)
      return [
        raise(
          "review-finding",
          null,
          { why: ended.why },
          { jobKey: "codex", head: ended.head ?? facts.topicHead?.origin ?? null },
        ),
      ];
    if (exit === 4) return [{ ...step, key: "codex", record: true, ended: { exit } }];
    if (exit === 2 || exit === 75)
      return L.codexRuns < CODEX_WAITS
        ? [{ ...step, key: "codex", again: true }]
        : [
            raise("unrecognised", null, `Codex gave no verdict after ${CODEX_WAITS} waits`, {
              jobKey: "codex",
            }),
          ];
    return [raise("unrecognised", null, `risa review ended with exit ${exit}`, { jobKey: "codex" })];
  }
  if (L.noReview) {
    const reviews: Step[] = [];
    let waiting = false;
    for (const s of wave.slices.filter((s: any) => s.state === "done")) {
      const r = reviewFor(wave, s, facts, s.head);
      if (r === null) waiting = true;
      else reviews.push(...r);
    }
    if (reviews.length || waiting) return reviews;
  }
  // Codex out of credits: with no code go for the tip, `land --no-review` can only refuse
  // code-review, so the plan raises that refusal itself, once per tip, and starts no job (RISA-2525).
  // First it asks Codex again, once per tip: a clean verdict since lands with no --no-review (RISA-3943).
  const go = facts.codeGo;
  if (!L.landed && L.noReview && go && !go.ok && !wave.jobs.land) {
    if ((L.codexRecheck ?? null) !== go.tip)
      return [{ kind: "recheck", slice: null, tip: go.tip, record: true }];
    const key = `code-review@${go.tip}`;
    if (raisedBefore(wave, "land-refused", null, key)) return [];
    return [raise("land-refused", null, { cause: "code-review", exit: 1, why: go.line }, { key })];
  }
  if (!L.landed) {
    const step = { kind: "land", slice: null, subject: wave.subject, noReview: L.noReview };
    const g = jobGate(wave, facts, "land", step, { own75: true });
    if (g.start) return [{ ...step, key: "land" }];
    if (g.steps) return g.steps;
    const { exit, cause, why } = g.ended!;
    if (exit === 0) return [{ ...step, key: "land", record: true, ended: { exit } }];
    const tries = exit === 75 ? L.busyRuns + 1 : L.refusals + 1;
    const refusal = { cause, exit, why };
    return landRefusal({ cause, exit: exit!, tries }) === "again"
      ? [{ ...step, key: "land", again: true, refusal }]
      : [raise("land-refused", null, refusal, { jobKey: "land" })];
  }
  return afterLand(wave, facts);
}

/**
 * A retry's push check (RISA-2233): a review-finding or land-refused retry resumes only once
 * the topic branch on origin is the local one. Level: nothing to push. Local ahead: `risa pr`
 * runs again as the `pr` job (its push, fast-forward only, never forced). Behind or diverged:
 * `unrecognised`, naming both heads, and nothing pushed.
 */
function pushSteps(wave: Wave, facts: Facts) {
  const step = { kind: "pr", slice: null, subject: wave.subject, push: true };
  if (wave.jobs.pr) {
    const g = jobGate(wave, facts, "pr", step);
    if (g.steps) return g.steps;
    if (g.ended?.exit === 0) return [{ ...step, key: "pr", record: true, ended: { exit: 0 } }];
    return [
      raise("unrecognised", null, `risa pr (the push before a retry) ended with exit ${g.ended?.exit}`, {
        jobKey: "pr",
      }),
    ];
  }
  const h = facts.topicHead;
  const short = (x: any) => (x ? String(x).slice(0, 7) : "none");
  if (h?.relation === "level") return [{ ...step, key: "pr", record: true, level: true }];
  if (h?.relation === "ahead") return [{ ...step, key: "pr" }];
  if (h?.relation === "behind" || h?.relation === "diverged")
    return [
      raise(
        "unrecognised",
        null,
        `the topic branch is ${h.relation === "behind" ? "behind" : "diverged from"} origin's: local ${short(h.local)}, origin ${short(h.origin)}; it is never pushed forced: settle the branch, then retry`,
      ),
    ];
  return [
    raise(
      "unrecognised",
      null,
      `couldn't compare the topic branch with origin's before a retry (local ${short(h?.local)}, origin ${short(h?.origin)}): ${h?.why ?? "no heads read"}`,
    ),
  ];
}

/** The work after a landing, as a job. */
function afterLand(wave: Wave, facts: Facts, more = {}) {
  const step = { kind: "after-land", slice: null, ...more };
  const g = jobGate(wave, facts, "after-land", step);
  if (g.start) return [{ ...step, key: "after-land" }];
  if (g.steps) return g.steps;
  const ended = g.ended!;
  return ended.exit === 0
    ? [{ ...step, key: "after-land", record: true, ended: { exit: 0 } }]
    : [
        raise("unrecognised", null, `the work after the landing ended with exit ${ended.exit}`, {
          jobKey: "after-land",
        }),
      ];
}

// ---- a hand-back asked for -----------------------------------------------------------

const AFTER_LAND_BACK = "after-land@back";

function backSteps(wave: Wave, facts: Facts) {
  const live: { kind: string; id: string; slice: number | null }[] = [];
  for (const ex of wave.exceptions)
    for (const id of ex.wakes)
      if (id && agentLive(facts, id) && !wave.stopped.includes(id))
        live.push({ kind: "wake", id, slice: ex.slice });
  for (const s of wave.slices) {
    const id = s.reviewAgent?.id;
    if (id && agentLive(facts, id) && !wave.stopped.includes(id))
      live.push({ kind: "review", id, slice: s.n });
  }
  for (const [key, rec] of Object.entries(wave.jobs as Record<string, any>)) {
    if (!(key.startsWith("check:") || key === "codex")) continue;
    if (jobStand(wave, facts, key).status === "live" && !wave.stopped.includes(rec.id))
      live.push({ kind: key === "codex" ? "codex" : "check", id: rec.id, slice: rec.slice ?? null });
  }
  const steps: Step[] = live.length
    ? [{ kind: "stop", slice: null, ids: live.map((l) => l.id), what: live }]
    : [];
  const land = jobStand(wave, facts, "land");
  if (wave.landing.landed || (land.status === "ended" && land.exit === 0)) {
    // The work after the landing failed once already and a hand-back was asked again: code
    // can't finish it, so the wave goes back, not round again.
    if (wave.exceptions.some((e: any) => e.state === "open" && e.key === AFTER_LAND_BACK))
      return [
        ...steps,
        { kind: "force-back", key: "hand-back", slice: null, why: "the work after the landing failed" },
      ];
    // Its raise drops the request (the wave landed), so the exception path takes it.
    const after = afterLand(wave, facts, { dropBack: true }).map((s) =>
      s.kind === "raise" ? { ...s, key: AFTER_LAND_BACK } : s,
    );
    return [...steps, ...after];
  }
  if (land.status === "live" || live.length) return steps;
  const step = { kind: "hand-back", slice: null, why: wave.backAsked.why };
  const g = jobGate(wave, facts, "hand-back", step);
  if (g.start) return [{ ...step, key: "hand-back" }];
  if (g.steps) return g.steps;
  const ended = g.ended!;
  return ended.exit === 0
    ? [{ ...step, key: "hand-back", record: true, ended: { exit: 0 } }]
    : [{ kind: "force-back", key: "hand-back", slice: null, exit: ended.exit }];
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
        subject: `fix(${wave.topic}): ${slice.title ?? `slice ${slice.n}`} (slice ${slice.n}${slice.id ? `, ${slice.id}` : ""})`,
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

// ---- the results --------------------------------------------------------------------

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
  let said: string = r.job ? `job ${r.job}` : "done";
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

  switch (step.kind) {
    case "check":
      if (step.ended) {
        delete w.jobs[step.key!];
        slice.passed.check = step.head;
        said = "passed";
      } else startJob();
      break;
    case "restart":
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
      break;
    case "review":
      if (step.ended) slice.reviewEnds += 1;
      else if (slice.reviewAgent?.head !== step.head) slice.reviewEnds = 0;
      slice.reviewAgent = { id: r.agent, head: step.head };
      said = `review agent ${r.agent}`;
      break;
    case "merge":
      line.merge = step.id ?? r.id ?? r.begun;
      if (r.begun) said = "begun";
      else if (step.abort || r.aborted) said = "aborted";
      else if (r.conflict) {
        open(
          w,
          { case: "conflict", slice: step.slice, evidence: { files: r.conflict }, head: step.head },
          at,
        );
        said = "conflict";
      } else {
        slice.state = "merged";
        slice.head = step.head;
        slice.mergeSha = r.sha;
        said = `merged ${r.sha}`;
      }
      if (r.begun) line.merge = r.begun;
      break;
    case "done":
      slice.state = "done";
      break;
    case "raise": {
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
      said = `${step.case} ${ex.id}${ex.held ? "; held: the coordinator told" : ""}`;
      if (step.key === AFTER_LAND_BACK && w.backAsked) {
        w.backAsked = null;
        said += "; the wave landed: the hand-back asked for is dropped";
      }
      break;
    }
    case "wake": {
      const ex = w.exceptions.find((e: any) => e.id === step.exception);
      if (step.answered) {
        ex.ask = null;
        ex.tries = 0;
      }
      ex.wakes.push(r.agent);
      ex.tries += 1;
      w.wakes += 1;
      said = `wake ${r.agent} for ${ex.id}`;
      break;
    }
    case "pr":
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
      break;
    case "codex":
      if (step.ended) {
        delete w.jobs.codex;
        if (step.ended.exit === 4) {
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
      break;
    case "recheck":
      // Codex is asked again for this tip: the gate above starts its job (RISA-3943).
      w.landing.codexRecheck = step.tip;
      w.landing.noReview = false;
      w.landing.codex = null;
      w.landing.codexRuns = 0;
      delete w.jobs.codex;
      said = `ask Codex again for ${String(step.tip).slice(0, 12)}`;
      break;
    case "land":
      if (step.ended) {
        delete w.jobs.land;
        w.landing.landed = r.sha ?? true;
        said = "landed";
      } else {
        if (step.refusal) {
          if (step.refusal.exit === 75) w.landing.busyRuns += 1;
          else w.landing.refusals += 1;
          said = `refused (${step.refusal.cause ?? `exit ${step.refusal.exit}`}): again, job ${r.job}`;
        }
        startJob();
      }
      break;
    case "after-land":
      if (step.ended) {
        delete w.jobs["after-land"];
        w.state = "landed";
        closeAtEnd(w, at);
        if (step.dropBack || w.backAsked) {
          w.backAsked = null;
          said = "landed; the hand-back asked for is dropped";
        } else said = "landed";
      } else startJob();
      break;
    case "stop":
      w.stopped.push(...(step.ids ?? []));
      said = `stopped ${(step.ids ?? []).join(", ")}`;
      break;
    case "hand-back":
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
      break;
    case "force-back":
      delete w.jobs["hand-back"];
      w.state = "back";
      w.backAsked = null;
      closeAtEnd(w, at);
      said = `back: ${step.why ?? "the hand-back's job was lost twice"}; Status not written`;
      break;
    case "resolve":
      said = resolve(w, step, at);
      break;
    default:
      throw new Error(`applyResult: no step kind ${JSON.stringify(step.kind)}`);
  }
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

// ---- the plan's Status --------------------------------------------------------------

/** A slice's state as the plan's _Status_ table says it. */
export function statusWord(wave: Wave, s: any) {
  if (s.state === "done" || s.state === "merged") return wave.state === "landed" ? "landed" : "merged";
  if (s.state === "dropped") return "dropped";
  return wave.state === "back" ? "handed back" : s.state;
}

/**
 * PLANTEXT with the wave's rows in its _Status_ table given their state and merge SHA; every
 * other row and paragraph untouched.
 */
export function writeStatusRows(planText: string, wave: Wave): string {
  const lines = planText.split("\n");
  const start = lines.findIndex((l) => /^##\s+Status\s*$/.test(l));
  if (start < 0) return planText;
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  const cells = (l: string) =>
    l
      .replace(/^\s*\|/, "")
      .replace(/\|\s*$/, "")
      .split("|");
  let cols = null;
  for (let i = start + 1; i < end; i++) {
    const l = lines[i];
    if (!/^\s*\|/.test(l)) {
      cols = null;
      continue;
    }
    const cs = cells(l);
    if (!cols) {
      const names = cs.map((c) => c.trim().toLowerCase());
      if (names[0] !== "slice") continue;
      cols = {
        state: names.findIndex((c) => c === "state"),
        merge: names.findIndex((c) => c.startsWith("merge")),
      };
      continue;
    }
    const n = Number(cs[0].trim());
    const s = wave.slices.find((x: any) => x.n === n);
    if (!s || !Number.isInteger(n)) continue;
    const put = (k: number, text: string) => {
      if (k < 0) return;
      const width = cs[k].length - 2;
      cs[k] = ` ${text.padEnd(Math.max(width, 0))} `;
    };
    put(cols.state, statusWord(wave, s));
    put(cols.merge, s.mergeSha ? `\`${String(s.mergeSha).slice(0, 7)}\`` : "—");
    lines[i] = `|${cs.join("|")}|`;
  }
  return lines.join("\n");
}
