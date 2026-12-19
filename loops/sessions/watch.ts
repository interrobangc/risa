// watch [<topic>] [--json] [--wait [--timeout <s>]] [--mark <slice> nudged|replied|restarted|left|asked]
//       [--handoff <slice>]
// The watch: each slice agent of a topic, its state and the orchestrator's next
// action, from the worker reader's facts (commands/workers.ts).
//
// States: ok, slow (past the slowest usual slice), quiet (no tool call for the
// quiet limit), no-progress (calls, but no commit or tracked or unignored change
// for the no-progress limit), stopped (its stop recorded), unknown (no heartbeat
// names the worktree). Actions: none, handoff, nudge, restart, skeptic.
//
// Hand-offs (RISA-912): each slice worktree's hand-off file (slice-handoff.ts
// readHandoff; none for a slice with no worktree), a headless slice's Stop hook's or,
// for a subagent slice, its orchestrator's SubagentStop's (RISA-1352). Either is final only
// with its own `Hand-off: slice <n>` line (RISA-1484; a subagent's also with no background
// work out, RISA-1411). A final one whose `at` is newer
// than the one last raised for that slice (state.json's `handoffs`) is action
// `handoff`, shown before any other action for the slice; `--wait` returns on it
// and raises it, as `--handoff <slice>` does, which prints the hand-off's `at`,
// `head` and text (exit 1 with none), and takes a final one's slice stack down
// (handoff-stack.ts, RISA-3108). A final one whose `head` is already in
// `prd/<topic>` (`git merge-base --is-ancestor`, read once a hand-off while gathering)
// and that was raised already, or whose branch merged (below), or whose branch merged at or
// after the hand-off (sliceMergedAt: a fix round's merge of `prd/` moved the tip since,
// RISA-3688), is a re-send and wakes no one (action none, `hand-off of <short head> already
// merged`; RISA-1443). One newer than the last raised is raised though its head is in: a
// slice that hands off with no commits of its own (its head the PRD tip it started from, no
// merge since its fork) wakes its orchestrator (RISA-2532). A slice whose
// branch tip is a parent of a merge commit on `prd/<topic>` is merged too (its branch
// merged), idle by design: never nudged (RISA-2262).
//
// A fix round (RISA-2645): once a hand-off is acted on (raised or read with `--handoff`, or
// the slice's branch merged into `prd/<topic>` at an earlier tip since its fork, sliceMergedAt,
// or a `--mark` set after its first final hand-off, RISA-2666), a newer
// final one without a hand-off line of its own (a `Hand-off: slice <n>` line, isFinal, or a
// SubagentHandback) is the resumed agent's interim stop, inferred final from the old check
// record or commits: it isn't raised, and the slice reads as any active one. A new hand-off
// line is raised as before. Since RISA-1484 no writer infers a final so; only a file an
// older release wrote still carries one.
//
// A final hand-off that replaced an earlier final with the same `head` keeps the earlier
// ones' texts (RISA-3010); `--handoff` prints each after the current one, under an
// `earlier hand-off (<at>)` line, newest first.
//
// A raise no one read (RISA-3316): `--wait` records each hand-off it raises as unread too
// (state.json's `handoffsUnread`), and only `--handoff <slice>` clears it. A headless slice's
// final hand-off raised but unread (its `at` the unread one) still reads action `handoff` in
// every reading, and every `--wait` returns on it until then: one waiting when another `--wait`
// raised it (RISA-3352: two waits on one topic, the first to poll raising it; a restarted
// slice's re-hand-off), and one started while it is unread, at once (RISA-3316, m3167). A
// `--wait` whose output went nowhere (a redo's chained `watch --wait > /dev/null`) no longer
// swallows it; once `--handoff` reads it, no `--wait` wakes on it again. It does
// whatever its _Status_ says while its head isn't in `prd/<topic>` (RISA-3537: a merged
// slice's row still says merged when its fix round hands off); once its head is in, it is a
// re-send.
//
// Headless slices (a live `slice-<topic>-<n>` record of session.sh --headless;
// commands/workers.ts): its session's own heartbeat is its agent, so it is never unknown,
// and it is stopped only once its record has `ended`. A turn that ended without a
// final hand-off and no call since for the quiet limit is quiet, as for a subagent
// (with a final hand-off in, quiet is left alone). Its nudge line names the
// SendMessage name (the record's), its restart line `<tool> slice <topic> <n>
// --restart`.
//
// A message waiting for a handed-off headless slice (RISA-3078): once it has handed off (a
// final hand-off in, or its _Status_ handed off or merged, or its branch merged) a live
// headless slice idles with no wait running, and a `risa message --to slice-<topic>-<n>` lands
// in its own mailbox (messages.ts sessionMailbox) with nothing to wake it. Its oldest unread
// message (undone and not shown to its session, messages.ts isShownTo by the record's name and
// `started`) older than RISA_WATCH_UNREAD_MIN, with no command, lease or wait running, is
// action nudge naming its SendMessage, once per message (a `nudged` mark after the message
// is sent gives none). Risa itself can't wake an idle session: the SendMessage is the
// orchestrator's. A headless slice whose session is gone (its record not live: `ended`, or its
// pid gone without it) reads stopped, never unknown (RISA-3016); handed off with a message
// unread in its mailbox it is action restart naming `<tool> slice <topic> <n> --restart` (its
// mailbox is read once it restarts), once per message (a `restarted` mark after it: none).
// A headless record is live to the watch only while Claude Code's daemon has its row
// (recordLive, RISA-3453, RISA-3458): its pid alone, running on after the session ended (a husk
// kept by a child it left, a `messages --wait`), read it live, that child its `running`.
// Gone, it runs nothing of its own: such a child is never its command. A working in-session
// agent in its worktree (a named agent's heartbeat with no stop, running, or active after its
// stop: the slice respawned `--continue`) reads the slice by the subagent rules, not stopped
// or handoff-missing, until that agent's stop is recorded (RISA-2778).
//
// A slice's own running job (a `risa job` record whose id is named after its worktree,
// `<topic>-<n>-<yyyymmdd>-<hhmmss>-<hex>`, or whose owner is the worktree's name; its
// runner alive, dispatch/dispatch-stuck.ts liveJobs) counts as a running command: a slice check
// runs outside the agent's process tree, so an agent whose stop is recorded while it
// waits on one is ok (`running job <id>`), not stopped (RISA-1496). So is one with work after
// its stop: a live process in its worktree (a check run as a background Bash, no job), a call
// after the stop, or a commit or change after its latest stop (RISA-1496, reopened). A headless slice
// whose record has ended is still stopped. A running wait it declared (`risa job watch`,
// RISA-1708; a lost one reads running, liveJobs) is kept apart: a known wait, ok with no
// action ahead of the busy-stale and no-progress rules, its reason naming the wait.
//
// A hung background command (RISA-4641): a slice whose turn has ended (every agent's stop its last
// event) and whose only activity is background commands that used almost no processor time for the
// quiet limit (idle-command.ts; the baseline is kept in state.json's `idle`) reads quiet since
// then, so it is nudged as any quiet slice, ahead of the busy-stale rule. A known wait (a job's, a
// message's, a watch's, a lease's, a check, CI's) never does, nor a slice queued for a lease. It is
// no part of an all-quiet finding: a usage limit hangs no command.
//
// A lost hand-off (RISA-2557): a slice whose HEAD has a passing check record (the
// `*-checked` marker in its worktree's git dir names HEAD) and no final hand-off of that
// head, with its session gone (a headless record not live, or every agent stopped) and no
// running job or wait of its own, is state `handoff-missing`, action restart with
// `--continue` (whose brief verifies the committed work and writes the hand-off), ahead
// of stopped and unknown; one already restarted goes to the skeptic. With its session
// live it reads as before. A headless slice whose session is gone (record ended, or its
// host gone) with no final hand-off of HEAD is one too, with no check record needed, with
// or without commits (RISA-2752, RISA-2417): it no longer reads stopped with no action.
// One whose record is marked rotating within the grace (sessions.ts rotatingNow, RISA-3511)
// is ok, with no action but its hand-off: its fresh session is on its way.
// One whose tip, with commits past its fork, is already in `prd/<topic>` (a fast-forward or
// another merge took it, readTipMerged) has nothing to hand off: merged, action none, never
// restarted (RISA-4468). A final hand-off naming a head other than the branch tip is flagged
// in its raise's reason (a restart's hand-off of an old head, RISA-4468).
//
// Never acted on, but for a hand-off to read (above): a worker running a command or holding
// or queuing for a lease; a slice _Status_ marks handed off or merged; a stopped or unknown
// agent (shown only); a slice with an open ask (an `asked` mark, or a question of the topic
// naming the slice) or a `left` mark before its recheck time. Quiet first gets a
// nudge; still quiet RESTART minutes after an unreplied nudge, a restart, unless
// the tree is dirty, a migration changed or a merge is under way, or it is a
// second stall (a nudge or restart before this stall began): then the skeptic.
// No progress goes to the skeptic; slow gets one nudge. A `left` mark past its
// recheck time, an answered `asked` one, or a restart whose stop isn't confirmed
// (still quiet, not stopped, no new agent's call) for RESTART minutes go to the
// skeptic too. A slice is restarted once: `--mark restarted` refuses a second.
//
// Machine sleep: a gap over the sleep gap between two readings, or a wake later
// than a clock (macOS's kern.waketime), resets the clocks to then. All quiet at
// once: two or more quiet agents, or one and its orchestrator, quiet since within
// the quiet limit of each other (a usage limit, a network loss) are one finding
// and nothing is acted on; `--wait` raises a finding once. A slice merged or handed
// off (its _Status_, its branch or its final hand-off's head merged, or a final
// hand-off in) is idle by design and never counts toward it (RISA-2262).
//
// Files, per topic, in the main checkout's .loops/.watch/<topic>/ (RISA_WATCH_DIR):
//   marks.jsonl  what the orchestrator did, appended by --mark: { slice, mark, at,
//                until? (left: its recheck time), ask? (asked: its id), note? }
//   state.json   the last reading's time, the clock reset, each slice's pending
//                action and since when (the dispatcher reads it), raised findings,
//                `handoffs`: { "<slice>": the `at` of its hand-off last raised },
//                `handoffsUnread`: { "<slice>": the `at` a --wait raised, not read since }, and
//                `idle`: { "<slice>": its background commands' baseline (idle-command.ts) }
//
// Settings (minutes unless said): RISA_WATCH_QUIET_MIN (20),
// RISA_WATCH_RESTART_MIN (10), RISA_WATCH_NO_PROGRESS_MIN (45),
// RISA_WATCH_BUSY_STALE_MIN (90, no progress under a running child: a hung run),
// RISA_WATCH_LEFT_MIN (60, a `left` mark's recheck without --until),
// RISA_WATCH_UNREAD_MIN (10, a handed-off headless slice's unread message's age to nudge it),
// RISA_WATCH_SLEEP_GAP (seconds, 600), RISA_WATCH_POLL (seconds, 60);
// RISA_WATCH_WAKE=off ignores the wake time (tests).
// `--wait` exits 0 with the actions once there is one, 75 at --timeout (14400 s).
// `--handoff <slice>` exits 0 with the hand-off, 1 when there is none.
//
// Pure: decide, watchFacts, planStates, readingClock, parseUntil. The rest
// gathers, reads and writes; a failed state write never fails the watch.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { restartLine } from "./headless.ts";
import { awaitsAnswer, getAsk, listAsks, shorten, span } from "../asks/asks.ts";
import { readData, usualTime } from "../cost/metrics.ts";
import { readRecords, recordLive, rotatingNow, passProbe } from "./sessions.ts";
import { readIdle, readProcesses, type IdleReading } from "./idle-command.ts";
import { isShownTo, listMessages, mayHold, sessionMailbox } from "../asks/messages.ts";
import { isFinal, readHandoff } from "./slice-handoff.ts";
import { workerFacts } from "../commands/workers.ts";
import { readRecords as readJobRecords, runnerAlive } from "../dispatch/job.ts";
import { liveJobs } from "../dispatch/dispatch-stuck.ts";
import { readBranchMerged } from "./slice-merged.ts";
import { stackDownAtHandoff } from "./handoff-stack.ts";
import { redoModel, rerunDuePath } from "./slice-redo.ts";
import { sayUnread } from "../dispatch/slice-budget.ts";
import { branchKinds, toolCmd } from "../config/config.ts";

