// The watch's decision (RISA-5043): each slice's state and the orchestrator's next action, from plain
// values. Pure: it reads no record, mailbox, job, log or file.
//
// States: ok, slow (past the slowest usual slice), quiet (no tool call for the quiet limit), no-progress
// (calls, but no commit or tracked or unignored change for the no-progress limit), stopped (its stop
// recorded), unknown (no heartbeat names the worktree), handoff-missing (watch-facts.ts).
// Actions: none, handoff, nudge, restart, skeptic.
//
// A slice's action is the first of these that says something:
//   1. A final hand-off to read (raisedHandoff), before any other, whatever its _Status_ says.
//   2. A message a handed-off headless slice hasn't read (unreadMail): an idle one is nudged, one whose
//      session is gone is restarted, each once a message.
//   3. Done: a re-sent hand-off, a row that says so, its branch or its tip merged. Idle by design.
//   4. A lost hand-off: a restart, then the skeptic. A stopped, ok or unknown one is only shown.
//   5. A stall (stalled): quiet gets a nudge; still quiet the restart limit after an unreplied nudge, a
//      restart, unless the tree is dirty, a migration changed, a merge is under way or it is a second
//      stall: then the skeptic. No progress goes to the skeptic, slow gets one nudge. An open ask or a
//      `left` mark before its time holds all of it; an answered ask, a `left` mark past its time or a
//      restart whose stop isn't confirmed goes to the skeptic.
// Then two or more quiet at once are one finding, and none of them is acted on (allQuiet).
import { shorten } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { isFinal } from "./handoff.ts";
import { statusDone } from "./watch-facts.ts";
import type { watchFacts } from "./watch-facts.ts";
import { ago, iso, MIN, ms } from "./watch-settings.ts";
import type { settingsFrom } from "./watch-settings.ts";

type Facts = ReturnType<typeof watchFacts>;
type Slice = Facts["workers"][number];
type Mark = { mark: string; at: string; until?: string | null; ask?: string | null };
type Usual = { samples: number; slowestSeconds: number | null } | null;

export type DecideInput = {
  now: number;
  workers: Slice[];
  orchestrator: Facts["orchestrator"];
  marks: Record<string, Mark[]>;
  usual: Usual;
  settings: ReturnType<typeof settingsFrom>;
  clockFrom?: number | null;
  /** Whether an `asked` mark's ask still awaits an answer (default: yes). */
  askOpen?: (id: string) => boolean;
  raised?: string[];
  /** Each slice's hand-off `at` last raised. */
  handoffsRaised?: Record<string, string>;
  /** Each slice's hand-off `at` a --wait raised and no `--handoff` read since (RISA-3316). */
  handoffsUnread?: Record<string, string>;
};

/** What a slice is seen to be; `hung`: quiet behind a background command that does nothing. */
type State = { state: string; since: number | null; reason: string; hung?: boolean };
/** What to do about it, and why. */
type Act = { action: string; why?: string; handoffAt?: string; raisedUnread?: boolean };

/** This reading's time and limits, its clocks reset by a sleep. */
type Clock = ReturnType<typeof clockOf>;
function clockOf({ now, clockFrom = null, settings }: DecideInput) {
  return {
    now,
    settings,
    restartMs: settings.restartMin * MIN,
    quietMs: settings.quietMin * MIN,
    /** The later of T and the reset; with no T, the reset. */
    since: (t: string | null | undefined) => {
      const n = ms(t);
      if (n === null) return clockFrom;
      return clockFrom === null ? n : Math.max(n, clockFrom);
    },
    isQuiet: (last: number | null) => last !== null && now - last >= settings.quietMin * MIN,
    /** How long ago mark M was set. */
    age: (m: Mark) => now - (ms(m.at) ?? now),
  };
}

const none = (why = ""): Act => ({ action: "none", why });
const skeptic = (why = ""): Act => ({ action: "skeptic", why });

