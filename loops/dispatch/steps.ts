// Steps of the tick not yet in step.ts's shape: the push of a headless session's question, the
// keep-alive's answers and the session requests, the untrusted inbox's report, and the job tick.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAsk, listAsks, toldAt, createNotice, markPushed, pushText, toPush } from "../attention/door.ts";
import {
  coordinatorText,
  DEFAULT_MAX_BACKLOG_SESSIONS,
  fromCoordinator,
  liveState,
  machineFlavor,
  ownCall,
  readRecord,
  readRecords,
  readRequests,
  releaseScript,
  requestDecision,
  isRequestError,
  requestLine,
  requestNotice,
  sessionLabel,
  settleRequest,
  stampRequest,
} from "../sessions/door.ts";
import { DISPATCH_SESSION, KEEP_SESSION } from "../shared/dispatch-names.ts";
import { tickWords } from "./tick-jobs.ts";
import { START_GRACE_MS, TENDER_KIND, COORDINATOR_KIND, keepAnswerAction, workOffWhy } from "./keep-alive.ts";
import { processTable } from "../shared/processes.ts";
import { landerWork } from "./lander-store.ts";
import { toolCmd } from "../config/config.ts";
import { HELPER_SESSION, HERE, SETUP_TIMEOUT_MS, launchBin, launchHelper, sh } from "./base.ts";
import { frontDoor } from "../commands/launch.ts";
import { positive, readState, updateState } from "./state.ts";
import { run } from "./run.ts";
import { staleProcesses } from "./facts.ts";
import { mailboxTell, tellCoordinator, tellOnce } from "./tell.ts";
import type { Tell } from "./tell.ts";
import type { pathsOf } from "./state.ts";
import type { ProcessTable, gather } from "./facts.ts";
import type { LiveState } from "../sessions/door.ts";
import { isLateCard } from "../planning/door.ts";

type GatherRecord = ReturnType<typeof gather>["records"][number];

/**
 * The push of a headless session's question (RISA-438): the oldest open ask with
 * `push: "dispatcher"` and no `pushedAt` (attention's toPush) goes through the helper with
 * the line `ask` would have printed (the session's label, topic and text), one a tick;
 * it is marked `pushedAt` once the helper started, and a helper that didn't start is
 * tried again next tick. The tick never runs it while limited (the helper is a claude).
 * Returns whether it started one.
 */
export function pushStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  { dryRun, env, out }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void },
) {
  const [ask] = toPush(listAsks(p.asks, { owed: isLateCard }));
  if (!ask) return false;
  const record = g.records.find((r: GatherRecord) => r.name === ask.session)?.record;
  const lab = record?.kind
    ? sessionLabel({ name: ask.session, kind: record.kind, remote: record.remote ?? null }, machineFlavor())
    : "";
  // The default's time as markPushed below leaves it.
  const line = pushText(toldAt(ask, g.facts.now), lab ? `${lab} · ` : "");
  const who = ask.session ?? "a headless session";
  if (dryRun) {
    out(`push: would push ${ask.id} for ${who}: ${line}`);
    return false;
  }
  const helper = launchHelper({ main: p.main, sessions: p.sessions, line, env, run });
  if (!helper.ok) {
    const why = (helper.err || helper.out).trim().split("\n").pop() || `exit ${helper.code ?? "timeout"}`;
    out(`push: ${HELPER_SESSION} didn't start for ${ask.id} (tried again next tick): ${why}`);
    return false;
  }
  markPushed(p.asks, ask.id, g.facts.now);
  out(`push: pushed ${ask.id} (${ask.topic}) for ${who}`);
  return true;
}

/**
 * Every process's command line from PROCESSES (the tick's table, facts.ts tickProcesses), or null
 * when they can't be read. RISA_PROCESS_FILE stands in (tests).
 */
