// The steps of a wave's landing, once every slice is merged or dropped, and of a hand-back asked for
// (lander-plan.ts): the PR, Codex, the landing, the work after it. Pure.
import { CODEX_WAITS, landRefusal } from "./lander-exceptions.ts";
import { agentLive, jobGate, jobStand, raise, raisedBefore, stateOf } from "./lander-gates.ts";
import { reviewFor } from "./lander-slice-path.ts";
import type { Facts, Step, Wave } from "./lander-wave.ts";

// ---- the wave's landing -------------------------------------------------------------

/** Codex's review of the wave's PR: its job, then what landing's door said it came to. */
function codexSteps(wave: Wave, facts: Facts): Step[] {
  const L = wave.landing;
  const step = { kind: "codex", slice: null };
  const g = jobGate(wave, facts, "codex", step, { own75: true });
  if (g.start) return [{ ...step, key: "codex" }];
  if (g.steps) return g.steps;
  const ended = g.ended!;
  const exit = ended.exit;
  const state = stateOf(ended, "codex");
  if (state === "clean") return [{ ...step, key: "codex", record: true, ended: { exit } }];
  // The head Codex reviewed: a pass stands only on it (RISA-2234, build/lander-wake.ts resolveCmd).
  if (state === "findings")
    return [
      raise(
        "review-finding",
        null,
        { why: ended.why },
        { jobKey: "codex", head: ended.head ?? facts.topicHead?.origin ?? null },
      ),
    ];
  if (state === "off") return [{ ...step, key: "codex", record: true, ended: { exit, off: true } }];
  if (state === "waiting")
    return L.codexRuns < CODEX_WAITS
      ? [{ ...step, key: "codex", again: true }]
      : [
          raise("unrecognised", null, `Codex gave no verdict after ${CODEX_WAITS} waits`, {
            jobKey: "codex",
          }),
        ];
  return [raise("unrecognised", null, `risa review ended with exit ${exit}`, { jobKey: "codex" })];
}

/** The steps of the landing, once every slice is merged or dropped. */
export function landingSteps(wave: Wave, facts: Facts) {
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
  if (!facts.markdownOnly && !L.noReview && !L.codex) return codexSteps(wave, facts);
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
    const state = stateOf(g.ended!, "land");
    if (state === "landed") return [{ ...step, key: "land", record: true, ended: { exit } }];
    const busy = state === "busy";
    const tries = busy ? L.busyRuns + 1 : L.refusals + 1;
    const refusal = { cause, exit, why };
    return landRefusal({ state, cause, tries }) === "again"
      ? [{ ...step, key: "land", again: true, refusal, busy }]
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

export const AFTER_LAND_BACK = "after-land@back";

export function backSteps(wave: Wave, facts: Facts) {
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
  if (wave.landing.landed || (land.status === "ended" && stateOf(land, "land") === "landed")) {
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