/** A mark's time; one that can't be read is the oldest. */
const at = (m: Mark) => ms(m.at) ?? 0;
const byTime = (marks: Mark[]) => [...marks].sort((a, b) => at(a) - at(b));

/** What W runs or waits on: its commands, its job, and its leases. */
const busyWith = (w: Slice) => [...w.running, ...w.leases.map((l) => `a ${l} lease`)];

/** The state W is in. */
function stateOf(w: Slice, usual: Usual, c: Clock): State {
  const { now, settings } = c;
  const ok = (reason: string): State => ({ state: "ok", since: null, reason });
  if (w.rotating) return ok("rotating into a fresh session");
  if (w.handoffMissing)
    return {
      state: "handoff-missing",
      since: null,
      reason: w.handoffMissing.checked
        ? `handoff missing: its check passed on ${String(w.handoffMissing.head).slice(0, 7)}, no hand-off of it, and its session is gone`
        : "handoff missing: its headless session ended with no hand-off",
    };
  if (w.unknown) return { state: "unknown", since: null, reason: "no heartbeat names it" };
  const last = c.since(w.lastActivityAt);
  if (w.stopped)
    return {
      state: "stopped",
      since: last,
      reason: w.ended ? "its headless session has ended" : "its stop is recorded",
    };
  // A wait it declared (RISA-1708): a known wait, ahead of the busy and no-progress rules.
  if (w.wait) return ok(`waiting on wait ${w.wait.id} (${w.wait.condition})`);

  const progress = Math.max(c.since(w.lastProgressAt) ?? 0, ms(w.firstAt) ?? 0) || null;
  const stuckFor = progress === null ? -Infinity : now - progress;
  const [busy] = busyWith(w);
  if (busy !== undefined) {
    const command = shorten(busy, 80);
    const idleSince = w.idleSince ? c.since(w.idleSince) : null;
    // A background command that does nothing (RISA-4641): likely waiting on stdin.
    if (c.isQuiet(idleSince))
      return {
        state: "quiet",
        since: idleSince,
        reason: `its turn has ended and ${command} has used almost no processor time for ${ago(now - (idleSince ?? now))}`,
        hung: true,
      };
    // A live child past the busy limit with no commit or change: likely a hung run.
    if (stuckFor >= settings.busyStaleMin * MIN)
      return {
        state: "no-progress",
        since: progress,
        reason: `running ${command}, but no commit or change for ${ago(stuckFor)}`,
      };
    return ok(`running ${command}`);
  }
  if (c.isQuiet(last))
    return { state: "quiet", since: last, reason: `no tool call for ${ago(now - (last ?? now))}` };
  if (stuckFor >= settings.noProgressMin * MIN)
    return {
      state: "no-progress",
      since: progress,
      reason: `calls, but no commit or change for ${ago(stuckFor)}`,
    };
  const started = ms(w.startedAt);
  const slowest = usual && usual.samples >= 3 ? usual.slowestSeconds : null;
  if (slowest !== null && started !== null && now - started > slowest * 1000)
    return {
      state: "slow",
      since: started,
      reason: `${ago(now - started)}, past the slowest usual slice (${ago(slowest * 1000)})`,
    };
  return ok(last === null ? "" : `last call ${ago(now - last)} ago`);
}

/**
 * W's final hand-off to read, if it has one, and whether it is a re-send: its head in the topic's branch
 * already, which wakes no one (RISA-1443).
 *
 * One newer than the last raised (RAISED) is to read, though its head is in: a slice that hands off with no
 * commits of its own (RISA-2532). Not a fix round's interim stop: once a hand-off is acted on, only a new
 * hand-off line or a SubagentHandback is one (RISA-2645; no writer has inferred a final since RISA-1484,
 * so only an older release's file still carries such a stop). A headless slice's that a --wait raised
 * (UNREAD) stays to read until `--handoff` reads it: the wait's output may have gone nowhere (RISA-3316).
 */