export const MARKS = ["nudged", "replied", "restarted", "left", "asked"];
export const STATES = ["ok", "slow", "quiet", "no-progress", "stopped", "unknown", "handoff-missing"];
export const ACTIONS = ["none", "handoff", "nudge", "restart", "skeptic"];

const MIN = 60_000;
const ms = (t: string | null | undefined) => {
  const n = Date.parse(t ?? "");
  return Number.isNaN(n) ? null : n;
};
const iso = (n: number) => new Date(n).toISOString();
const ago = (n: number) => span(Math.max(0, n));

/** The settings from ENV, defaults filled in. */
export function settingsFrom(env: NodeJS.ProcessEnv = {}) {
  const num = (k: string, d: number) => {
    const v = Number(env[k]);
    return env[k] && Number.isFinite(v) && v > 0 ? v : d;
  };
  return {
    quietMin: num("RISA_WATCH_QUIET_MIN", 20),
    restartMin: num("RISA_WATCH_RESTART_MIN", 10),
    noProgressMin: num("RISA_WATCH_NO_PROGRESS_MIN", 45),
    busyStaleMin: num("RISA_WATCH_BUSY_STALE_MIN", 90),
    leftMin: num("RISA_WATCH_LEFT_MIN", 60),
    unreadMin: num("RISA_WATCH_UNREAD_MIN", 10),
    sleepGapSec: num("RISA_WATCH_SLEEP_GAP", 600),
    pollSec: num("RISA_WATCH_POLL", 60),
  };
}

/**
 * This reading's clock reset. Pure. A gap over the sleep gap since the last reading
 * resets the clocks to now; else the last reset stands. A wake (kern.waketime)
 * later than both is the reset.
 */
export function readingClock(
  state: { lastReadingAt?: string | null; clockFrom?: string | null } | null,
  now: number,
  sleepGapSec: number,
  wokeAt: number | null = null,
): { clockFrom: number | null; gapSeconds: number | null } {
  const last = ms(state?.lastReadingAt);
  const gap = last === null ? null : Math.round((now - last) / 1000);
  let from = gap !== null && gap > sleepGapSec ? now : ms(state?.clockFrom);
  if (wokeAt !== null && wokeAt <= now && (from === null || wokeAt > from)) from = wokeAt;
  return { clockFrom: from, gapSeconds: gap !== null && gap > sleepGapSec ? gap : null };
}

/**
 * Whether a slice's _Status_ row says it is done (handed off or merged), a stale row aside: one
 * whose branch merged once and moved past that merge since counts for nothing (RISA-2151). Pure.
 */
function statusDone(w: { status: string | null; statusStale?: boolean }) {
  return Boolean(w.status && /handed off|merged/i.test(w.status)) && !w.statusStale;
}

/** Each slice's _Status_ state from a plan's text: { "<n>": "<state>" }. Pure. */
export function planStates(text: string) {
  const out: Record<string, string> = {};
  const status = /^## Status\s*$([\s\S]*?)(?=^## )/m.exec(`${text}\n## `)?.[1] ?? "";
  for (const line of status.split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length > 4 && /^\d+$/.test(cells[1])) out[cells[1]] = cells[3];
  }
  return out;
}

/** A `left` mark's recheck time from --until (an ISO time, or +<n>m / +<n>h), or null. Pure. */
export function parseUntil(until: string | undefined, now: number) {
  if (!until) return null;
  const rel = /^\+(\d+)([mh])$/.exec(until);
  if (rel) return iso(now + Number(rel[1]) * (rel[2] === "h" ? 60 : 1) * MIN);
  const abs = ms(until);
  return abs === null ? null : iso(abs);
}

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a changed path is a migration (a risky step to restart over). */
const isMigration = (p: string) => /(^|\/)(migrations|drizzle)\//.test(p);

/**
 * The watch's facts for TOPIC, from the worker reader's. Pure.
 *   `asks`: the open questions of the topic; `handoffs`: each slice's hand-off file, by number;
 *   `handoffsMerged`: whether each slice's hand-off `head` is in its PRD branch, by number;
 *   `branchesMerged`: whether each slice's branch tip is merged into its PRD branch, by number;
 *   `tipsMerged`: whether each slice's tip, with commits past its fork, is in its PRD branch
 *   (readTipMerged: a fast-forward or another slice's merge took it, RISA-4468), by number;
 *   `mergedAt`: when each slice's branch last merged into its PRD branch (ISO), by number;
 *   `jobs`: the job records, each one's state read (dispatch/dispatch-stuck.ts liveJobs);
 *   `checks`: each slice worktree's HEAD and the commit its passing check record names, by number;
 *   `unread`: a live headless slice's oldest unread message's `sentAt` (ISO), by number;
 *   `idle`: the baseline each slice's background commands have been idle since, by number
 */
