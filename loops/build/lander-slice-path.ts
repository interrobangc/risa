// One slice's way to its merge (lander-plan.ts): its restart, its check, the judgment paths and the diff
// review. Pure.
import {
  agentLive,
  drained,
  held,
  jobGate,
  raise,
  raisedBefore,
  sessionDead,
  sliceFacts,
} from "./lander-gates.ts";
import { judgmentHits, later } from "./lander-wave.ts";
import type { Facts, Step, Wave } from "./lander-wave.ts";

// ---- one slice ------------------------------------------------------------------

/** The review step for SLICE at HEAD: [] passed, a step, or null to wait. */
export function reviewFor(wave: Wave, slice: any, facts: Facts, head: string) {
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

/** SLICE with no fresh final hand-off: what the watch flagged, a dead session's restart, or nothing yet. */
function unfinished(wave: Wave, slice: any, f: any, facts: Facts): { steps: Step[] } {
  const n = slice.n;
  const none = { steps: [] };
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

/** SLICE's step on its way to its merge: { steps } or { ready: head }. */
export function slicePath(wave: Wave, slice: any, facts: Facts): { steps?: Step[]; ready?: any } {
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
  if (!fresh) return unfinished(wave, slice, f, facts);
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