function raisedHandoff(
  w: Slice,
  marks: Mark[],
  raised: string | undefined,
  unread: string | undefined,
): { act: Act | null; resend: boolean } {
  const h = w.handoff;
  if (h?.final !== true) return { act: null, resend: false };
  const hAt = ms(h.at);
  const before = ms(raised);
  const mergedAt = ms(w.mergedAt) ?? -Infinity;
  const fresh = hAt !== null && (before === null || hAt > before);
  // Raised already, its branch merged, or merged at or after it: a fix round's merge of prd/ moved the
  // tip since (RISA-3688).
  if (w.handoffMerged && (w.branchMerged || !fresh || mergedAt >= hAt)) return { act: null, resend: true };

  const read = `${toolCmd.prd} watch --handoff ${w.n}`;
  if (fresh) {
    // Acted on: raised or read, the branch merged, or a mark set after the slice's first final hand-off
    // (RISA-2666; a nudge while it worked is no act on a hand-off).
    const first = ms(h.firstFinalAt) ?? hAt;
    const marked = marks.map((m) => ms(m.at) ?? -Infinity).filter((t) => t > first);
    const acted = Math.max(before ?? -Infinity, mergedAt, ...marked);
    const ownLine = h.via === "handback" || isFinal(h.text, w.n);
    if (ownLine || hAt <= acted || !Number.isFinite(acted))
      return {
        act: { action: "handoff", why: `its final hand-off is in (${h.at}): ${read}`, handoffAt: h.at },
        resend: false,
      };
  } else if ((w.headless || w.ended) && hAt !== null && ms(unread) === hAt)
    return {
      act: {
        action: "handoff",
        why: `its final hand-off (${h.at}) was raised and not read since: ${read}`,
        handoffAt: h.at,
        raisedUnread: true,
      },
      resend: false,
    };
  return { act: null, resend: false };
}

/** A message a handed-off headless slice W hasn't read (RISA-3078): only a hand-off to read is first. */
function unreadMail(w: Slice, marks: Mark[], c: Clock): Act | null {
  const since = ms(w.unreadSince);
  const handedOff = w.handoff?.final === true || w.branchMerged || w.tipMerged || statusDone(w);
  if (since === null || !handedOff || busyWith(w).length || w.wait) return null;
  const unreadFor = c.now - since;
  const done = (mark: string) => marks.some((m) => m.mark === mark && at(m) >= since);
  if (w.headless && unreadFor >= c.settings.unreadMin * MIN)
    return done("nudged")
      ? none(`nudged for its message unread ${ago(unreadFor)}`)
      : { action: "nudge", why: `handed off and idle, a message unread for ${ago(unreadFor)}` };
  // Its session is gone (RISA-3016): nothing reads the message until it restarts.
  if (w.ended)
    return done("restarted")
      ? none("restart under way for its unread message")
      : {
          action: "restart",
          why: `restart with ${w.ended.restart}: a message unread for ${ago(unreadFor)} waits in its mailbox, read once it restarts`,
        };
  return null;
}

/** Why W is done, or null. */
function doneWhy(w: Slice, resend: boolean): string | null {
  if (resend) return `hand-off of ${String(w.handoff?.head ?? "?").slice(0, 7)} already merged`;
  if (statusDone(w)) return `_Status_: ${w.status}`;
  if (w.branchMerged) return "its branch is merged into the PRD branch";
  // Merged with nothing to hand off, never restarted (RISA-4468).
  if (w.tipMerged) return "merged: its tip is in the PRD branch";
  return null;
}

/** A lost hand-off's: a restart, whose brief verifies the work and writes it; still missing, the skeptic. */
function lostHandoff(restart: string, marks: Mark[], c: Clock): Act {
  const restarted = marks.filter((m) => m.mark === "restarted").pop();
  if (!restarted)
    return {
      action: "restart",
      why: `restart with ${restart}: its brief verifies the committed work and writes the hand-off`,
    };
  const age = c.age(restarted);
  if (age < c.restartMs) return none("restart under way");
  return skeptic(`restarted ${ago(age)} ago and its hand-off is still missing`);
}