export type WatchJob = {
  id: string;
  owner?: string;
  state: string;
  watch?: { condition: string; tell: string };
};
export type WatchFactsInput = {
  topic: string;
  facts: ReturnType<typeof workerFacts>;
  plan: Record<string, string>;
  asks: any[];
  merging?: Record<string, boolean>;
  handoffs?: Record<string, any>;
  handoffsMerged?: Record<string, boolean>;
  branchesMerged?: Record<string, boolean>;
  tipsMerged?: Record<string, boolean>;
  mergedAt?: Record<string, string>;
  jobs?: WatchJob[];
  checks?: Record<string, { head: string | null; checked: string | null }>;
  unread?: Record<string, string>;
  idle?: Record<string, IdleReading>;
};
/** A slice's agents: the named ones and, live and headless, its session's own heartbeat. */
const sliceAgents = (f: ReturnType<typeof workerFacts>[number]) => {
  const own = f.headless?.live ? f.headless.name : null;
  return f.agents.filter((a) => a.agent || (own && a.session === own));
};

/**
 * The background commands of a slice whose turn has ended, nothing else of it under way: their
 * pids and when the turn ended; null for any other slice (RISA-4641). Pure.
 */
export function leftRunning(f: ReturnType<typeof workerFacts>[number]) {
  const agents = sliceAgents(f);
  const ended = agents.map((a) => ms(a.stoppedAt));
  if (
    !agents.length ||
    (f.headless && !f.headless.live) ||
    agents.some((a, i) => a.running.length || ended[i] === null || (ms(a.lastActivityAt) ?? 0) > ended[i]) ||
    f.leases.some((l) => l.waiting)
  )
    return null;
  const pids: number[] = [];
  for (const r of f.running) {
    if (!("pid" in r)) return null;
    pids.push(r.pid);
  }
  return pids.length ? { pids, endedAt: Math.max(...ended.map((t) => t ?? 0)) } : null;
}

export function watchFacts({
  topic,
  facts,
  plan,
  asks,
  merging = {},
  handoffs = {},
  handoffsMerged = {},
  branchesMerged = {},
  tipsMerged = {},
  mergedAt = {},
  jobs = [],
  checks = {},
  unread = {},
  idle = {},
}: WatchFactsInput) {
  const re = new RegExp(`^${escapeRe(topic)}-(\\d+)$`);
  const workers = [];
  let orchestrator: { lastActivityAt: string | null; stopped: boolean; running: boolean } | null = null;
  for (const f of facts) {
    if (f.name === topic) {
      const own = f.agents.filter((a) => !a.agent && a.session === `prd-${topic}`);
      if (own.length) {
        const a = own[0];
        orchestrator = {
          lastActivityAt: a.lastActivityAt,
          stopped: Boolean(a.stoppedAt && a.stoppedAt === a.lastActivityAt && !a.running.length),
          running: a.running.length > 0,
        };
      }
      continue;
    }
    const n = re.exec(f.name)?.[1];
    if (!n || f.branch !== branchKinds().branch("slice", topic, n)) continue;
    // A live headless slice's agent is its session's own heartbeat.
    const own = f.headless?.live ? f.headless.name : null;
    const agents = sliceAgents(f);
    const firsts = agents.map((a) => ms(a.firstAt)).filter((t) => t !== null);
    // A live headless session's start counts as a first call (RISA-2679, RISA-2093): with no
    // heartbeat yet its clocks run from it, never from a sleep reset or the base commit.
    const started = f.headless?.live ? ms(f.headless.started) : null;
    if (started !== null) firsts.push(started);
    const lastCall = ms(f.lastActivityAt);
    const names = new RegExp(`\\b(slice ${n}|${f.name})\\b`, "i");
    const migration = f.changes.find(isMigration);
    // The slice's own running job (RISA-1496): its id is named after the worktree, or its owner is.
    const jobId = new RegExp(`^${escapeRe(f.name)}-\\d{8}-\\d{6}-[0-9a-f]+$`);
    const ours = (j: (typeof jobs)[number]) =>
      j.state === "running" && (j.owner === f.name || jobId.test(j.id));
    const job = jobs.find((j) => !j.watch && ours(j));
    // Its running wait (RISA-1708), apart: a known wait, not a busy command.
    const waitJob = jobs.find((j) => j.watch && ours(j));
    const wait = waitJob ? { id: waitJob.id, condition: waitJob.watch?.condition ?? "?" } : null;
    // A lost hand-off (RISA-2557): a check passed on HEAD, no final hand-off of HEAD, the session gone.
    const head = checks[n]?.head ?? null;
    const h = handoffs[n] ?? null;
    // Live work after the recorded stop wins over it (RISA-1496, reopened): a live process in
    // the worktree (a check started as a background Bash, not a `risa job`; the stop cleared
    // the agent's calls), a call after the stop, or a commit or change after the latest stop.
    const stops = agents.map((a) => ms(a.stoppedAt) ?? -Infinity);
    const workSinceStop =
      f.running.length > 0 ||
      agents.some((a) => (ms(a.lastActivityAt) ?? -Infinity) > (ms(a.stoppedAt) ?? Infinity)) ||
      (ms(f.lastProgressAt) ?? -Infinity) > Math.max(...stops);
    const allStopped =
      agents.length > 0 && agents.every((a) => a.stoppedAt && !a.running.length) && !workSinceStop;
    // A working in-session agent over an ended headless record (RISA-2778): the slice respawned
    // as a `--continue` agent in the same worktree. Named agents only: the dead session's own
    // beats and a child it left never count.
    const liveAgents = new Set(
      f.agents
        .filter(
          (a) =>
            a.agent &&
            (!a.stoppedAt ||
              a.running.length > 0 ||
              (ms(a.lastActivityAt) ?? -Infinity) > (ms(a.stoppedAt) ?? Infinity)),
        )
        .map((a) => a.agent),
    );
    const agentLive = liveAgents.size > 0;
    const headlessGone = Boolean(f.headless && !f.headless.live && !agentLive);
    const gone = f.headless ? headlessGone : allStopped;
    // A headless session that ended with no final hand-off of HEAD is one too, checked or not
    // (RISA-2752, RISA-2417): its record's stop alone woke no one.
    const checked = head !== null && checks[n]?.checked === head;
    // A stale row (RISA-2151): handed off or merged, the branch merged once (mergedAt) and its
    // tip past that merge now (a send-back's fix): the row says nothing of the new commits.
    const statusStale =
      /handed off|merged/i.test(plan[n] ?? "") && Boolean(mergedAt[n]) && branchesMerged[n] !== true;
    const handoffMissing =
      (checked || Boolean(f.headless)) &&
      !(h?.final === true && (head === null || h.head === head)) &&
      gone &&
      !job &&
      !wait &&
      !statusDone({ status: plan[n] ?? null, statusStale }) &&
      branchesMerged[n] !== true &&
      tipsMerged[n] !== true;
    workers.push({
      n,
      name: f.name,
      status: plan[n] ?? null,
      statusStale,
      // A headless slice whose session is gone has ended, its `ended` written or not (RISA-3016).
      unknown: f.headless && !f.headless.live ? false : f.unknown,
      stopped: f.headless ? headlessGone : !job && !wait && allStopped,
      headless: own ? { name: own, restart: restartLine(topic, n) } : null,
      ended: headlessGone ? { name: f.headless!.name, restart: restartLine(topic, n) } : null,
      // Marked rotating within the grace: its fresh session is on its way (RISA-3511).
      rotating: Boolean(f.headless?.rotating),
      handoff: h,
      // A final hand-off naming a head other than the branch tip (RISA-4468): a restart's
      // hand-off of an old head while the tip is a newer fix commit.
      handoffOffTip:
        h?.final === true && h.head && head && h.head !== head ? { named: h.head, tip: head } : null,
      handoffMissing: handoffMissing
        ? {
            head,
            checked,
            restart: f.headless
              ? restartLine(topic, n)
              : `${toolCmd.prd} prompt slice ${topic} ${n} --continue`,
          }
        : null,
      handoffMerged: handoffsMerged[n] === true,
      branchMerged: branchesMerged[n] === true,
      tipMerged: tipsMerged[n] === true,
      mergedAt: mergedAt[n] ?? null,
      // The latest agent's first call: a restarted agent starts its own clocks.
      firstAt: firsts.length ? iso(Math.max(...firsts)) : null,
      startedAt: firsts.length ? iso(Math.min(...firsts)) : null,
      lastActivityAt:
        started !== null && (lastCall === null || lastCall < started) ? iso(started) : f.lastActivityAt,
      lastProgressAt: f.lastProgressAt,
      // A headless slice whose session is gone runs nothing of its own: a child that outlived
      // it (a `messages --wait`) is left over, never its command (RISA-3453). A working
      // in-session agent's own calls are its (RISA-2778).
      running: [
        ...(job ? [`job ${job.id}`] : []),
        ...(f.headless && !f.headless.live
          ? f.running.filter(
              (r: { source?: string; agent?: string | null }) =>
                r.source === "call" && r.agent && liveAgents.has(r.agent),
            )
          : f.running
        ).map((r: { command?: string; tool?: string }) => r.command ?? r.tool ?? "?"),
      ],
      idleSince: idle[n]?.at ?? null,
      wait,
      leases: f.leases.map((l) => `${l.kind}${l.waiting ? " (queued)" : ""}`),
      dirty: f.changes.length > 0,
      risky: migration ? `a changed migration (${migration})` : merging[f.name] ? "a merge under way" : null,
      openAsk: asks.find((a) => names.test(a.text ?? ""))?.id ?? null,
      // A headless slice's (RISA-3078): a live one's to wake, an ended one's to restart (RISA-3016).
      unreadSince: f.headless ? (unread[n] ?? null) : null,
    });
  }
  return { workers, orchestrator };
}

