// The start watch as a step of the tick (cut from steps.ts, RISA-5075): each opened session request is
// confirmed, reopened (back to pending, for the request step) or failed (sessions' watchDecision), and the
// asker hears in its mailbox of a failed one, of a refused one whose session came up after all, and of a
// confirmed one it asked the coordinator for. It runs
// through a usage limit and on another machine's home: its confirm and fail open nothing.
import {
  WATCH_LATE_MS,
  askerOf,
  isAsked,
  isLead,
  readPending,
  readAllRequests,
  recordLive,
  requestNotice,
  watchDecision,
} from "../sessions/door.ts";
import { thisMachine } from "../store/live-backend.ts";
import { processOf } from "../shared/processes.ts";
import type { StepDoor, WatchDue } from "./step-door.ts";
import { stepDoor } from "./step-door.ts";
import type { Mode, Say, Step, StepFacts } from "./step.ts";

type Request = ReturnType<typeof readAllRequests>[number];
type Watch = NonNullable<Parameters<typeof watchDecision>[0]>;

export interface WatchFacts {
  requests: Request[];
  /** The other machines' whose askers were never told. */
  left?: Request[];
  sessions: NonNullable<Watch["sessions"]>;
  claims: NonNullable<Watch["claims"]>;
  /** Whether a process can be read here: false when ps fails even on this one. */
  inspected: boolean;
  now: number;
}

const isWatched = (r: Request) => r.state === "opened" && !!r.openingAt && !r.confirmedAt;

/** Whether R's asker has waited for its outcome for as long as a watch may run late, at NOW. */
const isLeft = (r: Request, now: number) =>
  !!r.untold &&
  now - Math.max(...[r.doneAt, r.confirmedAt, r.liveToldAt].map((at) => Date.parse(at ?? "") || 0)) >
    WATCH_LATE_MS;

/** What the decision is made from; no claim and no process is read with no request to watch. */
function readWatch({ p, g, env, mode }: StepFacts): WatchFacts {
  const all = readAllRequests(p.requests);
  const here = thisMachine(env);
  const requests = all.filter((r) => (r.machine ?? here) === here);
  const watched = requests.filter(isWatched);
  const claims = watched.flatMap((r) => {
    const c = readPending(p.sessions, r.session);
    if (!c) return [];
    // Sampled now, not at the tick's start: ps's elapsed time is counted from the clock read
    // with it, and a tick's `now` minutes old makes a live wrapper read as another process.
    const at = Date.now();
    const live = recordLive({ pid: c.pid, started: c.started }, { now: at });
    return [{ name: r.session, pid: c.pid, started: c.started, live }];
  });
  return {
    requests,
    // Another machine's, left untold past any watch of its own: the machine that leads the project tells of it.
    left: mode.notLead ? [] : all.filter((r) => !requests.includes(r) && isLeft(r, g.facts.now)),
    sessions: g.records.map((r) => ({ name: r.name, record: r.record, live: r.live })),
    claims,
    inspected: !watched.length || processOf(process.pid) !== null,
    now: g.facts.now,
  };
}

const second = (at: string | undefined) => Math.floor(Date.parse(at ?? "") / 1000);

/**
 * What the step does. `up`: the refused requests with an asker to tell whose session came up after all (r14), its
 * record live and started at or after the request's openingAt (the opener ran), not yet told. `untold`: those whose
 * asker an earlier tick was cut off from telling, or couldn't. `due`: what
 * the watch says of each opened one, its waits left out, a retry too unless RETRY. A process table that
 * can't be read leaves every liveness unknown: only a confirm, which needs none, applies (RISA-2208). Pure.
 */
export function watchPlan(
  { requests, left = [], sessions, claims, inspected, now }: WatchFacts,
  { retry }: { retry: boolean },
): { left: Request[]; untold: Request[]; up: Request[]; due: WatchDue[] } {
  const cameUp = (r: Request) =>
    sessions.some(
      (x) =>
        x.name === r.session &&
        x.live &&
        second(x.record?.started) >= second(r.openingAt) &&
        // Another request's, opened under the name since, has its own role and mark.
        isAsked(r, { ...x.record, name: x.name, live: true }) &&
        (!isLead(r) || x.record.leadRequest === r.id),
    );
  const decided = watchDecision({ requests: requests.filter(isWatched), sessions, claims, now });
  return {
    left,
    untold: requests.filter((r) => r.untold),
    up: requests.filter(
      (r) => r.state === "refused" && !r.closed && askerOf(r) && r.openingAt && !r.liveToldAt && cameUp(r),
    ),
    due: decided.filter(
      (d) => d.action !== "wait" && (retry || d.action !== "retry") && (inspected || d.action === "confirm"),
    ),
  };
}