/** What to do about W, slow, quiet or without progress as S says. MARKS: its marks, oldest first. */
function stalled(w: Slice, s: State, marks: Mark[], askOpen: (id: string) => boolean, c: Clock): Act {
  const newest = marks.at(-1);
  if (newest?.mark === "left" && (ms(newest.until) ?? 0) > c.now) return none(`left until ${newest.until}`);

  const since = s.since ?? 0;
  const inStall = marks.filter((m) => at(m) >= since);
  const latest = inStall.at(-1);
  if (latest?.mark === "asked") {
    if (!latest.ask || askOpen(latest.ask)) return none(`asked${latest.ask ? ` (${latest.ask})` : ""}`);
    return skeptic(`ask ${latest.ask} is answered and nothing is marked since`);
  }
  if (latest?.mark === "left") return skeptic(`left until ${latest.until}: its recheck`);
  if (latest?.mark === "restarted") {
    // Still quiet, not stopped, no new agent's call: the old agent's stop isn't confirmed.
    if (c.age(latest) < c.restartMs)
      return none(w.headless ? "restart under way" : "restart under way: confirm its stop, then spawn");
    return skeptic(`its stop isn't confirmed ${ago(c.age(latest))} after the restart: spawn nothing`);
  }

  if (s.state === "slow")
    return marks.some((m) => m.mark === "nudged" && at(m) >= (ms(w.startedAt) ?? 0))
      ? none("nudged once for being slow")
      : { action: "nudge" };
  if (s.state === "no-progress") return skeptic();

  const nudge = inStall.filter((m) => m.mark === "nudged").pop();
  if (!nudge) return { action: "nudge" };
  if (inStall.some((m) => m.mark === "replied" && at(m) >= at(nudge))) return none("it replied to the nudge");
  const nudgedFor = c.age(nudge);
  if (nudgedFor < c.restartMs) return none(`nudged ${ago(nudgedFor)} ago, no reply yet`);
  if (w.dirty) return skeptic("uncommitted changes");
  if (w.risky) return skeptic(w.risky);
  if (marks.some((m) => ["nudged", "restarted"].includes(m.mark) && at(m) < since))
    return skeptic("a second stall");
  return { action: "restart", why: `no reply ${ago(nudgedFor)} after the nudge` };
}

/** The action for W, seen as S: the header's order. */
function actionOf(w: Slice, s: State, input: DecideInput, c: Clock): Act {
  const { marks: all, askOpen = () => true, handoffsRaised = {}, handoffsUnread = {} } = input;
  const marks = all[w.n] ?? [];
  const { act, resend } = raisedHandoff(w, marks, handoffsRaised[w.n], handoffsUnread[w.n]);
  if (act) return act;
  if (w.rotating) return none();
  const mail = unreadMail(w, marks, c);
  if (mail) return mail;
  const done = doneWhy(w, resend);
  if (done !== null) return none(done);
  if (w.handoffMissing) return lostHandoff(w.handoffMissing.restart, marks, c);
  const inOrder = byTime(marks);
  if (s.state === "stopped")
    return none(inOrder.at(-1)?.mark === "restarted" ? "stop confirmed: spawn its --continue agent" : "");
  if (s.state === "ok" || s.state === "unknown") return none();
  if (w.handoff?.final === true && s.state === "quiet") return none("its final hand-off is in");
  if (w.openAsk) return none(`open ask ${w.openAsk}`);
  return stalled(w, s, inOrder, askOpen, c);
}

/** How ACTION is taken, for a live headless slice W. */
function howTo(action: string, w: Slice): string {
  if (!w.headless) return "";
  if (action === "nudge") return `SendMessage to ${w.headless.name}`;
  return action === "restart" ? `restart with ${w.headless.restart}` : "";
}