/**
 * The watch decision. Pure.
 * `askOpen`: whether an `asked` mark's ask still awaits an answer (default: yes);
 *   `handoffsRaised`: each slice's hand-off `at` last raised; `handoffsUnread`: each slice's
 *   hand-off `at` a --wait raised and no `--handoff` read since (RISA-3316)
 */
export type DecideInput = {
  now: number;
  workers: ReturnType<typeof watchFacts>["workers"];
  orchestrator: ReturnType<typeof watchFacts>["orchestrator"];
  marks: Record<string, { mark: string; at: string; until?: string | null; ask?: string | null }[]>;
  usual: { samples: number; slowestSeconds: number | null } | null;
  settings: ReturnType<typeof settingsFrom>;
  clockFrom?: number | null;
  askOpen?: (id: string) => boolean;
  raised?: string[];
  handoffsRaised?: Record<string, string>;
  handoffsUnread?: Record<string, string>;
};
export function decide({
  now,
  workers,
  orchestrator,
  marks,
  usual,
  settings,
  clockFrom = null,
  askOpen = () => true,
  raised = [],
  handoffsRaised = {},
  handoffsUnread = {},
}: DecideInput) {
  const quietMs = settings.quietMin * MIN;
  const restartMs = settings.restartMin * MIN;
  /** A clock, reset by a sleep: the later of T and the reset; null stays null. */
  const eff = (t: string | null | undefined) => {
    const n = ms(t);
    if (n === null) return clockFrom;
    return clockFrom === null ? n : Math.max(n, clockFrom);
  };
  const isQuiet = (last: number | null) => last !== null && now - last >= quietMs;

  // The slices quiet behind a hung background command (RISA-4641).
  const hung = new Set<string>();
  const out = workers.map((w) => {
    const base = { n: w.n, name: w.name };
    const busy = [...w.running, ...w.leases.map((l) => `a ${l} lease`)];
    const last = eff(w.lastActivityAt);
    const first = ms(w.firstAt);
    const progress = Math.max(eff(w.lastProgressAt) ?? 0, first ?? 0) || null;
    const idleSince = w.idleSince ? eff(w.idleSince) : null;
    let s: { state: string; since: number | null; reason: string };
    if (w.rotating) s = { state: "ok", since: null, reason: "rotating into a fresh session" };
    else if (w.handoffMissing)
      s = {
        state: "handoff-missing",
        since: null,
        reason: w.handoffMissing.checked
          ? `handoff missing: its check passed on ${String(w.handoffMissing.head).slice(0, 7)}, no hand-off of it, and its session is gone`
          : "handoff missing: its headless session ended with no hand-off",
      };
    else if (w.unknown) s = { state: "unknown", since: null, reason: "no heartbeat names it" };
    else if (w.stopped)
      s = {
        state: "stopped",
        since: last,
        reason: w.ended ? "its headless session has ended" : "its stop is recorded",
      };
    else if (w.wait)
      // A wait it declared (RISA-1708): a known wait, ahead of the busy and no-progress rules.
      s = { state: "ok", since: null, reason: `waiting on wait ${w.wait.id} (${w.wait.condition})` };
    else if (busy.length && isQuiet(idleSince)) {
      // A background command that does nothing (RISA-4641): likely waiting on stdin.
      hung.add(w.n);
      s = {
        state: "quiet",
        since: idleSince,
        reason: `its turn has ended and ${shorten(busy[0], 80)} has used almost no processor time for ${ago(now - (idleSince ?? now))}`,
      };
    } else if (busy.length && progress !== null && now - progress >= settings.busyStaleMin * MIN)
      // A live child past the busy limit with no commit or change: likely a hung run.
      s = {
        state: "no-progress",
        since: progress,
        reason: `running ${shorten(busy[0], 80)}, but no commit or change for ${ago(now - progress)}`,
      };
    else if (busy.length) s = { state: "ok", since: null, reason: `running ${shorten(busy[0], 80)}` };
    else if (isQuiet(last))
      s = { state: "quiet", since: last, reason: `no tool call for ${ago(now - (last ?? now))}` };
    else if (progress !== null && now - progress >= settings.noProgressMin * MIN)
      s = {
        state: "no-progress",
        since: progress,
        reason: `calls, but no commit or change for ${ago(now - progress)}`,
      };
    else if (
      usual &&
      usual.samples >= 3 &&
      usual.slowestSeconds !== null &&
      ms(w.startedAt) !== null &&
      now - (ms(w.startedAt) ?? now) > usual.slowestSeconds * 1000
    )
      s = {
        state: "slow",
        since: ms(w.startedAt),
        reason: `${ago(now - (ms(w.startedAt) ?? now))}, past the slowest usual slice (${ago(usual.slowestSeconds * 1000)})`,
      };
    else s = { state: "ok", since: null, reason: last === null ? "" : `last call ${ago(now - last)} ago` };

    /** How the action is taken, for a live headless slice. */
    const how = (action: string) =>
      !w.headless
        ? ""
        : action === "nudge"
          ? `SendMessage to ${w.headless.name}`
          : action === "restart"
            ? `restart with ${w.headless.restart}`
            : "";
    // A hand-off naming another head than the tip is flagged where it is raised (RISA-4468).
    const offTip = w.handoffOffTip
      ? `its hand-off names ${String(w.handoffOffTip.named).slice(0, 7)}, not its branch tip ${String(w.handoffOffTip.tip).slice(0, 7)}`
      : "";
    const result = (action: string, why: string = "") => ({
      ...base,
      state: s.state,
      action,
      reason: [s.reason, why, action === "handoff" ? offTip : "", how(action)].filter(Boolean).join("; "),
      since: s.since === null ? null : iso(s.since),
    });

    // A final hand-off newer than the one last raised comes before anything else.
    const h = w.handoff;
    let resend = false;
    if (h?.final === true) {
      const hAt = ms(h.at);
      const before = ms(handoffsRaised[w.n]);
      const fresh = hAt !== null && (before === null || hAt > before);
      // A re-send (RISA-1443): its head is in the PRD branch and it was raised already, its
      // branch merged, or the branch merged at or after it (a fix round's merge of prd/ moved
      // the tip since, RISA-3688). A fresh one is raised though its head is in: a no-op slice,
      // no merge since its fork (RISA-2532).
      const mergedSince = hAt !== null && (ms(w.mergedAt) ?? -Infinity) >= hAt;
      resend = w.handoffMerged && (w.branchMerged || !fresh || mergedSince);
      // A fix round's interim stop (RISA-2645): newer than a hand-off acted on, no hand-off line.
      // Acted on: raised or read, the branch merged, or a mark set after the slice's first
      // final hand-off (RISA-2666; a nudge while it worked is no act on a hand-off).
      const first = ms(h.firstFinalAt) ?? hAt ?? Infinity;
      const marked = (marks[w.n] ?? [])
        .map((m) => ms(m.at) ?? -Infinity)
        .filter((t) => t > first)
        .reduce((a, b) => Math.max(a, b), -Infinity);
      const acted = Math.max(before ?? -Infinity, ms(w.mergedAt) ?? -Infinity, marked);
      // The trade-off, kept on purpose: after an acted-on hand-off only a new Hand-off line
      // or a SubagentHandback wakes the orchestrator; a resumed agent's plain-text final stop
      // doesn't, as its interim stops can't be told from it.
      const ownLine = h.via === "handback" || isFinal(h.text, w.n);
      const interim = !ownLine && hAt !== null && hAt > acted && Number.isFinite(acted);
      if (!resend && fresh && !interim)
        return {
          ...result("handoff", `its final hand-off is in (${h.at}): ${toolCmd.prd} watch --handoff ${w.n}`),
          handoffAt: h.at,
        };
      // Raised by a --wait and never read (RISA-3316): still a hand-off to read, and every
      // --wait returns on it until it is read (raisedUnread; hasAction). Its _Status_ doesn't
      // count: a merged slice's fix round hands off under a row that says merged (RISA-3537).
      const notRead = ms(handoffsUnread[w.n]);
      if (!resend && !fresh && (w.headless || w.ended) && notRead !== null && notRead === hAt)
        return {
          ...result(
            "handoff",
            `its final hand-off (${h.at}) was raised and not read since: ${toolCmd.prd} watch --handoff ${w.n}`,
          ),
          handoffAt: h.at,
          raisedUnread: true,
        };
    }

    if (w.rotating) return result("none");

    // A handed-off headless slice idle with a message unread past the unread age (RISA-3078):
    // merged, a re-send or a fix round's interim stop alike; only a hand-off raised above is first.
    const handedOff = h?.final === true || w.branchMerged || w.tipMerged || statusDone(w);
    const unreadAt = ms(w.unreadSince);
    if (w.headless && handedOff && unreadAt !== null && !busy.length && !w.wait) {
      const unreadFor = now - unreadAt;
      const nudged = (marks[w.n] ?? []).some((m) => m.mark === "nudged" && (ms(m.at) ?? 0) >= unreadAt);
      if (unreadFor >= settings.unreadMin * MIN)
        return nudged
          ? result("none", `nudged for its message unread ${ago(unreadFor)}`)
          : result("nudge", `handed off and idle, a message unread for ${ago(unreadFor)}`);
    }
    // A handed-off headless slice whose session has ended, a message unread in its mailbox
    // (RISA-3016): nothing reads it until it restarts, so restart it, once per message.
    if (w.ended && handedOff && unreadAt !== null && !busy.length && !w.wait) {
      const restarted = (marks[w.n] ?? []).some((m) => m.mark === "restarted" && (ms(m.at) ?? 0) >= unreadAt);
      return restarted
        ? result("none", "restart under way for its unread message")
        : result(
            "restart",
            `restart with ${w.ended.restart}: a message unread for ${ago(now - unreadAt)} waits in its mailbox, read once it restarts`,
          );
    }
    if (resend) return result("none", `hand-off of ${String(h?.head ?? "?").slice(0, 7)} already merged`);

    if (statusDone(w)) return result("none", `_Status_: ${w.status}`);
    if (w.branchMerged) return result("none", "its branch is merged into the PRD branch");
    // Its tip already in the PRD branch (RISA-4468): merged, nothing to hand off, no restart.
    if (w.tipMerged) return result("none", "merged: its tip is in the PRD branch");
    if (w.handoffMissing) {
      const restarted = [...(marks[w.n] ?? [])].filter((m) => m.mark === "restarted").pop();
      const markedFor = restarted ? now - (ms(restarted.at) ?? now) : null;
      if (markedFor !== null && markedFor < restartMs) return result("none", "restart under way");
      if (markedFor !== null)
        return result("skeptic", `restarted ${ago(markedFor)} ago and its hand-off is still missing`);
      return result(
        "restart",
        `restart with ${w.handoffMissing.restart}: its brief verifies the committed work and writes the hand-off`,
      );
    }
    if (s.state === "stopped") {
      const newest = [...(marks[w.n] ?? [])].sort((a, b) => (ms(a.at) ?? 0) - (ms(b.at) ?? 0)).pop();
      const restarted = newest?.mark === "restarted";
      return result("none", restarted ? "stop confirmed: spawn its --continue agent" : "");
    }
    if (s.state === "ok" || s.state === "unknown") return result("none");
    if (h?.final === true && s.state === "quiet") return result("none", "its final hand-off is in");
    if (w.openAsk) return result("none", `open ask ${w.openAsk}`);

    const all = [...(marks[w.n] ?? [])].sort((a, b) => (ms(a.at) ?? 0) - (ms(b.at) ?? 0));
    const lastOf = (list: typeof all, kinds: string[]) =>
      [...list].reverse().find((m) => kinds.includes(m.mark));
    const newest = all[all.length - 1];
    const left = lastOf(all, ["left"]);
    if (left && newest === left && (ms(left.until) ?? 0) > now)
      return result("none", `left until ${left.until}`);

    const since = s.since ?? 0;
    const inStall = all.filter((m) => (ms(m.at) ?? 0) >= since);
    const latest = inStall[inStall.length - 1];
    if (latest?.mark === "asked") {
      if (!latest.ask || askOpen(latest.ask))
        return result("none", `asked${latest.ask ? ` (${latest.ask})` : ""}`);
      return result("skeptic", `ask ${latest.ask} is answered and nothing is marked since`);
    }
    if (latest?.mark === "left") return result("skeptic", `left until ${latest.until}: its recheck`);
    if (latest?.mark === "restarted") {
      // Still quiet, not stopped, no new agent's call: the old agent's stop isn't confirmed.
      const markedFor = now - (ms(latest.at) ?? now);
      if (markedFor < restartMs)
        return result(
          "none",
          w.headless ? "restart under way" : "restart under way: confirm its stop, then spawn",
        );
      return result("skeptic", `its stop isn't confirmed ${ago(markedFor)} after the restart: spawn nothing`);
    }

    if (s.state === "slow") {
      const nudged = all.some((m) => m.mark === "nudged" && (ms(m.at) ?? 0) >= (ms(w.startedAt) ?? 0));
      return nudged ? result("none", "nudged once for being slow") : result("nudge");
    }
    if (s.state === "no-progress") return result("skeptic");

    // Quiet.
    const nudge = lastOf(inStall, ["nudged"]);
    if (!nudge) return result("nudge");
    if (inStall.some((m) => m.mark === "replied" && (ms(m.at) ?? 0) >= (ms(nudge.at) ?? 0)))
      return result("none", "it replied to the nudge");
    const nudgedFor = now - (ms(nudge.at) ?? now);
    if (nudgedFor < restartMs) return result("none", `nudged ${ago(nudgedFor)} ago, no reply yet`);
    const before = all.some(
      (m) => (m.mark === "nudged" || m.mark === "restarted") && (ms(m.at) ?? 0) < since,
    );
    if (w.dirty) return result("skeptic", "uncommitted changes");
    if (w.risky) return result("skeptic", w.risky);
    if (before) return result("skeptic", "a second stall");
    return result("restart", `no reply ${ago(nudgedFor)} after the nudge`);
  });

  // All quiet at once: quiet ones (and a quiet orchestrator) quiet since within the
  // quiet limit of another are one finding, and none of them is acted on.
  const orchLast = orchestrator ? eff(orchestrator.lastActivityAt) : null;
  const orchQuiet = Boolean(
    orchestrator && !orchestrator.stopped && !orchestrator.running && isQuiet(orchLast),
  );
  // A slice merged or handed off is idle by design, never part of it (RISA-2262).
  const idle = new Set(
    workers
      .filter((w) => statusDone(w) || w.handoffMerged || w.branchMerged || w.handoff?.final === true)
      .map((w) => w.n),
  );
  const quiet: { who: string; since: number }[] = out
    .filter((w) => w.state === "quiet" && !idle.has(w.n) && !hung.has(w.n))
    .map((w) => ({ who: w.n, since: ms(w.since) ?? 0 }));
  if (orchQuiet && orchLast !== null) quiet.push({ who: "orchestrator", since: orchLast });
  const members = quiet.filter((a) => quiet.some((b) => b !== a && Math.abs(a.since - b.since) <= quietMs));
  let finding = null;
  if (members.length >= 2) {
    const sinceMs = Math.min(...members.map((m) => m.since));
    const who = members.map((m) => m.who).sort();
    const key = `${who.join(",")}@${iso(sinceMs)}`;
    finding = {
      key,
      slices: who.filter((x) => x !== "orchestrator"),
      orchestrator: who.includes("orchestrator"),
      since: iso(sinceMs),
      raised: raised.includes(key),
      text: `all quiet at once since ${iso(sinceMs)} (${who.join(", ")}): a usage limit or a network loss? One finding; nothing is restarted`,
    };
    for (const w of out)
      if (members.some((m) => m.who === w.n)) {
        w.action = "none";
        w.reason += "; all quiet at once";
      }
  }
  return {
    workers: out,
    orchestrator: orchestrator
      ? { state: orchQuiet ? "quiet" : "ok", lastActivityAt: orchestrator.lastActivityAt }
      : null,
    finding,
  };
}

