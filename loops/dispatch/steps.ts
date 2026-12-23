// The dispatcher's steps (moved from loops/dispatch.mjs): the context follow-up, the push
// of a headless session's question, the stuck orchestrator, the keep-alive's answers and
// the session requests, the untrusted inbox's report, and the job tick.
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  dismissAsk,
  getAsk,
  listAsks,
  toldAt,
  createNotice,
  markPushed,
  pushText,
  toPush,
} from "../attention/door.ts";
import { CAPTAIN_SESSION, machineFlavor, nextCaptain } from "../sessions/captain.ts";
import { sessionLabel } from "../sessions/session-names.ts";
import { contextDirOf, limitsFor, sizeRecord } from "../sessions/context.ts";
import { updateRecord } from "../shared/update-record.ts";
import { CONTEXT_OPTIONS, CONTEXT_SESSION, commandUnder, contextDecision } from "./dispatch-context.ts";
import { DISPATCH_SESSION, KEEP_SESSION } from "./dispatch-pick.ts";
import {
  STUCK_SESSION,
  backgroundSessions,
  busyUnder,
  liveJobs,
  reopenedAtOf,
  stuckClock,
  stuckDecision,
  stuckSettings,
  stuckWatched,
} from "./dispatch-stuck.ts";
import { adapterFor } from "../providers/door.ts";
import { heartbeatDirOf, readHeartbeats } from "../sessions/heartbeat.ts";
import { readRecords as readJobRecords } from "../jobs/door.ts";
import { tickWords } from "./tick-jobs.ts";
import { standingIdleWhy } from "../landing/land-idle.ts";
import { briefProblem } from "../sessions/rotate.ts";
import { ownCall } from "../sessions/hand-over.ts";
import { START_GRACE_MS, TENDER_KIND, COORDINATOR_KIND, keepAnswerAction } from "./keep-alive.ts";
import {
  DEFAULT_MAX_BACKLOG_SESSIONS,
  applyWatch,
  coordinatorText,
  fromCoordinator,
  markRequest,
  readRequests,
  requestDecision,
  requestLine,
  requestNotice,
  settleRequest,
  RequestError,
  stampRequest,
  watchDecision,
} from "../sessions/session-requests.ts";
import { processOf, processTable } from "../shared/processes.ts";
import { liveState, readPending, readRecord, readRecords, recordLive } from "../sessions/sessions.ts";
import { landerWork } from "./lander-store.ts";
import { branchKinds, configIn, loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { send } from "../commands/message-send.ts";
import { HELPER_SESSION, HERE, SETUP_TIMEOUT_MS, launchBin, launchHelper, sh } from "./base.ts";
import { frontDoor } from "../commands/launch.ts";
import { positive, readState, updateState } from "./state.ts";
import { run } from "./run.ts";
import { releaseScript } from "../sessions/release-script.ts";
import { noPushWhy, pushLineOf, staleProcesses } from "./facts.ts";
import type { DispatchState, pathsOf } from "./state.ts";
import type { ProcessTable, gather } from "./facts.ts";
import type { LiveState } from "../sessions/sessions.ts";
import type { RotationGates } from "./dispatch-context.ts";
import { isLateCard } from "../planning/door.ts";

type GatherRecord = ReturnType<typeof gather>["records"][number];

/**
 * SCRIPT ARGS under bash, detached (offload-runner-0): its own process group, outliving the
 * tick, its output appended to LOG. A rotation ends the session it replaces and waits for its
 * end, longer than a tick's run may take, and needs no terminal. Ok once started; a missing
 * script or a log that can't be opened fails, said in err; a start that fails later is written
 * to LOG.
 */
export function detach(
  script: string,
  args: string[],
  { cwd, env, log }: { cwd: string; env: NodeJS.ProcessEnv; log: string },
) {
  const failed = (err: string) => ({ ok: false, code: null, out: "", err });
  if (!existsSync(script)) return failed(`${script} is missing`);
  let fd: number;
  try {
    fd = openSync(log, "a");
  } catch (e) {
    return failed(`couldn't open ${log}: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const child = spawn("bash", [script, ...args], { cwd, env, detached: true, stdio: ["ignore", fd, fd] });
    child.on("error", (e: Error) => appendFileSync(log, `bash ${script} didn't start: ${e.message}\n`));
    child.unref();
    return { ok: true, code: 0, out: `started (pid ${child.pid ?? "?"}, its output in ${log})`, err: "" };
  } finally {
    closeSync(fd);
  }
}

/** Gathers the context facts and applies the decision. Returns whether it did anything. */
export function contextStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    dryRun,
    env,
    out,
    gates = {},
  }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void; gates?: RotationGates },
) {
  if (env.RISA_CONTEXT_WATCH === "off") return false;
  const now = g.facts.now;
  const dir = contextDirOf(p.sessions);
  // The follow-up starts at the hard limit; the hook alone handles the soft one.
  const limit = limitsFor("prd", { env }).hard ?? 225_000;
  const waitMs = positive(env.RISA_CONTEXT_NUDGE_MIN, 15) * 60_000;
  const entries = readState(p.state).context ?? {};
  // A builder is left out: it is never nudged, asked about or rotated for its size.
  const sized = g.records.filter((r: GatherRecord) => r.record.builder !== true);
  const sessions = sized.map((r: GatherRecord) => ({
    name: r.name,
    pid: r.record.pid ?? 0,
    kind: r.record.kind,
    topic: r.record.topic,
    managed: r.record.managed === true,
    live: r.live,
    rotating: r.record.rotating === true,
  }));
  const sizes: Record<string, any> = {};
  for (const s of sessions) if (s.live) sizes[s.name] = sizeRecord(dir, s.name, s.pid);
  const asks: Record<string, any> = {};
  for (const e of Object.values(entries)) if (e.askId) asks[e.askId] = getAsk(p.asks, e.askId);
  // The process table only when a rotation could follow; unreadable holds every rotation.
  const running = new Set<string>();
  if (Object.values(entries).some((e) => e.askId)) {
    let table = null;
    try {
      table = g.processes();
    } catch (e) {
      // held below
      out(`steps: the process list couldn't be read: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const s of sessions) if (s.live && (!table || commandUnder(s.pid, table))) running.add(s.name);
  }
  // A backlog session's brief, when it could be used: a bad one is no brief, never a failed rotation.
  const briefFile = (name: string) => join(dirname(p.sessions), ".briefs", `${name}.md`);
  const briefs: Record<string, number> = {};
  for (const s of sessions) {
    if (!s.live || s.kind !== "backlog" || !entries[s.name]?.askId) continue;
    const file = briefFile(s.name);
    if (!briefProblem(file)) briefs[s.name] = statSync(file).mtimeMs;
  }
  const actions = contextDecision({
    sessions,
    sizes,
    entries,
    asks,
    running,
    briefs,
    paused: g.facts.paused,
    limit,
    // The inbox session has no hard limit of its own (RISA-1270): its follow-up starts at
    // the orchestrator's, as a backlog session's does.
    inboxLimit: limitsFor("inbox", { env }).hard ?? limit,
    waitMs,
    now,
    gates,
  });

  const setEntry = (name: string, fields: Record<string, unknown>) =>
    updateState(p.state, (s) => {
      s.context = {
        ...s.context,
        [name]: { ...(s.context?.[name] as any), ...(fields as any) },
      };
    });
  const askTool = (args: string[]) =>
    run("node", [join(HERE, "commands", "ask-front.ts"), ...args], {
      cwd: p.main,
      env: { ...env, RISA_ASKS_DIR: p.asks },
    });
  const lastLine = (r: { out: string; err: string }) => (r.err || r.out).split("\n").pop() ?? "";

  let acted = false;
  for (const a of actions) {
    if (a.type === "hold") {
      out(
        `context: ${a.session} waits to rotate: a ${toolCmd.prd} or ${toolCmd.backlog} command is running under it`,
      );
      continue;
    }
    // The home is another machine's: no fresh session here; the line once per reason (RISA-1084).
    if (a.type === "gated") {
      const fresh = entries[a.session]?.gated !== a.why;
      if (dryRun || fresh) out(`context: ${a.session} isn't rotated here: ${a.why}`);
      if (!dryRun && fresh) {
        setEntry(a.session, { gated: a.why });
        acted = true;
      }
      continue;
    }
    if (dryRun) {
      if (a.type !== "answered") out(`context: would ${a.type} ${a.session}`);
      continue;
    }
    acted = true;
    if (a.type === "clear") {
      if (a.askId) dismissAsk(p.asks, a.askId, { now });
      updateState(p.state, (s) => void delete s.context?.[a.session]);
      out(`context: ${a.session} cleared`);
    } else if (a.type === "nudge") {
      updateRecord(join(dir, `${a.session}.json`), (r) =>
        r?.pid === a.pid && r.size > limit && !r.nudgeAt ? { ...r, nudgeAt: new Date(now).toISOString() } : r,
      );
      out(`context: ${a.session} nudged`);
    } else if (a.type === "answered") {
      setEntry(a.session, { answer: a.answer });
      out(`context: ask ${a.askId} means ${a.answer} for ${a.session}`);
    } else if (a.type === "ask") {
      const r = askTool([
        "ask",
        "--topic",
        a.topic,
        "--question",
        a.text,
        "--session",
        CONTEXT_SESSION,
        ...CONTEXT_OPTIONS.flatMap((o) => ["--option", o]),
        "--recommend",
        a.recommend,
        "--defaults",
      ]);
      const id = r.ok ? r.out.split("\n")[0].trim() : "";
      if (!/^a\d+$/.test(id)) {
        out(`context: filing the question for ${a.session} failed: ${lastLine(r)}`);
        continue;
      }
      updateState(p.state, (s) => {
        s.context = { ...s.context, [a.session]: { pid: a.pid, askId: id } };
      });
      out(`context: ${a.session} asked (${id})`);
      const push = pushLineOf(r.out);
      if (push === null) {
        out(`  ${HELPER_SESSION}: ${noPushWhy(r.out)}`);
        continue;
      }
      const helper = launchHelper({ main: p.main, sessions: p.sessions, line: push, env, run });
      if (!helper.ok) out(`  ${HELPER_SESSION} didn't start (ignored): ${lastLine(helper)}`);
    } else if (a.type === "rotate" || a.type === "rotate-backlog" || a.type === "rotate-inbox") {
      // A backlog or inbox session: `rotate --self` finds its caller by ancestry, so the tick
      // starts its rotate-into.sh, detached: it ends the session, then starts the fresh one.
      const brief =
        a.type === "rotate-backlog" ? (a.brief ? ["--brief", briefFile(a.session)] : ["--no-brief"]) : [];
      // The main backlog session comes back as a new captain: its Remote Control name.
      const captain =
        a.type === "rotate-backlog" && a.session === CAPTAIN_SESSION ? nextCaptain(p.sessions) : null;
      const bin = launchBin({ main: p.main, env });
      const r =
        a.type === "rotate"
          ? run("bash", [releaseScript(bin, "rotate.sh"), a.topic, "--mid-wave", "--reason", "context"], {
              cwd: p.main,
            })
          : detach(
              releaseScript(bin, "rotate-into.sh"),
              [
                a.session,
                String(a.pid),
                "--reason",
                "context",
                ...brief,
                ...(captain ? ["--captain", captain] : []),
              ],
              { cwd: p.main, env, log: join(p.loops, ".rotate-into.log") },
            );
      // The rotation may have ended the session, even one refused part way: later steps read ps again.
      g.processes.stale();
      const reported = entries[a.session]?.reported === true;
      setEntry(a.session, { triedAt: now, gated: undefined, ...(r.ok ? {} : { reported: true }) });
      if (r.ok) out(`context: ${a.session} rotating`);
      else {
        out(`context: rotating ${a.session} was refused: ${lastLine(r)}`);
        if (!reported)
          askTool([
            "ask",
            "--topic",
            a.topic,
            "--report",
            `${a.session} is over the context limit, and its rotation was refused: ${lastLine(r)}`,
            "--session",
            CONTEXT_SESSION,
          ]);
      }
    }
  }
  return acted;
}

// ---- the stuck orchestrator -------------------------------------------------------

/** A file's JSON, or null. */
const readJson = (file: string) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    // fallback: no file reads as none
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`steps: ${file} unreadable: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
};

/** A topic's watch marks (sessions/watch.ts's marks.jsonl): { slice, at } lines; a bad line is skipped. */
function watchMarks(file: string) {
  const out: { slice: string; at: string }[] = [];
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    // fallback: no marks file yet
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`steps: ${file} unreadable: ${e instanceof Error ? e.message : String(e)}`);
    return out;
  }
  for (const line of text.split("\n"))
    try {
      const m = JSON.parse(line);
      if (m && m.slice !== undefined && typeof m.at === "string")
        out.push({ slice: String(m.slice), at: m.at });
    } catch {
      // fallback: a bad line is skipped (a half-written append)
    }
  return out;
}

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

/** Gathers the stuck facts and applies the decision. Returns whether it did anything. */
export function stuckStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    dryRun,
    env,
    out,
    every,
    gates = {},
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    out: (l: string) => void;
    every: number;
    gates?: RotationGates;
  },
) {
  if (env.RISA_STUCK_WATCH === "off") return false;
  const now = g.facts.now;
  const { limitMs, gapMs, notifiedMs } = stuckSettings(env, every);
  const prev = readState(p.state).stuck ?? {};
  const clockFrom = stuckClock(prev, now, gapMs);
  const sessions = g.records.map((r: GatherRecord) => ({
    name: r.name,
    pid: r.record.pid ?? 0,
    kind: r.record.kind,
    topic: r.record.topic,
    managed: r.record.managed === true,
    auto: r.record.auto === true,
    live: r.live,
    rotating: r.record.rotating === true,
    notifiedAt: null as number | null,
    // Reopened on its conversation, and when (RISA-1303).
    reopenedAt: reopenedAtOf(r.record),
    // No stamp before its own start is its own (RISA-4122).
    startedAt: Number.isNaN(Date.parse(String(r.record.started ?? "")))
      ? null
      : Date.parse(String(r.record.started)),
  }));
  const watched = sessions.filter(stuckWatched);
  const heartbeats = watched.length ? readHeartbeats(heartbeatDirOf(p.sessions)) : [];
  // A watched session's newest notification with no reply after it (RISA-1033).
  // A planner's notifications aren't watched (RISA-2225): its transcript isn't read.
  for (const s of watched) {
    if (s.kind === "plan") continue;
    const own = heartbeats.find((h) => h.session === s.name && h.pid === s.pid && !h.agent);
    const program = adapterFor(g.records.find((r: GatherRecord) => r.name === s.name)?.record);
    s.notifiedAt =
      typeof own?.transcript === "string" && own.transcript ? program.wrote.notifiedAt(own.transcript) : null;
  }
  // The process table only when a session is watched; unreadable holds every one (busy,
  // and a background command running).
  const running = new Set<string>();
  let background = new Set<string>();
  if (watched.length) {
    let table = null;
    try {
      table = g.processes();
    } catch (e) {
      // held below
      out(`steps: the process list couldn't be read: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const s of watched) if (!table || busyUnder(s.pid, table)) running.add(s.name);
    // Its background commands, and its live slices' (RISA-1641, RISA-2261, RISA-2643).
    background = backgroundSessions(watched, sessions, heartbeats, table);
  }
  // The jobs (jobs/door.ts), each one's state read: a running one of a watched session's topic
  // counts as running (RISA-1469); one whose runner is gone reads lost. Unreadable: none.
  let jobs = [] as ReturnType<typeof liveJobs>;
  if (watched.length)
    try {
      jobs = liveJobs(readJobRecords({ env, main: p.main }));
    } catch (e) {
      // a missing jobs folder reads empty without throwing
      out(`steps: reading the jobs failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  const watch: Record<string, { state: any; marks: { slice: string; at: string }[]; live: string[] }> = {};
  const kinds = branchKinds();
  for (const s of watched) {
    if (s.kind === "plan") continue;
    const dir = join(p.watch, s.topic as string);
    watch[s.topic as string] = {
      state: readJson(join(dir, "state.json")),
      marks: watchMarks(join(dir, "marks.jsonl")),
      // The topic's slices with a worktree: a landed one's action raises no stall (RISA-1581).
      live: g.facts.worktrees.flatMap((w) => {
        const sl = kinds.sliceOf(w.branch);
        return sl && sl.topic === s.topic ? [sl.n] : [];
      }),
    };
  }
  // A topic its row holds, with no slice worktree: idle by the user's word (RISA-3144).
  const held = new Set(
    Object.keys(watch).filter(
      (t) =>
        !watch[t].live.length &&
        (g.facts.rows ?? []).some((r: any) => r?.topic === t && (r.flags ?? []).includes("hold")),
    ),
  );
  const entries = prev.sessions ?? {};
  // The open asks, and each entry's own (an answered or dismissed one isn't listed).
  const asks = [...g.facts.asks];
  for (const e of Object.values(entries))
    if (e.askId && !asks.some((a) => a.id === e.askId)) {
      const a = getAsk(p.asks, e.askId);
      if (a) asks.push(a);
    }
  const actions = stuckDecision({
    sessions,
    heartbeats,
    running,
    jobs,
    asks,
    watch,
    entries,
    reported: prev.reported ?? [],
    paused: g.facts.paused,
    clockFrom,
    limitMs,
    notifiedMs,
    now,
    gates,
    // An idle standing topic's question offers a close, not a mid-wave rotation (RISA-1124).
    idleWhy: (topic) => standingIdleWhy(g.facts, topic, { main: p.main }),
    background,
    held,
  });
  if (dryRun) {
    for (const a of actions)
      if (a.type === "gated") out(`stuck: ${a.session} isn't rotated here: ${a.why}`);
      else if (a.type !== "answered")
        out(`stuck: would ${a.type} ${a.type === "report" ? a.key : a.session}`);
    return false;
  }
  // The clocks: a paused tick writes nothing, so a long pause is a gap too.
  if (!g.facts.paused)
    updateState(p.state, (s) => {
      s.stuck = { ...s.stuck, lastTickAt: now, clockFrom };
    });

  const setStuck = (fn: (st: NonNullable<DispatchState["stuck"]>) => void) =>
    updateState(p.state, (s) => {
      s.stuck = { ...s.stuck, sessions: { ...s.stuck?.sessions } };
      fn(s.stuck as any);
    });
  const askTool = (args: string[]) =>
    run("node", [join(HERE, "commands", "ask-front.ts"), ...args], {
      cwd: p.main,
      env: { ...env, RISA_ASKS_DIR: p.asks },
    });
  const lastLine = (r: { out: string; err: string }) => (r.err || r.out).split("\n").pop() ?? "";

  let acted = false;
  for (const a of actions) {
    // The home is another machine's: no fresh session here; the line once per reason (RISA-1084).
    if (a.type === "gated") {
      if (entries[a.session]?.gated === a.why) continue;
      setStuck((st) => {
        const e = st.sessions?.[a.session];
        if (e) e.gated = a.why;
      });
      out(`stuck: ${a.session} isn't rotated here: ${a.why}`);
      acted = true;
      continue;
    }
    acted = true;
    if (a.type === "clear") {
      if (a.askId) dismissAsk(p.asks, a.askId, { now });
      setStuck((st) => void delete st.sessions?.[a.session]);
      out(`stuck: ${a.session} cleared`);
    } else if (a.type === "answered") {
      setStuck((st) => {
        const e = st.sessions?.[a.session];
        if (e) e.answer = a.answer;
      });
      out(`stuck: ask ${a.askId} means ${a.answer === "leave" ? "leave it" : a.answer} for ${a.session}`);
    } else if (a.type === "report") {
      const r = askTool(["ask", "--topic", "dispatch", "--report", a.text, "--session", STUCK_SESSION]);
      if (!r.ok) {
        out(`stuck: filing the report failed: ${lastLine(r)}`);
        continue;
      }
      setStuck((st) => void (st.reported = [...(st.reported ?? []), a.key].slice(-20)));
      out(`stuck: reported ${a.sessions.join(", ")} quiet together`);
    } else if (a.type === "ask") {
      // It waits, like the reopen question: a rotation burns usage, so it never defaults.
      const r = askTool([
        "ask",
        "--topic",
        a.topic,
        "--question",
        a.text,
        "--session",
        STUCK_SESSION,
        ...a.options.flatMap((o) => ["--option", o]),
        "--waits",
      ]);
      const id = r.ok ? r.out.split("\n")[0].trim() : "";
      if (!/^a\d+$/.test(id)) {
        out(`stuck: filing the question for ${a.session} failed: ${lastLine(r)}`);
        continue;
      }
      setStuck((st) => {
        (st.sessions as any)[a.session] = {
          pid: a.pid,
          since: a.since,
          askId: id,
          ...(a.idle ? { idle: true } : {}),
        };
      });
      out(`stuck: ${a.session} asked (${id})`);
      const push = pushLineOf(r.out);
      if (push === null) {
        out(`  ${HELPER_SESSION}: ${noPushWhy(r.out)}`);
        continue;
      }
      const helper = launchHelper({ main: p.main, sessions: p.sessions, line: push, env, run });
      if (!helper.ok) out(`  ${HELPER_SESSION} didn't start (ignored): ${lastLine(helper)}`);
    } else if (a.type === "rotate" || a.type === "close") {
      // A close: plain rotate, whose standing close removes the idle topic (commands/rm.sh) and ends it.
      const mid = a.type === "rotate" ? ["--mid-wave"] : [];
      const r = run(
        "bash",
        [releaseScript(launchBin({ main: p.main, env }), "rotate.sh"), a.topic, ...mid, "--reason", "stuck"],
        {
          cwd: p.main,
        },
      );
      // The rotation or close may have ended the session: later steps read ps again (RISA-3046).
      g.processes.stale();
      const reported = entries[a.session]?.reported === true;
      setStuck((st) => {
        const e = st.sessions?.[a.session];
        if (e) Object.assign(e, { triedAt: now, gated: undefined }, r.ok ? {} : { reported: true });
      });
      if (r.ok) out(`stuck: ${a.session} ${a.type === "close" ? "closing" : "rotating"}`);
      else {
        out(`stuck: rotating ${a.session} was refused: ${lastLine(r)}`);
        if (!reported)
          askTool([
            "ask",
            "--topic",
            a.topic,
            "--report",
            `${a.session} looks stuck, and its rotation was refused: ${lastLine(r)}`,
            "--session",
            STUCK_SESSION,
          ]);
      }
    }
  }
  return acted;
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

/** Sends TEXT to this project's own mailbox (commands/message-send.ts), the one the coordinator reads, or to its session TO. */
export type Tell = (text: string, to?: string) => void;

/** The default Tell: commands/message-send.ts's send to the own project, from the dispatcher, under P.main's config. */
export function mailboxTell(p: ReturnType<typeof pathsOf>, env: NodeJS.ProcessEnv): Tell {
  return (text, to) => {
    const file = env.RISA_CONFIG || configIn(p.main);
    if (!file) throw new Error(`no project config in ${p.main}`);
    // The dispatcher's own send: never the coordinator's or a job's (send's backlog-folder routing).
    const { RISA_JOB_ID: _job, ...rest } = env;
    const sendEnv = { ...rest, RISA_CONFIG: file, RISA_SESSION_NAME: DISPATCH_SESSION };
    const { config } = loadConfig({ path: file, env: sendEnv });
    send({
      main: p.main,
      project: storeNameOf(config),
      text,
      session: DISPATCH_SESSION,
      env: sendEnv,
      ...(to ? { to } : {}),
    });
  };
}

/**
 * Tells the coordinator's mailbox TEXT once per KEY (RISA-2257): a start it ordered that parked or
 * failed, or the dispatcher's own hotfix that didn't open. The key goes in the dispatcher's
 * state (coordinatorTold) before the send, so a repeat tick sends none, a failed send included
 * (its line says so); dispatch-pick.ts coordinatorTells drops it once its cause passed (a
 * `pin:` key, resume.ts pinStep).
 * Returns whether it sent.
 */
export function tellOnce(
  p: ReturnType<typeof pathsOf>,
  key: string,
  text: string,
  { tell, out, now }: { tell: Tell; out: (l: string) => void; now: number },
) {
  if (readState(p.state).coordinatorTold?.[key]) return false;
  updateState(p.state, (s) => {
    s.coordinatorTold = { ...s.coordinatorTold, [key]: new Date(now).toISOString() };
  });
  try {
    tell(text);
    out(`  ${key}: told the coordinator's mailbox`);
    return true;
  } catch (e) {
    out(`  ${key}: its coordinator message failed: ${e instanceof Error ? e.message : String(e)}`);
    return false;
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
 * Tells the coordinator's mailbox TEXT about R, a request it filed; a failed send is
 * noted on R (tellFailed), as a failed notice is (RISA-2230). Returns whether it sent.
 */
function tellCoordinator(
  p: ReturnType<typeof pathsOf>,
  r: { id: string },
  text: string,
  { tell, out }: { tell: Tell; out: (l: string) => void },
) {
  try {
    tell(text);
    out(`  told the coordinator's mailbox`);
    return true;
  } catch (e) {
    const tellFailed = e instanceof Error ? e.message : String(e);
    out(`  its coordinator message failed: ${tellFailed}`);
    try {
      markRequest(p.requests, r.id, { tellFailed });
    } catch (err) {
      // fallback: the request is gone; only its note is lost
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        out(
          `steps: noting request ${r.id}'s failed message failed: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return false;
  }
}

/**
 * The start watch (sessions/session-requests.ts watchDecision) over the opened requests:
 * confirms, reopens (back to pending, for the request step) or fails each, and
 * files a failure's notice for its requester. With retry false (usage limited,
 * or another machine's home) a due retry is left opened for a later tick; its
 * confirm and fail still run. A failure of the coordinator's request is told to its
 * mailbox too (TELL), and a refused one of its whose session is later seen live (a
 * record started at or after its openingAt) is told once that it came up (liveToldAt).
 * Returns whether it wrote anything.
 */
export function watchStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    dryRun,
    env,
    out,
    retry,
    tell = mailboxTell(p, env),
  }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void; retry: boolean; tell?: Tell },
) {
  const now = g.facts.now;
  const requests = readRequests(p.requests);
  const cameUp = upStep(p, g, requests, { dryRun, out, tell });
  const watched = requests.filter((r) => r.state === "opened" && r.openingAt && !r.confirmedAt);
  if (!watched.length) return cameUp;
  // A process table that can't be read (ps fails even on this process) leaves every
  // liveness unknown: only a confirm, which needs none, applies (RISA-2208).
  const inspected = processOf(process.pid) !== null;
  const claims = watched.flatMap((r) => {
    const c = readPending(p.sessions, r.session);
    if (!c) return [];
    // Sampled now, not at the tick's start: ps's elapsed time is counted from the clock read
    // with it, and a tick's `now` minutes old makes a live wrapper read as another process.
    const at = Date.now();
    const live = recordLive({ pid: c.pid, started: c.started }, { now: at });
    return [{ name: r.session, pid: c.pid, started: c.started, live }];
  });
  const decisions = watchDecision({
    requests: watched,
    sessions: g.records.map((r: GatherRecord) => ({ name: r.name, record: r.record, live: r.live })),
    claims,
    now,
  }).filter(
    (d) => d.action !== "wait" && (retry || d.action !== "retry") && (inspected || d.action === "confirm"),
  );
  if (!inspected && !dryRun) out("session watch: the process table can't be read; only confirms apply");
  if (dryRun) {
    for (const d of decisions)
      out(`session watch ${d.request.id}: would ${d.action} ${d.request.session} (${d.why})`);
    return false;
  }
  const done = applyWatch(p.requests, decisions, now);
  for (const d of done) {
    out(
      `session watch ${d.request.id}: ${d.action === "retry" ? "reopens" : `${d.action}s`} ${d.request.session} (${d.why})`,
    );
    if (d.action !== "fail") continue;
    if (fromCoordinator(d.request))
      tellCoordinator(p, d.request, coordinatorText(d.request, { outcome: "failed", why: d.why }), {
        tell,
        out,
      });
    try {
      createNotice(p.notices, {
        text: requestNotice(d.request, { opened: false, failed: true, why: d.why }),
        session: DISPATCH_SESSION,
        minutes: 360,
        now,
      });
    } catch (e) {
      // The requester reads it in `session requests`.
      const noticeFailed = e instanceof Error ? e.message : String(e);
      out(`  its notice failed: ${noticeFailed}`);
      try {
        settleRequest(p.requests, d.request.id, { state: "failed", why: d.why, noticeFailed, now });
      } catch (err) {
        // fallback: the request is gone; only its note is lost
        if ((err as NodeJS.ErrnoException).code !== "ENOENT")
          out(
            `steps: settling request ${d.request.id} failed: ${err instanceof Error ? err.message : String(err)}`,
          );
      }
    }
  }
  return done.length > 0 || cameUp;
}

/**
 * The coordinator's refused requests whose session came up after all (r14): its record
 * live and started at or after the request's openingAt (the opener ran), not yet told.
 * Each is told once, stamped liveToldAt even when the send failed (tellFailed says so).
 */
function upStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  requests: ReturnType<typeof readRequests>,
  { dryRun, out, tell }: { dryRun: boolean; out: (l: string) => void; tell: Tell },
) {
  const second = (at: string | undefined) => Math.floor(Date.parse(at ?? "") / 1000);
  const up = requests.filter(
    (r) =>
      r.state === "refused" &&
      fromCoordinator(r) &&
      r.openingAt &&
      !r.liveToldAt &&
      g.records.some(
        (x: GatherRecord) =>
          x.name === r.session && x.live && second(x.record?.started) >= second(r.openingAt),
      ),
  );
  for (const r of up) {
    if (dryRun) {
      out(`session watch ${r.id}: would tell the coordinator ${r.session} came up after all`);
      continue;
    }
    out(`session watch ${r.id}: refused, but ${r.session} came up after all`);
    markRequest(p.requests, r.id, { liveToldAt: new Date(g.facts.now).toISOString() });
    tellCoordinator(p, r, coordinatorText(r, { outcome: "up" }), { tell, out });
  }
  return !dryRun && up.length > 0;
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
      work: g.facts.work,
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
      if (!(e instanceof RequestError)) throw e;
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