/** W's line of the decision: S and ACT in words. */
function lineOf(w: Slice, s: State, { action, why, ...handoff }: Act) {
  // A hand-off naming another head than the tip is flagged where it is raised (RISA-4468).
  const offTip =
    action === "handoff" && w.handoffOffTip
      ? `its hand-off names ${String(w.handoffOffTip.named).slice(0, 7)}, not its branch tip ${String(w.handoffOffTip.tip).slice(0, 7)}`
      : "";
  return {
    n: w.n,
    name: w.name,
    state: s.state,
    action,
    reason: [s.reason, why, offTip, howTo(action, w)].filter(Boolean).join("; "),
    since: s.since === null ? null : iso(s.since),
    ...handoff,
  };
}

/**
 * All quiet at once: the quiet slices, and the quiet orchestrator since ORCHESTRATOR, that are quiet since
 * within the quiet limit of another: a usage limit or a network loss, one finding, raised once (RAISED: the
 * keys of those that were). Null with fewer than two.
 */
function allQuiet(
  slices: { n: string; since: number }[],
  orchestrator: number | null,
  raised: string[],
  c: Clock,
) {
  const quiet = slices.map((s) => ({ who: s.n, since: s.since }));
  if (orchestrator !== null) quiet.push({ who: "orchestrator", since: orchestrator });
  const members = quiet.filter((a) => quiet.some((b) => b !== a && Math.abs(a.since - b.since) <= c.quietMs));
  if (members.length < 2) return null;
  const since = iso(Math.min(...members.map((m) => m.since)));
  const who = members.map((m) => m.who).sort();
  const key = `${who.join(",")}@${since}`;
  return {
    key,
    slices: who.filter((x) => x !== "orchestrator"),
    orchestrator: who.includes("orchestrator"),
    since,
    raised: raised.includes(key),
    text: `all quiet at once since ${since} (${who.join(", ")}): a usage limit or a network loss? One finding; nothing is restarted`,
  };
}

/** The decision over a topic's slices. Pure. */
export function decide(input: DecideInput) {
  const { workers, orchestrator, usual, raised = [] } = input;
  const c = clockOf(input);
  const seen = workers.map((w) => ({ w, s: stateOf(w, usual, c) }));
  const out = seen.map(({ w, s }) => lineOf(w, s, actionOf(w, s, input, c)));

  const last = orchestrator ? c.since(orchestrator.lastActivityAt) : null;
  const quietNow = Boolean(orchestrator && !orchestrator.stopped && !orchestrator.running && c.isQuiet(last));
  // One merged or handed off is idle by design (RISA-2262), and a usage limit hangs no command.
  const quiet = seen.filter(
    ({ w, s }) =>
      s.state === "quiet" &&
      !s.hung &&
      !(statusDone(w) || w.handoffMerged || w.branchMerged || w.handoff?.final === true),
  );
  const found = allQuiet(
    quiet.map(({ w, s }) => ({ n: w.n, since: s.since ?? 0 })),
    quietNow ? last : null,
    raised,
    c,
  );
  for (const line of out)
    if (found?.slices.includes(line.n)) {
      line.action = "none";
      line.reason += "; all quiet at once";
    }
  return {
    workers: out,
    orchestrator: orchestrator
      ? { state: quietNow ? "quiet" : "ok", lastActivityAt: orchestrator.lastActivityAt }
      : null,
    finding: found,
  };
}

/**
 * Whether a decision has something for the orchestrator to do now. A hand-off raised and not
 * read counts only for a `--wait` (WAITING): it wakes one waiting when another raised it and
 * returns one started while it is unread (RISA-3316); a raise's own test passes none, so a
 * reading never raises it twice. Read with `--handoff`, it is no action at all.
 */
export const hasAction = (d: ReturnType<typeof decide>, waiting = false) =>
  d.workers.some((w) => w.action !== "none" && (waiting || !w.raisedUnread)) ||
  Boolean(d.finding && !d.finding.raised);