export function processLines(env = process.env, processes: () => ProcessTable = processTable) {
  try {
    if (env.RISA_PROCESS_FILE) return readFileSync(env.RISA_PROCESS_FILE, "utf8").split("\n").filter(Boolean);
    return [...processes().values()].map((r) => r.args);
  } catch (e) {
    console.error(`steps: the process list couldn't be read: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** Applies the answers to the keep-alive's own questions. */
export function settleKeepAnswers(p: ReturnType<typeof pathsOf>, out: (l: string) => void) {
  for (const [kind, entry] of Object.entries(readState(p.state).keepAlive ?? {})) {
    if (!entry.asked) continue;
    const { id } = entry.asked;
    const a = getAsk(p.asks, id);
    if (a && !a.answeredAt && !a.doneAt) continue;
    const what = a?.answeredAt ? keepAnswerAction(a.answer) : null;
    updateState(p.state, (s) => {
      const keep = (s.keepAlive ??= {});
      if (what === "open") delete keep[kind];
      else if (what === "stop") keep[kind] = { stopped: true };
      else if (keep[kind]) delete keep[kind].asked;
    });
    out(
      what === "open"
        ? `ask ${id} answered "${a?.answer}": ${kind} may be opened again`
        : what === "stop"
          ? `ask ${id} answered "${a?.answer}": ${kind} isn't kept alive until the dispatcher next starts`
          : `ask ${id} ${a?.answeredAt ? `answered "${a.answer}" (unclear)` : a ? "dismissed" : "is gone"}: asking again`,
    );
  }
}

/** A run's outcome in a line: its last line, or how it failed. */
export const resultOf = (r: { ok: boolean; code: number | null; out: string; err: string }) =>
  r.ok
    ? r.out.split("\n").pop() || "ok"
    : `failed (exit ${r.code ?? "timeout"}): ${(r.err || r.out).split("\n").pop()}`;

/**
 * Opens a hotfix of the dispatcher's own (a lone urgent item's, RISA-1659; a pin bump's,
 * RISA-3587): `hotfix <name> [--item <id>] --by <who> --open [<brief>]` through the front door of
 * the release at BIN (launchBin's loops folder). It makes the worktree, starts its session in the
 * background (a start's open path) and claims or files its item.
 * A failed one changes nothing here, so a later tick retries, and is told to the coordinator's
 * mailbox once per KEY (RISA-2257). WHAT names the work in the lines. Returns whether it opened.
 */
export function openHotfix(
  p: ReturnType<typeof pathsOf>,
  h: { name: string; by: "agent" | "coordinator"; what: string; key: string; item?: string; brief?: string },
  { bin, tell, out, now }: { bin: string; tell: Tell; out: (l: string) => void; now: number },
): boolean {
  const [door, ...doorArgs] = frontDoor(dirname(bin));
  const item = h.item ? ["--item", h.item] : [];
  const brief = h.brief ? [h.brief] : [];
  const r = run(door as string, [...doorArgs, "hotfix", h.name, ...item, "--by", h.by, "--open", ...brief], {
    cwd: p.main,
    env: ownCall(),
    timeout: SETUP_TIMEOUT_MS,
  });
  out(
    `  hotfix-${h.name} for ${h.what}: ${resultOf(r)}${r.ok ? "" : `; ${h.what} is left waiting, a later tick retries`}`,
  );
  if (r.ok) return true;
  const byHand = h.item
    ? `, or open it yourself: \`${toolCmd.prd} hotfix ${h.name} --item ${h.item} --by coordinator --open\``
    : "";
  tellOnce(
    p,
    h.key,
    [
      `The dispatcher's hotfix-${h.name} for ${h.what} didn't open: ${resultOf(r)}.`,
      `Clears: fix that; a later tick retries${byHand}.`,
    ].join("\n"),
    { tell, out, now },
  );
  return false;
}

/**
 * The oldest pending session request: opened or refused, with a notice either way, and a
 * refusal of the coordinator's told to its mailbox (TELL). Returns whether it acted.
 * A request the tick's gathered record would serve is served only when a fresh read of that
 * record (RECHECK, liveState by default) doesn't find its session ended: a rotation earlier in
 * the tick can leave the gathered one stale, and an ended one goes the open path (RISA-4513),
 * judged on a fresh process list: the gathered one may still hold its line (RISA-4537).
 */