/**
 * Whether a decision has something for the orchestrator to do now. A hand-off raised and not
 * read counts only for a `--wait` (WAITING): it wakes one waiting when another raised it and
 * returns one started while it is unread (RISA-3316); a raise's own test passes none, so a
 * reading never raises it twice. Read with `--handoff`, it is no action at all.
 */
export const hasAction = (d: ReturnType<typeof decide>, waiting = false) =>
  d.workers.some((w) => w.action !== "none" && (waiting || !("raisedUnread" in w && w.raisedUnread))) ||
  Boolean(d.finding && !d.finding.raised);

// ---- files ----

const topicDir = (dir: string, topic: string) => join(dir, topic);

/** Every mark of TOPIC, by slice. A bad line is skipped. */
export function readMarks(dir: string, topic: string) {
  const out: Record<string, any[]> = {};
  let text;
  try {
    text = readFileSync(join(topicDir(dir, topic), "marks.jsonl"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`watch: reading the marks: ${(e as Error).message}`);
    return out;
  }
  for (const line of text.split("\n")) {
    try {
      const m = JSON.parse(line);
      if (m && MARKS.includes(m.mark) && /^\d+$/.test(String(m.slice))) (out[String(m.slice)] ??= []).push(m);
    } catch {
      // fallback: a torn or foreign line is not a mark
    }
  }
  return out;
}

/** Append a mark (one line: an append never loses another writer's). */
export function writeMark(
  dir: string,
  topic: string,
  m: {
    slice: string;
    mark: string;
    at: string;
    until?: string | null;
    ask?: string | null;
    note?: string | null;
  },
) {
  mkdirSync(topicDir(dir, topic), { recursive: true });
  const clean = Object.fromEntries(Object.entries(m).filter(([, v]) => v !== null && v !== undefined));
  appendFileSync(join(topicDir(dir, topic), "marks.jsonl"), `${JSON.stringify(clean)}\n`);
}

/** The topic's state file, or null. */
export function readState(dir: string, topic: string) {
  try {
    return JSON.parse(readFileSync(join(topicDir(dir, topic), "state.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`watch: reading the state: ${(e as Error).message}`);
    return null;
  }
}

/** The state after a reading: its time, the reset, each pending action and since when. Pure. */
export function nextState(
  prev: any,
  d: ReturnType<typeof decide>,
  now: number,
  clockFrom: number | null,
  { raise = false, idle = {} }: { raise?: boolean; idle?: Record<string, IdleReading> } = {},
) {
  const actions: Record<string, { action: string; since: string }> = {};
  for (const w of d.workers) {
    if (w.action === "none") continue;
    const before = prev?.actions?.[w.n];
    actions[w.n] = { action: w.action, since: before?.action === w.action ? before.since : iso(now) };
  }
  let findings = Array.isArray(prev?.findings) ? prev.findings : [];
  if (raise && d.finding && !d.finding.raised) findings = [...findings, d.finding.key].slice(-20);
  const handoffs: Record<string, string> = { ...(prev?.handoffs ?? {}) };
  const handoffsUnread: Record<string, string> = { ...(prev?.handoffsUnread ?? {}) };
  if (raise)
    for (const w of d.workers)
      if (
        w.action === "handoff" &&
        "handoffAt" in w &&
        w.handoffAt &&
        !("raisedUnread" in w && w.raisedUnread)
      ) {
        handoffs[w.n] = String(w.handoffAt);
        handoffsUnread[w.n] = String(w.handoffAt);
      }
  return {
    lastReadingAt: iso(now),
    clockFrom: clockFrom === null ? null : iso(clockFrom),
    actions,
    findings,
    handoffs,
    handoffsUnread,
    idle,
  };
}

/** The state after `--handoff <slice>` read slice N's hand-off of AT: raised, and read (RISA-3316). Pure. */
export function stateAfterRead(prev: any, n: string, at: string) {
  const handoffsUnread: Record<string, string> = { ...(prev?.handoffsUnread ?? {}) };
  delete handoffsUnread[n];
  return { ...(prev ?? {}), handoffs: { ...(prev?.handoffs ?? {}), [n]: at }, handoffsUnread };
}

function writeState(dir: string, topic: string, state: any) {
  try {
    mkdirSync(topicDir(dir, topic), { recursive: true });
    const file = join(topicDir(dir, topic), "state.json");
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    // Watching never hurts the work: reported, not thrown.
    console.error(`watch: writing the state: ${(e as Error).message}`);
  }
}

/** macOS's last wake (sysctl kern.waketime), or null; RISA_WATCH_WAKE=off: none. */
function wakeTime(env: NodeJS.ProcessEnv) {
  if (env.RISA_WATCH_WAKE === "off") return null;
  try {
    const out = execFileSync("sysctl", ["-n", "kern.waketime"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const sec = Number(/sec = (\d+)/.exec(out)?.[1]);
    return sec > 0 ? sec * 1000 : null;
  } catch {
    // fallback: no kern.waketime (not macOS): no wake time
    return null;
  }
}

/**
 * Each headless slice's oldest unread message's `sentAt`, by number (RISA-3078), from its
 * record's own mailbox under MAIN: live or ended (RISA-3016; watchFacts reads it only for a
 * headless one). A moved checkout's mailbox is listed only when its note says it may hold one
 * (messages.ts mayHold); on a hub that can't serve (HubDown) the slice's is left out and
 * named in LEFTOUT with the error. Any other failure is thrown: it fails the reading (rule 7).
 */
export function readUnreadMail(
  slices: { n: string; name: string }[],
  records: { name: string; record: any }[],
  { main, env, now }: { main: string; env: NodeJS.ProcessEnv; now: number },
) {
  const unread: Record<string, string> = {};
  const leftOut: { slice: string; error: string }[] = [];
  for (const s of slices) {
    const rec = records.find((r) => r.name === `slice-${s.name}`);
    if (!rec) continue;
    const who = rec.record.started ? { session: rec.name, started: rec.record.started } : null;
    const box = sessionMailbox(main, rec.name, env);
    if (!mayHold(box, now)) continue;
    try {
      // A missing mailbox lists none (messages.ts).
      const oldest = listMessages(box, { now }).find((m: any) => !isShownTo(m, who));
      if (oldest?.sentAt) unread[s.n] = oldest.sentAt;
    } catch (e) {
      if ((e as Error).name !== "HubDown") throw e;
      leftOut.push({ slice: s.name, error: (e as Error).message });
    }
  }
  return { unread, leftOut };
}

/** The slices whose unread mail the hub couldn't give, in one line. Pure. */
const sayLeftOut = (leftOut: { slice: string; error: string }[]) =>
  `couldn't read the unread mail of ${leftOut.map((l) => l.slice).join(", ")} (left out): ${leftOut[0].error}`;

/** Whether a worktree has a merge under way. */
function mergingIn(dir: string) {
  try {
    execFileSync("git", ["-C", dir, "rev-parse", "-q", "--verify", "MERGE_HEAD"], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    return true;
  } catch (e) {
    // Exit 1: no MERGE_HEAD, no merge under way.
    if ((e as { status?: number }).status !== 1)
      console.error(`watch: reading MERGE_HEAD: ${(e as Error).message}`);
    return false;
  }
}

/** Whether HEAD is already in the topic's PRD branch (read in DIR); false on any error. */
function mergedInto(dir: string, head: string, topic: string) {
  try {
    execFileSync(
      "git",
      ["-C", dir, "merge-base", "--is-ancestor", head, branchKinds().branch("prd", topic)],
      {
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    return true;
  } catch (e) {
    // Exit 1: not an ancestor.
    if ((e as { status?: number }).status !== 1)
      console.error(`watch: reading whether a hand-off's head is merged: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Whether each slice's branch is merged into the topic's PRD branch (sessions/slice-merged.ts,
 * the reading the slice budget shares), by number, and the
 * slices whose merge git couldn't read, each with git's error and counted not merged
 * (RISA-2796): the watch says so rather than reading a failure as "not merged".
 */
export function readBranchesMerged(slices: { n: string; name: string; dir: string }[], topic: string) {
  const merged: Record<string, boolean> = {};
  const unread: { slice: string; error: string }[] = [];
  for (const s of slices) {
    const r = readBranchMerged(s.dir, branchKinds().branch("prd", topic));
    merged[s.n] = r.merged;
    if (r.error !== null) unread.push({ slice: s.name, error: r.error });
  }
  return { merged, unread };
}

/**
 * Whether HEAD, DIR's tip on BRANCH, is in PRD (an ancestor) with commits past its fork, the
 * oldest commit of BRANCH's reflog (RISA-4468): merged by a fast-forward or inside another
 * merge, which readBranchMerged doesn't count. A fresh branch, its tip still its fork, isn't.
 * False on any error or with no reflog.
 */
export function readTipMerged(dir: string, head: string, branch: string, prd: string) {
  try {
    const git = (args: string[]) =>
      execFileSync("git", ["-C", dir, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    const fork = git(["log", "-g", "--format=%H", `refs/heads/${branch}`])
      .split("\n")
      .pop();
    if (!fork || fork === head) return false;
    git(["merge-base", "--is-ancestor", head, prd]);
    return true;
  } catch {
    // fallback: not an ancestor (exit 1), detached or unreadable: not merged
    return false;
  }
}

/**
 * When DIR's slice branch last merged into the topic's PRD branch (ms), or null: the newest
 * merge commit on the PRD branch's first-parent chain naming, as a later parent, a commit
 * on HEAD's first-parent chain (an earlier tip of the slice, before a fix round's merge and
 * commits; RISA-2645). Both bounded by the slice's fork, the oldest commit of its branch's
 * reflog (where it was created): a slice cut from a merged slice's branch has that slice's
 * merge below its fork, not its own (RISA-2666). Reads the newest 200 of each. Null with no
 * branch or reflog, and on any error.
 */
export function sliceMergedAt(dir: string, topic: string) {
  try {
    const git = (args: string[]) =>
      execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const ref = git(["symbolic-ref", "-q", "HEAD"]).trim();
    const fork = git(["log", "-g", "--format=%H", ref]).trim().split("\n").pop();
    if (!fork) return null;
    const chain = new Set(
      git(["rev-list", "--first-parent", "-n", "200", "HEAD", `^${fork}`])
        .split("\n")
        .filter(Boolean),
    );
    const merges = git([
      "log",
      "--first-parent",
      "--merges",
      "-n",
      "200",
      "--format=%ct %P",
      branchKinds().branch("prd", topic),
      `^${fork}`,
    ]);
    for (const l of merges.split("\n")) {
      const [ct, , ...later] = l.trim().split(" ");
      if (later.some((p: string) => chain.has(p))) return Number(ct) * 1000;
    }
    return null;
  } catch {
    // fallback: no branch or reflog, or no PRD branch to read: no earlier merge
    return null;
  }
}

/**
 * DIR's HEAD and the commit its passing check record names (the first word of the
 * `*-checked` marker in its git dir, which `check` writes on a pass), each null when
 * unreadable (RISA-2557). One git call (RISA-3417).
 */
export function checkedHeadOf(dir: string) {
  let head: string | null = null;
  let gitDir: string | null = null;
  try {
    const out = execFileSync("git", ["-C", dir, "rev-parse", "HEAD", "--absolute-git-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    [head = null, gitDir = null] = out.trim().split("\n");
  } catch {
    // fallback: no commit, or no repo: neither known
  }
  let checked = null;
  try {
    const marker = gitDir ? readdirSync(gitDir).find((f: string) => f.endsWith("-checked")) : undefined;
    if (gitDir && marker) checked = readFileSync(join(gitDir, marker), "utf8").trim().split(/\s+/)[0] || null;
  } catch {
    // fallback: no readable check marker: no record
  }
  return { head: head || null, checked };
}

/**
 * One reading: gather, decide, write the state. Never throws on a failed write.
 */
export function reading({
  topic,
  env,
  now = Date.now(),
  raise = false,
}: {
  topic: string;
  env: NodeJS.ProcessEnv;
  now?: number;
  raise?: boolean;
}) {
  const settings = settingsFrom(env);
  const sessionsDir = env.RISA_SESSIONS_DIR ?? "";
  const loops = dirname(sessionsDir);
  const watchDir = env.RISA_WATCH_DIR || join(loops, ".watch");
  const asksDir = env.RISA_ASKS_DIR || join(loops, ".asks");
  const live: Map<number, string> = new Map();
  const ownSlice = new RegExp(`^${escapeRe(topic)}-\\d+$`);
  const read = readRecords(sessionsDir);
  const probe = passProbe(read, now);
  const records = read.map(({ name, record }: any) => ({
    name,
    record,
    live: recordLive(record, { now, probe }),
    rotating: rotatingNow(sessionsDir, name, record, now),
  }));
  for (const { name, record, live: up } of records) if (up) live.set(record.pid, name);
  const facts = workerFacts({
    loops,
    sessionsDir,
    leaseRoot: env.RISA_LEASE_ROOT || join(loops, ".lease"),
    browserRoot: env.RISA_BROWSER_LEASES || undefined,
    live: (session, pid) => live.get(pid) === session,
    records,
    now,
    // Its own topic's worktrees alone, the orchestrator's with no git (RISA-3417): watchFacts
    // reads no other, and only the orchestrator's heartbeats from its own.
    only: (name: string) => name === topic || ownSlice.test(name),
    progress: (name: string) => name !== topic,
  });
  let plan: Record<string, string> = {};
  try {
    plan = planStates(readFileSync(join(loops, topic, "plans", `${topic}-plan.md`), "utf8"));
  } catch (e) {
    // No plan: no _Status_ states.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`watch: reading the plan's status: ${(e as Error).message}`);
  }
  let asks: any[] = [];
  try {
    asks = listAsks(asksDir).filter((a) => a.topic === topic && awaitsAnswer(a));
  } catch (e) {
    // No asks folder: none known.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`watch: reading the asks: ${(e as Error).message}`);
  }
  const merging: Record<string, boolean> = {};
  for (const f of facts)
    if (f.branch.startsWith(branchKinds().branch("slice", topic, ""))) merging[f.name] = mergingIn(f.dir);
  const handoffs: Record<string, any> = {};
  const handoffsMerged: Record<string, boolean> = {};
  const slices: { n: string; name: string; dir: string }[] = [];
  const mergedAt: Record<string, string> = {};
  const checks: Record<string, { head: string | null; checked: string | null }> = {};
  for (const f of facts) {
    const n = f.branch.startsWith(branchKinds().branch("slice", topic, ""))
      ? /-(\d+)$/.exec(f.name)?.[1]
      : undefined;
    if (n) handoffs[n] = readHandoff(dirname(loops), topic, n);
    const head = n ? handoffs[n]?.head : null;
    if (n && handoffs[n]?.final === true && head) handoffsMerged[n] = mergedInto(f.dir, head, topic);
    if (n) slices.push({ n, name: f.name, dir: f.dir });
    // Only read for a final hand-off with no line of its own (RISA-2645): a fix round's stop.
    const h = n ? handoffs[n] : null;
    if (n && h?.final === true && h.via !== "handback" && !isFinal(h.text, n)) {
      const t = sliceMergedAt(f.dir, topic);
      if (t !== null) mergedAt[n] = iso(t);
    }
    if (n) checks[n] = checkedHeadOf(f.dir);
  }
  const { merged: branchesMerged, unread } = readBranchesMerged(slices, topic);
  // Read only where a lost hand-off could follow (RISA-4468): checked or headless, no final
  // hand-off of HEAD, the branch not merged.
  const tipsMerged: Record<string, boolean> = {};
  for (const f of facts) {
    const n = slices.find((s) => s.name === f.name)?.n;
    const head = n ? checks[n]?.head : null;
    if (!n || !head || branchesMerged[n] === true) continue;
    if (handoffs[n]?.final === true && handoffs[n].head === head) continue;
    if (checks[n]?.checked !== head && !f.headless) continue;
    tipsMerged[n] = readTipMerged(f.dir, head, f.branch, branchKinds().branch("prd", topic));
  }
  // A row saying done on a branch not merged now (RISA-2151): when it merged once, the row is stale.
  for (const s of slices)
    if (
      mergedAt[s.n] === undefined &&
      branchesMerged[s.n] !== true &&
      /handed off|merged/i.test(plan[s.n] ?? "")
    ) {
      const t = sliceMergedAt(s.dir, topic);
      if (t !== null) mergedAt[s.n] = iso(t);
    }
  const mail = readUnreadMail(slices, records, { main: dirname(loops), env, now });
  // The jobs (dispatch/job.ts), each one's state read: a slice's own running one counts as
  // running (RISA-1496); one whose runner is gone reads lost. Unreadable: none.
  let jobs: ReturnType<typeof liveJobs> = [];
  try {
    jobs = liveJobs(readJobRecords(env.RISA_JOBS_DIR || join(loops, ".jobs")), runnerAlive);
  } catch (e) {
    // No jobs folder: no jobs.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`watch: reading the jobs: ${(e as Error).message}`);
  }
  const prev = readState(watchDir, topic);
  const { clockFrom, gapSeconds } = readingClock(prev, now, settings.sleepGapSec, wakeTime(env));
  // What a slice left running as its turn ended (RISA-4641): one ps, only with such a slice.
  const idle: Record<string, IdleReading> = {};
  let table: ReturnType<typeof readProcesses> | null = null;
  for (const s of slices) {
    const f = facts.find((x) => x.name === s.name);
    const left = f ? leftRunning(f) : null;
    if (!left) continue;
    const kept = readIdle({
      roots: left.pids,
      table: (table ??= readProcesses()),
      prev: prev?.idle?.[s.n] ?? null,
      from: Math.max(left.endedAt, clockFrom ?? 0),
      now,
    });
    if (kept) idle[s.n] = kept;
  }
  const { workers, orchestrator } = watchFacts({
    topic,
    facts,
    plan,
    asks,
    merging,
    handoffs,
    handoffsMerged,
    branchesMerged,
    tipsMerged,
    mergedAt,
    jobs,
    checks,
    unread: mail.unread,
    idle,
  });
  const data = readData({
    runLog: env.RISA_RUN_LOG || join(loops, ".run-log.jsonl"),
    checkLog: env.RISA_CHECK_LOG || join(loops, ".check-times.log"),
    flakeLog: "",
  } as Parameters<typeof readData>[0]);
  const d = decide({
    now,
    workers,
    orchestrator,
    marks: readMarks(watchDir, topic),
    usual: usualTime(data, { kind: "slice", branchKind: "slice" }),
    settings,
    clockFrom,
    askOpen: (id) => {
      try {
        const a = getAsk(asksDir, id);
        return a ? awaitsAnswer(a) : false;
      } catch (e) {
        console.error(`watch: reading ask ${id}: ${(e as Error).message}`);
        return true;
      }
    },
    raised: Array.isArray(prev?.findings) ? prev.findings : [],
    handoffsRaised: prev?.handoffs ?? {},
    handoffsUnread: prev?.handoffsUnread ?? {},
  });
  writeState(watchDir, topic, nextState(prev, d, now, clockFrom, { raise: raise && hasAction(d), idle }));
  return {
    topic,
    at: iso(now),
    clockFrom: clockFrom === null ? null : iso(clockFrom),
    gapSeconds,
    unread,
    mailLeftOut: mail.leftOut,
    ...d,
  };
}

/** The reading as text. */
export function formatReading(r: ReturnType<typeof reading>) {
  const lines = [`WATCH ${r.topic} (state, action, why)`];
  if (r.gapSeconds !== null) lines.push(`clocks reset: ${ago(r.gapSeconds * 1000)} since the last reading`);
  if (!r.workers.length) lines.push("no slice worktree");
  const w = Math.max(...r.workers.map((x) => x.name.length), 4);
  for (const x of r.workers)
    lines.push(`${x.name.padEnd(w)}  ${x.state.padEnd(11)}  ${x.action.padEnd(7)}  ${x.reason}`.trimEnd());
  if (r.orchestrator) lines.push(`orchestrator: ${r.orchestrator.state}`);
  if (r.finding) lines.push(`finding${r.finding.raised ? " (raised)" : ""}: ${r.finding.text}`);
  if (r.unread?.length) lines.push(sayUnread(r.unread));
  if (r.mailLeftOut?.length) lines.push(sayLeftOut(r.mailLeftOut));
  return `${lines.join("\n")}\n`;
}

function usage(why: string) {
  console.error(`watch: ${why}
usage: ${toolCmd.prd} watch [<topic>] [--json] [--wait [--timeout <s>]]
       ${toolCmd.prd} watch [<topic>] --mark <slice> nudged|replied|restarted|left|asked [--until <ISO|+30m>] [--ask <id>] [--note <text>]
       ${toolCmd.prd} watch [<topic>] --handoff <slice>`);
  process.exit(2);
}

async function main(argv: string[]) {
  const [topic, ...rest] = argv;
  if (!topic || topic.startsWith("-")) usage("name a topic");
  let json = false;
  let wait = false;
  let timeout = 14_400;
  let mark: string[] | null = null;
  let handoff: string | null = null;
  const opt: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--json") json = true;
    else if (a === "--wait") wait = true;
    else if (a === "--timeout") timeout = Number(rest[++i]);
    else if (a === "--mark") mark = [rest[++i], rest[++i]];
    else if (a === "--handoff") handoff = rest[++i] ?? "";
    else if (["--until", "--ask", "--note"].includes(a)) opt[a.slice(2)] = rest[++i];
    else usage(`unknown argument ${a}`);
  }
  const env = process.env;
  if (!env.RISA_SESSIONS_DIR) usage("RISA_SESSIONS_DIR must be set");
  const watchDir = env.RISA_WATCH_DIR || join(dirname(env.RISA_SESSIONS_DIR ?? ""), ".watch");

  if (handoff !== null) {
    const n = /^(?:.*-)?(\d+)$/.exec(handoff)?.[1];
    if (!n) usage(`--handoff takes a slice number, not ${handoff || "nothing"}`);
    const mainDir = dirname(dirname(env.RISA_SESSIONS_DIR ?? ""));
    const h = readHandoff(mainDir, topic, String(n));
    if (!h) {
      console.error(`watch: ${topic}-${n} has no hand-off`);
      return 1;
    }
    process.stdout.write(
      `hand-off of ${topic}-${n}${h.final === true ? "" : " (not final: its last turn)"}\nat: ${h.at ?? "?"}\nhead: ${h.head ?? "?"}\n\n${String(h.text ?? "").trimEnd()}\n`,
    );
    // The earlier hand-offs of the same head it replaced (RISA-3010), newest first.
    for (const e of Array.isArray(h.earlier) ? h.earlier : [])
      process.stdout.write(`\nearlier hand-off (${e?.at ?? "?"})\n\n${String(e?.text ?? "").trimEnd()}\n`);
    // A Sonnet slice whose check failed twice reruns, whatever its hand-off says (RISA-3285).
    const due = rerunDuePath(mainDir, topic, String(n), env);
    if (existsSync(due) && !redoModel(mainDir, topic, String(n), env)) {
      const starts = readFileSync(due, "utf8").split("\n").filter(Boolean).join(", ");
      process.stdout.write(
        `\nthe check failed twice (${starts}): run ${toolCmd.prd} slice ${topic} ${n} --redo check-failed-twice\n`,
      );
    }
    // A final hand-off releases the slice's stack (RISA-3108): quiet with none.
    if (h.final === true) {
      const down = stackDownAtHandoff(mainDir, topic, String(n));
      if (down.said) (down.failed ? console.error : console.log)(`\n${down.said}`);
    }
    // Read is raised: --wait won't return on it again.
    if (h.final === true && h.at)
      writeState(watchDir, topic, stateAfterRead(readState(watchDir, topic), String(n), String(h.at)));
    return 0;
  }

  if (mark) {
    const [slice, what] = mark;
    const n = /^(?:.*-)?(\d+)$/.exec(slice ?? "")?.[1];
    if (!n) usage(`--mark takes a slice number, not ${slice ?? "nothing"}`);
    if (!MARKS.includes(what ?? "")) usage(`--mark takes ${MARKS.join(", ")}, not ${what ?? "nothing"}`);
    const now = Date.now();
    const until =
      what === "left" ? (parseUntil(opt.until, now) ?? iso(now + settingsFrom(env).leftMin * MIN)) : null;
    if (what === "left" && opt.until && !parseUntil(opt.until, now))
      usage(`--until ${opt.until}: not a time`);
    if (opt.ask && !/^[aq]\d+$/.test(opt.ask)) usage(`--ask ${opt.ask}: not an ask id`);
    const before =
      what === "restarted" && readMarks(watchDir, topic)[String(n)]?.find((m) => m.mark === "restarted");
    if (before) {
      console.error(
        `watch: ${topic}-${n} was restarted once already (${before.at}): a second restart is refused; leave it or ask`,
      );
      return 1;
    }
    writeMark(watchDir, topic, {
      slice: String(n),
      mark: String(what),
      at: iso(now),
      until,
      ask: what === "asked" ? (opt.ask ?? null) : null,
      note: opt.note ?? null,
    });
    console.log(`${topic}-${n}: ${what}${until ? ` until ${until}` : ""}`);
    return 0;
  }

  const deadline = Date.now() + timeout * 1000;
  for (;;) {
    const r = reading({ topic, env, raise: wait });
    // A hand-off raised and unread wakes it, raised before it started or since (RISA-3316).
    if (!wait || hasAction(r, true)) {
      process.stdout.write(json ? `${JSON.stringify(r, null, 2)}\n` : formatReading(r));
      return 0;
    }
    const left = deadline - Date.now();
    if (left <= 0) {
      console.error(`watch: nothing to act on in ${timeout}s`);
      return 75;
    }
    await new Promise((res) => setTimeout(res, Math.min(left, settingsFrom(env).pollSec * 1000)));
  }
}

if (isMain(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
