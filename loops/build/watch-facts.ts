// What the watch knows of each slice (RISA-5043): one value a slice, from what was gathered. Values in,
// values out: no record, mailbox, job or log is read here.
//
// A headless slice (a live `slice-<topic>-<n>` record): its session's own heartbeat is its agent, so it
// is never unknown, and it is stopped only once its session is gone: its record `ended`, or not live
// (RISA-3016). A record is live only while the provider's daemon has its row (RISA-3453, RISA-3458): its
// pid alone may be a husk kept by a child it left, and such a child is never its command. A working
// in-session agent in the worktree of a gone session (the slice respawned `--continue`) reads by the
// subagent rules until that agent's stop is recorded (RISA-2778).
//
// A subagent whose stop is recorded isn't stopped while the slice's own job runs (a check runs outside
// the agent's process tree), nor with work after its stop: a live process in its worktree, a call, a
// commit or a change (RISA-1496). A wait it declared (`risa job watch`) is kept apart (RISA-1708).
//
// A lost hand-off (RISA-2557): the session gone, no job, wait or hand-off writer of its own running and no final hand-off
// of HEAD, where a check passed on HEAD or the slice was headless (RISA-2752, RISA-2417). Not one whose
// branch or tip is in the topic's already (RISA-4468), nor one its row says is done.
import { branchKinds, toolCmd } from "../config/config.ts";
import { restartLine } from "../sessions/door.ts";
import type { IdleReading } from "./idle-command.ts";
import { iso, ms } from "./watch-settings.ts";

/** What the watch reads of a worktree and its workers, as the front hands it in. */
export type WorkerFacts = {
  name: string;
  dir: string;
  branch: string;
  agents: {
    session: string;
    agent: string | null;
    firstAt: string | null;
    lastActivityAt: string | null;
    stoppedAt: string | null;
    running: unknown[];
  }[];
  headless: { name: string; live: boolean; started: string | null; rotating: boolean } | null;
  unknown: boolean;
  lastActivityAt: string | null;
  lastProgressAt: string | null;
  /** Its unfinished calls (`source: "call"`) and the live processes in its folder, which alone have a pid. */
  running: {
    source: string;
    pid?: number;
    agent?: string | null;
    command?: string | null;
    tool?: string | null;
  }[];
  leases: { kind: string; waiting?: boolean }[];
  changes: string[];
};

/**
 * Whether a slice's _Status_ row says it is done (handed off or merged), a stale row aside: one
 * whose branch merged once and moved past that merge since counts for nothing (RISA-2151). Pure.
 */
export function statusDone(w: { status: string | null; statusStale?: boolean }) {
  return Boolean(w.status && /handed off|merged/i.test(w.status)) && !w.statusStale;
}

export const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a changed path is a migration (a risky step to restart over). */
const isMigration = (p: string) => /(^|\/)(migrations|drizzle)\//.test(p);

/**
 * The watch's facts for TOPIC, from the worker reader's. Pure.
 *   `asks`: the open questions of the topic; `handoffs`: each slice's hand-off file, by number;
 *   `writers`: what each slice's hand-off writer is at (handoff-writer.ts), by number;
 *   `handoffsMerged`: whether each slice's hand-off `head` is in its PRD branch, by number;
 *   `branchesMerged`: whether each slice's branch tip is merged into its PRD branch, by number;
 *   `tipsMerged`: whether each slice's tip, with commits past its fork, is in its PRD branch
 *   (readTipMerged: a fast-forward or another slice's merge took it, RISA-4468), by number;
 *   `mergedAt`: when each slice's branch last merged into its PRD branch (ISO), by number;
 *   `jobs`: the job records, each one's state read;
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
  facts: WorkerFacts[];
  plan: Record<string, string>;
  asks: any[];
  merging?: Record<string, boolean>;
  handoffs?: Record<string, any>;
  writers?: Record<string, { writing: boolean; said: string }>;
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
const sliceAgents = (f: WorkerFacts) => {
  const own = f.headless?.live ? f.headless.name : null;
  return f.agents.filter((a) => a.agent || (own && a.session === own));
};

/**
 * The background commands of a slice whose turn has ended, nothing else of it under way: their
 * pids and when the turn ended; null for any other slice (RISA-4641). Pure.
 */
export function leftRunning(f: WorkerFacts) {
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
    if (r.pid === undefined) return null;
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
  writers = {},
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
      !writers[n]?.writing &&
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
          ? f.running.filter((r) => r.source === "call" && r.agent && liveAgents.has(r.agent))
          : f.running
        ).map((r) => r.command ?? r.tool ?? "?"),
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