export function requestStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    dryRun,
    env,
    out,
    starting,
    tell = mailboxTell(p, env),
    recheck = (record) => liveState(record).state,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    out: (l: string) => void;
    starting: string[];
    tell?: Tell;
    recheck?: (record: ReturnType<typeof readRecord>) => LiveState["state"];
  },
) {
  const now = g.facts.now;
  const state = readState(p.state);
  // A kept session opened moments ago counts until it is up.
  const opening = Object.entries(state.keepAlive ?? {})
    .filter(([, e]) => typeof e.openedAt === "number" && now - e.openedAt < START_GRACE_MS)
    .map(([kind]) => kind);
  const requests = readRequests(p.requests);
  const decide = (ended: string | null) =>
    requestDecision({
      requests,
      sessions: g.records.map((r: GatherRecord) => ({
        name: r.name,
        kind: r.record.kind,
        live: r.live && r.name !== ended,
        rotating: r.record.rotating === true,
        rotatingAt: r.rotatingAt,
      })),
      processes: processLines(env, g.processes),
      // The tender and the coordinator are no backlog sessions: their opens never count toward the limit.
      starting: [...starting, ...opening].filter((k) => k !== TENDER_KIND && k !== COORDINATOR_KIND),
      max: positive(env.RISA_MAX_BACKLOG_SESSIONS, DEFAULT_MAX_BACKLOG_SESSIONS),
      now,
      env,
      startGraceMs: START_GRACE_MS,
      workOff: workOffWhy(g.facts.work),
    });
  let d = decide(null);
  // Served by a gathered live record: read it again now; ended, the request is decided without it.
  const servedBy = d.action === "serve" ? d.request.session : null;
  if (
    servedBy &&
    g.records.some((r: GatherRecord) => r.name === servedBy && r.live) &&
    recheck(readRecord(p.sessions, servedBy)) === "dead"
  ) {
    staleProcesses(g.processes);
    d = decide(servedBy);
  }
  if (d.action === "none") {
    if (dryRun && d.why !== "no pending request") out(`session request: waits (${d.why})`);
    return false;
  }
  const { request } = d;
  if (dryRun) {
    out(`session request ${request.id}: would ${d.action} ${request.session} (${d.why})`);
    return false;
  }
  // A request whose session is up already is served by it: opened and confirmed at once (RISA-4453).
  const served = d.action === "serve";
  let opened = served;
  let why = d.why;
  if (d.action === "open") {
    const bin = launchBin({ main: p.main, env });
    const line = requestLine({ request, main: p.main, wrapper: releaseScript(bin, "session.sh"), sh });
    // Stamped first, so its session's start is told from any earlier one (session wait).
    // A request cancelled since this tick read it is passed over: no open, no settle (RISA-3790).
    try {
      stampRequest(p.requests, request.id, now);
    } catch (e) {
      if (!isRequestError(e)) throw e;
      out(`session request ${request.id}: skipped (${e.message})`);
      return false;
    }
    // The line is the session's background launch (session.sh --headless): it exits once the
    // session is listed, and its refusal (no start) refuses the request.
    const r = run("bash", ["-c", line], { cwd: p.main, env });
    opened = r.ok;
    // The opener's last line says why: it dies on stderr.
    const last = (t: string) =>
      t
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .pop();
    if (!r.ok) why = last(r.err) ?? last(r.out) ?? "the opener failed with no reason";
  }
  settleRequest(p.requests, request.id, {
    state: opened ? "opened" : "refused",
    ...(opened && !served ? {} : { why }),
    confirmed: served,
    now,
  });
  out(
    `session request ${request.id}: ${served ? `served (${why})` : opened ? `opened ${request.session}` : `refused (${why})`}`,
  );
  // The coordinator reads no board notice: its refused request is told to its mailbox too (RISA-2230).
  if (!opened && fromCoordinator(request))
    tellCoordinator(p, request, coordinatorText(request, { outcome: "refused", why }), { tell, out });
  try {
    createNotice(p.notices, {
      text: requestNotice(request, { opened, why }),
      session: DISPATCH_SESSION,
      minutes: 360,
      now,
    });
  } catch (e) {
    // The requester reads it in `session requests`.
    const noticeFailed = e instanceof Error ? e.message : String(e);
    out(`  its notice failed: ${noticeFailed}`);
    try {
      settleRequest(p.requests, request.id, {
        state: opened ? "opened" : "refused",
        ...(opened && !served ? {} : { why }),
        confirmed: served,
        noticeFailed,
        now,
      });
    } catch (err) {
      // fallback: the request is gone; only its note is lost
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        out(
          `steps: settling request ${d.request.id} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
  }
  return true;
}

// ---- the untrusted inbox ------------------------------------------------------------

/**
 * One report while the inbox session can't open (WHY: inboxUntrusted's line, naming the
 * folder and the command), recorded as inboxReported; a tick with it trusted clears the
 * record, so a later untrusted spell reports again. Returns whether it filed one.
 */
export function inboxReportStep(
  p: ReturnType<typeof pathsOf>,
  why: string | null,
  { dryRun, env, out }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void },
) {
  const reported = readState(p.state).inboxReported === true;
  if (!why) {
    if (reported && !dryRun)
      updateState(p.state, (s) => {
        delete s.inboxReported;
      });
    return false;
  }
  if (reported) return false;
  if (dryRun) {
    out("keep-alive inbox: would report it can't open");
    return false;
  }
  const r = run(
    "node",
    [
      join(HERE, "commands", "ask-front.ts"),
      "ask",
      "--topic",
      "dispatch",
      "--report",
      `The inbox session can't open: ${why}. Until then the dispatcher doesn't keep it open.`,
      "--session",
      KEEP_SESSION,
    ],
    { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
  );
  if (!r.ok) {
    out(`keep-alive inbox: filing the report failed: ${(r.err || r.out).split("\n").pop()}`);
    return false;
  }
  updateState(p.state, (s) => {
    s.inboxReported = true;
  });
  out("keep-alive inbox: reported it can't open");
  return true;
}

// ---- the job tick ----------------------------------------------------------------

/**
 * The job tick (jobs/tick.ts, RISA-1202): `job.ts tick` with tick-jobs.ts tickWords
 * (and --dry-run on a dry tick) in the main checkout, each line it prints logged as
 * `jobs: <line>`; one that fails is one line, never the tick's failure.
 */
export function jobStep(
  p: ReturnType<typeof pathsOf>,
  { dryRun, env, out }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void },
) {
  const args = [
    join(HERE, "jobs", "job.ts"),
    "tick",
    ...tickWords({ env, cwd: p.main }),
    ...(dryRun ? ["--dry-run"] : []),
  ];
  const r = run("node", args, { cwd: p.main, env });
  for (const l of r.out.split("\n")) if (l.trim()) out(`jobs: ${l}`);
  if (!r.ok)
    out(`jobs: the job tick failed (exit ${r.code ?? "timeout"}): ${r.err.split("\n").pop() || "no output"}`);
}

// ---- the lander tick ---------------------------------------------------------------

/** The lander tick's own limit (fix-lander, PRD _The switch_): 90 seconds. */
export const LANDER_TIMEOUT_MS = 90_000;

/**
 * The lander tick (fix-lander, PRD _The switch_): `dispatch/lander.ts tick --drain <DRAIN>` (and
 * --dry-run on a dry tick) of this release, in the main checkout, with its own limit
 * (TIMEOUT, LANDER_TIMEOUT_MS), each line it prints logged as `lander: <line>`; one that fails
 * or runs past its limit is one line, never the tick's failure. With no marker and no session
 * record marked `running` (lander-store.ts landerWork) no child is spawned: its load alone costs
 * most of a second a tick (RISA-3006). A failed read of either is one line, and the child runs
 * as before: it says what failed.
 */
export function landerStep(
  p: ReturnType<typeof pathsOf>,
  drain: string,
  {
    dryRun,
    env,
    out,
    timeout = LANDER_TIMEOUT_MS,
  }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void; timeout?: number },
) {
  let due = true;
  try {
    due = landerWork(readRecords(p.sessions), { env, cwd: p.main });
  } catch (e) {
    out(
      `lander: the lander's marker or records couldn't be read (${e instanceof Error ? e.message : e}); the lander tick runs`,
    );
  }
  if (!due) return;
  const args = [
    join(HERE, "dispatch", "lander.ts"),
    "tick",
    "--drain",
    drain,
    ...(dryRun ? ["--dry-run"] : []),
  ];
  const r = run("node", args, { cwd: p.main, env, timeout });
  for (const l of r.out.split("\n")) if (l.trim()) out(`lander: ${l}`);
  if (r.ok) return;
  if (r.code === null) out(`lander: the lander tick ended: ${r.err}`);
  else out(`lander: the lander tick failed (exit ${r.code}): ${r.err.split("\n").pop() || "no output"}`);
}