/** Tells of a request that failed: its asker's mailbox, and a notice for its requester. */
function sayFailed({ request, why }: WatchDue, now: number, door: StepDoor, say: Say) {
  if (isLead(request)) {
    const left = door.dropLead(request);
    if (left !== null) say(`  the lead's row may still be on the hub: ${left}`);
  }
  if (askerOf(request)) door.tell(request, { outcome: "failed", why }, say);
  try {
    door.notice(requestNotice(request, { opened: false, failed: true, why }), now);
  } catch (e) {
    // The requester reads it in `session requests`.
    const noticeFailed = e instanceof Error ? e.message : String(e);
    say(`  its notice failed: ${noticeFailed}`);
    try {
      door.settleRequest(request.id, { state: "failed", why, noticeFailed, now });
    } catch (err) {
      // fallback: the request is gone; only its note is lost
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        say(
          `steps: settling request ${request.id} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
  }
}

/** What D's asker is told of it: that it failed, or, where it asked the coordinator, that it is up. */
function untoldOf({ action, request, ended }: WatchDue): Request["untold"] {
  if (action === "fail" && askerOf(request)) return "failed";
  return action === "confirm" && request.askedAt ? (ended ? "ended" : "opened") : undefined;
}

type Facts = Pick<WatchFacts, "inspected" | "now"> & Pick<Mode, "dryRun">;

/** Applies the plan through DOOR, or says what it would on a dry run. Returns whether it wrote anything. */
export function actOnWatch(
  { left, untold, up, due }: ReturnType<typeof watchPlan>,
  { inspected, now, dryRun }: Facts,
  door: StepDoor,
  say: Say,
): boolean {
  if (!dryRun)
    for (const r of [...untold, ...left]) {
      if (left.includes(r) && !door.takeUntold(r.id, r.untold)) continue;
      say(`session watch ${r.id}: its asker is told now`);
      door.tell(r, { outcome: r.untold!, why: r.why }, say);
    }
  for (const r of up) {
    if (dryRun) {
      say(`session watch ${r.id}: would tell ${askerOf(r)} ${r.session} came up after all`);
      continue;
    }
    say(`session watch ${r.id}: refused, but ${r.session} came up after all`);
    // A lead's row was taken back with its refusal, and nothing would keep it.
    const unkept = isLead(r) ? door.putLead({ ...r, retried: undefined, openingAt: undefined }, now) : null;
    if (unkept !== null) {
      // Not told, so the next tick tries again: with no row it could save no charter, nor come back.
      say(`  ${r.session} is up with no open lead of its own: ${unkept}`);
      continue;
    }
    // Stamped even when the send fails (tellFailed says so): told once.
    door.markRequest(r.id, { liveToldAt: new Date(now).toISOString(), untold: "up" });
    door.tell(r, { outcome: "up" }, say);
  }
  if (dryRun) {
    for (const d of due)
      say(`session watch ${d.request.id}: would ${d.action} ${d.request.session} (${d.why})`);
    return false;
  }
  if (!inspected) say("session watch: the process table can't be read; only confirms apply");
  const told = due.map((d) => ({ ...d, untold: untoldOf(d) }));
  const done = told.length ? door.applyWatch(told, now) : [];
  for (const d of done) {
    say(
      `session watch ${d.request.id}: ${d.action === "retry" ? "reopens" : `${d.action}s`} ${d.request.session} (${d.why})`,
    );
    if (d.action === "fail") sayFailed(d, now, door, say);
    const outcome = untoldOf(d);
    if (d.action === "confirm" && outcome) door.tell(d.request, { outcome }, say);
  }
  return done.length > 0 || up.length > 0 || untold.length > 0 || left.length > 0;
}

/** Returns whether it wrote anything. */
export const watchStep: Step = {
  name: "session watch",
  runs: (mode) => !mode.hubDown,
  fails: "said",
  step(facts, _earlier, say) {
    const { limited, workOff, paused, dryRun } = facts.mode;
    const read = readWatch(facts);
    // A due retry is a reopen: it waits behind a limit, a pause (RISA-2574) and another machine's home.
    const plan = watchPlan(read, { retry: !limited && !workOff && !paused });
    return actOnWatch(plan, { ...read, dryRun }, stepDoor(facts), say);
  },
};
