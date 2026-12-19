// The driver of one Codex session (offload-codex-app-server-1): a small process that owns the session's
// `codex app-server` (stdio, through codex-rpc.ts) and its one thread. Run as `node codex-driver.ts <spec file>`;
// the spec (DriverSpec, JSON) names the session, cwd, env, model, effort, prompt, hook args (codex-hooks.ts), writable
// dirs, log, state file, control socket and an optional thread to resume.
//
// First it probes the control socket: a driver answering there holds the session, and this one exits non-zero
// naming the socket, writing no state and starting nothing; a refused connect (a stale socket) carries on.
// It starts the thread (or resumes it), starts the first turn with the prompt, writes the state file (DriverState)
// on each change and appends every line app-server writes to the log. On the control socket it takes one JSON
// line and answers one: `input` steers the running turn or starts a turn when idle; a steer refused because the
// turn ended (app-server's "no active turn" refusal, or a `turn/completed` for that turn already in) starts a new
// turn, and any other refusal fails the input, starting none, so no turn starts over a live one; `stop` interrupts
// a running turn, waits for its end up to a grace, closes app-server, removes the socket and exits; `state` answers
// the state. SIGTERM and SIGINT stop it the same way, interrupting a running turn first; one that comes
// while a stop is under way is logged and dropped. App-server that won't
// close in 2 s is SIGKILLed with its process tree, walked by ppid (runner.ts terminateTree), so tool processes in
// groups of their own go too. App-server exiting under it ends it, the state file saying so. Every request it
// sends has a deadline: one past it fails loudly, never waits forever.
//
// Live readings: each `thread/tokenUsage/updated` stores the session's context size (the larger of the last
// turn's input and cached input tokens) through context.ts writeCodexSize, in the context folder beside
// RISA_SESSIONS_DIR (the spec's env, else its own; with neither, the log says so once), which the context hook
// reads; each `account/rateLimits/updated`, and one `account/rateLimits/read` once the thread is up, writes the
// session's usage reading (usage.ts writeCodexReading, under `codex:<home>`; codex-log.ts snapshotLimits maps it). A
// reading that fails to write is logged; the session goes on.
//
// Sandbox denials: the first command of a run whose output shows the sandbox refusing a write (sandboxDenial) is
// logged and filed with `risa report` as a fault (RISA-4381): the session stalls while its log stays fresh.
//
// Turns and the draft: each completed user or agent message is appended to the turns file (codex-driver-files.ts
// appendTurn), numbered per run. Each `item/agentMessage/delta` adds to its item's text, and the text so far is
// written to the draft file (writeDraft: `{run, n, text, at}`, `n` the turn it will be) at most every DRAFT_MS,
// each write waking the state tender (tender-wake.ts wakeTender); the agent message's completion appends its turn
// and removes the draft. A draft or turn that fails to write is logged; the session goes on.
//
// Waking and mail: every few seconds (the spec's mailPollMs) the driver looks at the session's own mailbox
// (messages.ts sessionMailbox) for messages not yet delivered, not shown to this session and not handed over
// before. It claims them (messages.ts markDelivered: of the hook, a watch and this look, only the claimer hands a
// message over), hands their text, as the hook shows session mail (inbox-post.ts inboxText), to `input` (a steer
// while a turn runs, a start while idle), then marks them shown to the session (its record's name and start). A
// hand-over that fails releases the claim (messages.ts releaseDelivered, on the hub for a moved mailbox): the hook
// or a watch delivers them, or a later look, which waits a back-off (mailRetryMs: mailPollMs, doubled on each
// failure in a row up to MAIL_RETRY_MAX_MS); the first failure of a run is logged, the run's end too. With no
// mail, it starts
// a carry-on turn once the thread has been idle RISA_CODEX_WAKE_MS (15 minutes by default). Before each wake or
// hand-over it reads the session's record (RISA_SESSIONS_DIR): ended, or past the start's slack gone or naming
// another pid (within it the start's own write may still be to come), it ends itself, closing app-server (an idle
// thread only; a running one is left its turn). A look that may hand mail over, or any look while idle, reads the
// record afresh, so mail that comes once the record is ended or names another pid stays for the session that owns
// it; a look while a turn runs and a hand-over's back-off waits reuses the record's last verdict, read at most every
// RUNNING_RECORD_MS (recordGate, RISA-4261). A look runs in the control requests' order, and a carry-on only on a thread still idle with no stop asked. With no
// RISA_SESSIONS_DIR there is no record to read and nothing wakes.
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection, createServer } from "node:net";
import { dirname } from "node:path";
import {
  isShownTo,
  listMessages,
  markDelivered,
  markShown,
  mayHold,
  releaseDelivered,
  sessionMailbox,
  type Who,
} from "../asks/messages.ts";
import { isMain } from "../shared/is-main.mjs";
import { CODEX } from "../config/host.ts";
import { snapshotLimits } from "../cost/codex-log.ts";
import { usageDirOf, writeCodexReading } from "../cost/usage.ts";
import { effortArgs } from "./agent-cli.ts";
import { HOOK_TRUST_BYPASS } from "./codex-hooks.ts";
import { writeCodexSize } from "./context.ts";
import { inboxText } from "./inbox-post.ts";
import { START_SLACK_MS, readRecordStrict } from "./sessions.ts";
import { terminateTree } from "./runner.ts";
import { wakeTender } from "../fleet/tender-wake.ts";
import {
  SOCKET_PATH_MAX,
  appendTurn,
  codexDraftFile,
  codexTurnsFile,
  removeDraft,
  writeDraft,
  readDriverState,
  type DriverSpec,
  type DriverState,
} from "./codex-driver-files.ts";
import {
  connect,
  type AccountRateLimitsUpdatedNotification,
  type AgentMessageDeltaNotification,
  type CodexRpc,
  type ItemCompletedNotification,
  type GetAccountRateLimitsResponse,
  type RateLimitSnapshot,
  type SandboxPolicy,
  type ThreadTokenUsageUpdatedNotification,
  type TurnCompletedNotification,
} from "./codex-rpc.ts";

export type DriverRequest = { op: "input"; text: string } | { op: "stop" } | { op: "state" };

/** The parts of a control connection the driver uses. */
type Conn = {
  setEncoding(enc: string): unknown;
  on(event: string, fn: (chunk: string) => void): unknown;
  end(data: string, cb?: () => void): unknown;
};

/** How long an idle thread waits for mail before its carry-on turn, ms (RISA_CODEX_WAKE_MS overrides). */
export const WAKE_MS = 15 * 60_000;

/** The longest wait before a look hands over mail again after failed hand-overs, ms. */
export const MAIL_RETRY_MAX_MS = 5 * 60_000;

/** The wait before the next hand-over after FAILURES failed ones in a row: POLLMS doubled each time, capped. Pure. */
export const mailRetryMs = (failures: number, pollMs: number, maxMs: number = MAIL_RETRY_MAX_MS): number =>
  failures <= 0 ? 0 : Math.min(pollMs * 2 ** Math.min(failures - 1, 30), maxMs);

/** The least time between two reads of the session's record while a turn runs, ms (RISA-4261). */
export const RUNNING_RECORD_MS = 60_000;

/**
 * READ's verdict, read afresh or reused (RISA-4261): a FRESH look (an idle one, or one that may hand mail over)
 * reads each time, so an ended session is seen before it is woken or handed anything; any other look reuses the
 * last kept verdict (KEEP says which: never an unsure one) younger than RUNNING_MS, reading only when there is
 * none. NOW is the clock.
 */
export function recordGate<T>(
  read: () => T,
  keep: (says: T) => boolean,
  runningMs: number = RUNNING_RECORD_MS,
  now: () => number = Date.now,
): (fresh: boolean) => T {
  let last: { at: number; says: T } | null = null;
  return (fresh) => {
    if (!fresh && last && now() - last.at < runningMs) return last.says;
    const says = read();
    last = keep(says) ? { at: now(), says } : null;
    return says;
  };
}

/** The least time between two writes of the draft file, ms. */
export const DRAFT_MS = 250;

/** A timer wake's turn. */
export const CARRY_ON_TEXT =
  "No new messages arrived while you waited. Carry on with your work where you left off; if you are still waiting on something, check it, then end your turn again to wait.";

/** A line of a command's output saying the OS refused a write: the sandbox's denial (RISA-4381). */
const DENIED = /Operation not permitted|EPERM/;

/**
 * The line of a failed command ITEM's output where the sandbox refused a write, else null: a
 * `commandExecution` item whose status is failed (or exit code not 0) and whose output names
 * EPERM or "Operation not permitted".
 */
export function sandboxDenial(item: unknown): string | null {
  const it = item as { type?: unknown; status?: unknown; exitCode?: unknown; aggregatedOutput?: unknown };
  if (it?.type !== "commandExecution" || typeof it.aggregatedOutput !== "string") return null;
  if (it.status !== "failed" && (typeof it.exitCode !== "number" || it.exitCode === 0)) return null;
  const line = it.aggregatedOutput.split("\n").find((l) => DENIED.test(l));
  return line ? line.trim() : null;
}

/** App-server's refusal of a steer on a turn that has ended (any other refusal leaves the turn maybe live). */
const TURN_ENDED = /no active turn/i;

/** A request that got no reply by its deadline. */
class Deadline extends Error {}

/** Sends REQ to the driver listening on SOCKET; its answer. Rejects past MS or when nothing listens. */
export function driverRequest(socket: string, req: DriverRequest, ms = 10_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const conn = createConnection(socket);
    let buf = "";
    const timer = setTimeout(() => {
      conn.destroy();
      reject(new Error(`codex driver: no answer to ${req.op} on ${socket} in ${ms} ms`));
    }, ms);
    conn.setEncoding("utf8");
    conn.on("connect", () => conn.write(JSON.stringify(req) + "\n"));
    conn.on("data", (chunk: string) => {
      buf += chunk;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      clearTimeout(timer);
      conn.end();
      try {
        resolve(JSON.parse(buf.slice(0, i)));
      } catch (e) {
        reject(e as Error);
      }
    });
    conn.on("error", (e: Error) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/** Runs the driver for SPEC: it ends with the process (finish exits). */
export async function drive(spec: DriverSpec): Promise<void> {
  // A driver answering on the socket owns the session: this one touches nothing of it (no state, no app-server, no
  // thread, no socket) and exits. A refused connect or no file is a stale socket or none; it is unlinked below.
  if (await answers(spec.socket)) {
    const error = `codex driver: ${spec.socket} answers: another driver holds it`;
    console.error(error);
    appendFileSync(
      spec.log,
      JSON.stringify({ risa: "codex-driver", at: new Date().toISOString(), event: "refused", error }) + "\n",
    );
    process.exit(1);
  }
  const requestMs = spec.requestMs ?? 60_000;
  const initializeMs = spec.initializeMs ?? requestMs;
  const graceMs = spec.stopGraceMs ?? 10_000;
  const slackMs = spec.startSlackMs ?? START_SLACK_MS;
  const logFd = openSync(spec.log, "a");
  const log = (event: string, data: Record<string, unknown> = {}) =>
    appendFileSync(
      logFd,
      JSON.stringify({ risa: "codex-driver", at: new Date().toISOString(), event, ...data }) + "\n",
    );
  const state: DriverState = {
    pid: process.pid,
    threadId: spec.threadId ?? null,
    turnId: null,
    status: "starting",
  };
  const save = (patch: Partial<DriverState>) => {
    Object.assign(state, patch);
    const tmp = `${spec.state}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state) + "\n");
    renameSync(tmp, spec.state);
  };
  // A relaunch keeps the turn counters its predecessor saved; a state file it cannot read is only logged below.
  let priorNextN: Record<string, number> | undefined;
  let priorError = "";
  try {
    priorNextN = readDriverState(spec.state)?.nextN;
  } catch (e) {
    priorError = (e as Error).message;
  }
  if (priorNextN) state.nextN = priorNextN;
  save({});
  if (priorError) log("state counters not read", { error: priorError });

  let rpc: CodexRpc | null = null;
  let server: ReturnType<typeof createServer> | null = null;
  let finishing = false;
  /** Ends the driver: the state file says why, app-server closes, the socket goes. */
  const finish = async (code: number, error?: string): Promise<void> => {
    if (finishing) return;
    finishing = true;
    if (error) log("ended", { error });
    else log("ended");
    save({ status: "ended", ...(error ? { error } : {}) });
    server?.close();
    try {
      if (existsSync(spec.socket)) unlinkSync(spec.socket);
    } catch (e) {
      log("socket removal failed", { socket: spec.socket, error: (e as Error).message });
    }
    if (rpc && child.exitCode === null && child.signalCode === null) {
      rpc.close();
      const gone = await Promise.race([rpc.exited.then(() => true), sleep(2_000).then(() => false)]);
      if (!gone) {
        // Its tree first, walked while app-server still holds it: tools in groups of their own go too.
        const left = child.pid ? terminateTree(child.pid, undefined, "SIGKILL") : null;
        if (left) log("app-server's tree not killed", { error: left });
        child.kill("SIGKILL");
      }
    }
    process.exit(code);
  };
  /** RPC's request, failing past the deadline. */
  const req = <T = any>(method: string, params: unknown): Promise<T> => {
    if (!rpc) return Promise.reject(new Error("codex driver: no app-server"));
    return bounded(rpc.request<T>(method, params), requestMs, method);
  };

  if (Buffer.byteLength(spec.socket) > SOCKET_PATH_MAX)
    return finish(1, `codex driver: the socket path is over ${SOCKET_PATH_MAX} bytes: ${spec.socket}`);

  // The trust bypass is a global option: codex takes it only before the subcommand (0.177.4 exits 2 on it
  // after `app-server`); `-c` is app-server's own and follows it.
  const args = [
    HOOK_TRUST_BYPASS,
    "app-server",
    ...effortArgs(spec.effort),
    ...spec.hookArgs.filter((a) => a !== HOOK_TRUST_BYPASS),
  ];
  const child = spawn(CODEX, args, {
    cwd: spec.cwd,
    env: { ...process.env, ...spec.env },
    stdio: ["pipe", "pipe", logFd],
  });
  // Every line app-server writes goes to the log as it is.
  child.stdout.setEncoding("utf8");
  let tap = "";
  child.stdout.on("data", (chunk: string) => {
    tap += chunk;
    const i = tap.lastIndexOf("\n");
    if (i < 0) return;
    appendFileSync(logFd, tap.slice(0, i + 1));
    tap = tap.slice(i + 1);
  });
  let exitedHow = "";
  child.on(
    "exit",
    (code: number | null, signal: string | null) =>
      (exitedHow = signal ? `signal ${signal}` : `code ${code}`),
  );
  child.on("error", (e: Error) => (exitedHow = e.message));

  // The live readings (the header's); none is ever fatal to the session.
  const env = { ...process.env, ...spec.env };
  let sizeUnplaced = false;
  const storeSize = (p: ThreadTokenUsageUpdatedNotification) => {
    const last = p?.tokenUsage?.last;
    if (!last) return;
    if (!env.RISA_SESSIONS_DIR) {
      if (!sizeUnplaced) log("size not stored: no RISA_SESSIONS_DIR");
      sizeUnplaced = true;
      return;
    }
    const size = Math.max(Number(last.inputTokens) || 0, Number(last.cachedInputTokens) || 0);
    try {
      writeCodexSize(env.RISA_SESSIONS_DIR, spec.session, { pid: process.pid, size });
    } catch (e) {
      log("size not stored", { error: (e as Error).message });
    }
  };
  const turnsFile = codexTurnsFile(dirname(spec.state), spec.session);
  /** The next turn number of RUN: the state's counter, seeded on first use from the file's lines for the run. */
  const nextN = (run: string): number => {
    const kept = state.nextN?.[run];
    if (kept !== undefined) return kept;
    let torn = 0;
    let first = 0;
    const seeded = existsSync(turnsFile)
      ? readFileSync(turnsFile, "utf8")
          .split("\n")
          .filter((l: string, i: number) => {
            if (!l.trim()) return false;
            try {
              return (JSON.parse(l) as { run?: string }).run === run;
            } catch {
              // fallback: a torn line is no turn of this run
              if (!torn) first = i + 1;
              torn++;
              return false;
            }
          }).length
      : 0;
    if (torn) log("turns line torn", { file: turnsFile, run, torn, first });
    // Kept in memory (saved with the next turn), so the drafts before it don't read the file again.
    state.nextN = { ...state.nextN, [run]: seeded };
    return seeded;
  };

  // The draft (the header's): each agent item's text so far; the one last added to is written.
  const draftFile = codexDraftFile(dirname(spec.state), spec.session);
  const drafts = new Map<string, string>();
  let draftItem = "";
  let draftRun = "";
  let draftAt = 0;
  let draftTimer: NodeJS.Timeout | null = null;
  let draftFailed = "";
  const flushDraft = () => {
    draftTimer = null;
    const text = drafts.get(draftItem);
    if (text === undefined) return;
    draftAt = Date.now();
    try {
      writeDraft(draftFile, { run: draftRun, n: nextN(draftRun), text, at: new Date(draftAt).toISOString() });
      draftFailed = "";
    } catch (e) {
      // fallback: no draft this time; the finished turn still lands, and the next delta tries again
      const error = (e as Error).message;
      if (error !== draftFailed) log("draft not stored", { error });
      draftFailed = error;
      return;
    }
    wakeTender(env);
  };
  const storeDelta = (p: AgentMessageDeltaNotification) => {
    if (typeof p?.itemId !== "string" || typeof p.delta !== "string") return;
    drafts.set(p.itemId, (drafts.get(p.itemId) ?? "") + p.delta);
    draftItem = p.itemId;
    draftRun = p.threadId ?? state.threadId ?? "";
    if (!draftTimer) draftTimer = setTimeout(flushDraft, Math.max(0, draftAt + DRAFT_MS - Date.now()));
  };
  /** Drops ITEM's draft, and the draft file once it is done with. */
  const endDraft = (item: string) => {
    drafts.delete(item);
    if (item !== draftItem) return;
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = null;
    try {
      removeDraft(draftFile);
    } catch (e) {
      log("draft not removed", { error: (e as Error).message });
    }
  };

  /** Appends a completed user or agent message to the turns file; a failed write is logged, never fatal. */
  const storeTurn = (p: ItemCompletedNotification) => {
    const item = p?.item;
    let role: "user" | "assistant";
    let text: string;
    if (item?.type === "userMessage") {
      role = "user";
      text = ((item as { content?: { type: string; text?: string }[] }).content ?? [])
        .filter((c) => c?.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
        .join("\n");
    } else if (item?.type === "agentMessage") {
      role = "assistant";
      text = String((item as { text?: unknown }).text ?? "");
    } else return;
    try {
      const run = p.threadId ?? state.threadId ?? "";
      const n = nextN(run);
      appendTurn(turnsFile, {
        run,
        n,
        role,
        text,
        at: new Date().toISOString(),
      });
      save({ nextN: { ...state.nextN, [run]: n + 1 } });
    } catch (e) {
      log("turn not stored", { error: (e as Error).message });
    }
    if (role === "assistant") endDraft(item.id);
  };
  // A sandbox denial (RISA-4381): the session can't do its work and its turns end with nothing to show, while
  // the carry-on wakes keep its log fresh, so no quiet-stall watch sees it. The first of a run goes to the
  // backlog as a fault through `risa report` (run outside the sandbox, as the driver is), logged either way.
  let denialReported = false;
  const reportDenial = (p: ItemCompletedNotification) => {
    const line = sandboxDenial(p?.item);
    if (!line || denialReported) return;
    denialReported = true;
    const command = String((p.item as { command?: unknown }).command ?? "");
    log("sandbox denial", { line, command });
    const args = [
      "report",
      `Codex session ${spec.session}: its sandbox denied a write, so its work stalls`,
      "--evidence",
      `${line}\nCommand: ${command}\nThread: ${state.threadId ?? ""}, log: ${spec.log}`,
      "--workaround",
      "none inside the session: name the folder in its writable roots (agent-cli.ts homeFolders, headless.ts launchCodex) and restart it",
    ];
    try {
      const r = spawn("risa", args, { cwd: spec.cwd, env, stdio: "ignore" });
      r.on("error", (e: Error) => log("sandbox denial not reported", { error: e.message }));
      r.on("exit", (code: number | null) =>
        log(code === 0 ? "sandbox denial reported" : "sandbox denial not reported", { code }),
      );
    } catch (e) {
      log("sandbox denial not reported", { error: (e as Error).message });
    }
  };
  const storeLimits = (snapshot: RateLimitSnapshot | null | undefined) => {
    const dir = usageDirOf(env);
    if (!dir) return;
    try {
      writeCodexReading(dir, {
        session: spec.session,
        pid: process.pid,
        limits: snapshotLimits(snapshot),
        env,
      });
    } catch (e) {
      log("usage reading not written", { error: (e as Error).message });
    }
  };

  const sandboxPolicy: SandboxPolicy = {
    type: "workspaceWrite",
    writableRoots: spec.writable,
    networkAccess: true,
  };
  const completed = new Set<string>();
  let idleWaiters: (() => void)[] = [];
  let idleSince = Date.now();
  const toIdle = () => {
    idleSince = Date.now();
    save({ status: "idle" });
    for (const w of idleWaiters) w();
    idleWaiters = [];
  };

  /** Starts a turn of TEXT on the thread; its id. */
  const startTurn = async (text: string): Promise<string> => {
    const r = await req<{ turn: { id: string } }>("turn/start", {
      threadId: state.threadId,
      input: [{ type: "text", text, text_elements: [] }],
      approvalPolicy: "never",
      sandboxPolicy,
    });
    const id = r.turn.id;
    save({ turnId: id, status: "running" });
    if (completed.has(id)) toIdle();
    log("turn started", { turnId: id });
    return id;
  };

  const input = async (text: string): Promise<{ via: "steer" | "start"; turnId: string }> => {
    if (state.status === "running" && state.turnId) {
      const turnId = state.turnId;
      try {
        await req("turn/steer", {
          threadId: state.threadId,
          expectedTurnId: turnId,
          input: [{ type: "text", text, text_elements: [] }],
        });
        log("steered", { turnId });
        return { via: "steer", turnId };
      } catch (e) {
        const error = (e as Error).message;
        const ended = !(e instanceof Deadline) && (completed.has(turnId) || TURN_ENDED.test(error));
        if (finishing || !ended) {
          // The turn may still be live: a turn started now would run over it.
          log("steer failed", { turnId, error });
          throw e;
        }
        // The turn ended as the steer went: the input starts a turn of its own.
        log("steer refused", { turnId, error });
      }
    }
    return { via: "start", turnId: await startTurn(text) };
  };

  const stop = async () => {
    if (state.status !== "running" || !state.turnId) return;
    const ended = new Promise<void>((r) => idleWaiters.push(r));
    try {
      await req("turn/interrupt", { threadId: state.threadId, turnId: state.turnId });
    } catch (e) {
      log("interrupt failed", { error: (e as Error).message });
    }
    if (!(await Promise.race([ended.then(() => true), sleep(graceMs).then(() => false)])))
      log("the interrupted turn didn't end in the grace", { turnId: state.turnId, graceMs });
  };

  // Control requests run one at a time, in order.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  };
  const failed = (what: string, e: unknown) => {
    const error = `${what}: ${(e as Error).message}`;
    log("request failed", { error });
    save({ error });
    return error;
  };

  // Waking (the header's).
  let stopping = false;
  const wakeMs = Number(env.RISA_CODEX_WAKE_MS) > 0 ? Number(env.RISA_CODEX_WAKE_MS) : WAKE_MS;
  const sessions = env.RISA_SESSIONS_DIR || "";
  const handed = new Set<string>();
  let mailFailed = "";
  const pollMs = Math.min(spec.mailPollMs ?? 5_000, wakeMs);
  // Failed hand-overs in a row, and when a look may hand over again (mailRetryMs).
  let handFailures = 0;
  let handAgainAt = 0;
  // The sessions folder is <main>/.loops/.sessions.
  const mailbox = () => sessionMailbox(dirname(dirname(sessions)), spec.session, env);
  /** The session's messages not delivered, not shown to WHO and not handed over before. */
  const newMail = (who: Who | null): any[] => {
    try {
      const dir = mailbox();
      if (!mayHold(dir)) return [];
      const list = listMessages(dir).filter(
        (m) => !m.deliveredAt && !isShownTo(m, who) && !handed.has(String(m.id)),
      );
      mailFailed = "";
      return list;
    } catch (e) {
      // fallback: mail that can't be read now is handed over by a later look, or shown by the hook
      const error = (e as Error).message;
      if (error !== mailFailed) log("mail not read", { error });
      mailFailed = error;
      return [];
    }
  };
  /**
   * The session's record against this driver: `mine` (with who it names) while it names it; `unsure` when it
   * can't be read, or in the start's slack isn't written yet or still names the driver before this one (a
   * resume's record is written once this one is up; no wake then); else why the driver is to end.
   */
  const recordSays = (): { mine: Who | null } | "unsure" | { end: string } => {
    let record: { pid?: unknown; ended?: unknown; started?: unknown } | null;
    try {
      record = readRecordStrict(sessions, spec.session);
    } catch (e) {
      log("record not read", { error: (e as Error).message });
      return "unsure";
    }
    const starting = process.uptime() * 1000 <= slackMs;
    if (!record) return starting ? "unsure" : { end: "the session's record is gone" };
    // The pid first: a resumed session's old record is often ended too, and says nothing of this driver.
    if (Number(record.pid) !== process.pid)
      return starting ? "unsure" : { end: `the session's record names pid ${record.pid}` };
    if (record.ended) return { end: "the session's record is ended" };
    return {
      mine: typeof record.started === "string" ? { session: spec.session, started: record.started } : null,
    };
  };
  // A look that may wake the thread or hand mail over reads the record afresh; any other, at most every RUNNING_RECORD_MS.
  const recordNow = recordGate(recordSays, (says) => says !== "unsure");
  /** Claims MAIL, hands its text to the thread, then marks it shown to WHO; a failure releases the claim. */
  const handOver = async (mail: any[], who: Who | null): Promise<void> => {
    const dir = mailbox();
    let claimed: any[];
    try {
      claimed = await markDelivered(dir, mail);
    } catch (e) {
      log("mail not claimed", { error: (e as Error).message });
      return;
    }
    if (!claimed.length) return;
    const ids = claimed.map((m) => String(m.id));
    for (const id of ids) handed.add(id);
    let via: string;
    try {
      const text = inboxText(claimed, env);
      via = (await input(text)).via;
    } catch (e) {
      // fallback: the claim goes, so the hook, a watch or a later look (after a back-off) delivers them
      handFailures++;
      const retryMs = mailRetryMs(handFailures, pollMs);
      handAgainAt = Date.now() + retryMs;
      if (handFailures === 1)
        log("mail not handed over", { messages: ids, error: (e as Error).message, retryMs });
      try {
        const released = ((await releaseDelivered(dir, claimed)) as any[]).map((m) => String(m.id));
        for (const id of released) handed.delete(id);
        if (released.length < ids.length)
          log("mail claim not released", { messages: ids.filter((id) => !released.includes(id)) });
      } catch (r) {
        log("mail claim not released", { messages: ids, error: (r as Error).message });
      }
      return;
    }
    log("mail handed over", { messages: ids, via, ...(handFailures ? { after: handFailures } : {}) });
    handFailures = 0;
    handAgainAt = 0;
    try {
      await markShown(dir, claimed, who);
    } catch (e) {
      log("mail not marked shown", { messages: ids, error: (e as Error).message });
    }
  };
  let looking = false;
  const look = async () => {
    if (looking || finishing || stopping || !sessions) return;
    looking = true;
    try {
      const idle = state.status === "idle";
      // Who the mail is shown to waits for the record; a first pass with no one filters by delivery alone.
      if (!newMail(null).length && !(idle && Date.now() - idleSince >= wakeMs)) return;
      // A running look comes here only with mail pending: it may hand that over, and so reads the record afresh,
      // unless a failed hand-over's back-off still waits (RISA-4261).
      const fresh = idle || Date.now() >= handAgainAt;
      const says = recordNow(fresh);
      if (says === "unsure") return;
      if (!("mine" in says)) {
        if (state.status !== "idle") return;
        log("woke to an end", { why: says.end });
        return void finish(0);
      }
      const who = says.mine;
      await serial(async () => {
        // A request that came first may have started or ended a turn, or asked a stop.
        if (finishing || stopping) return;
        const mail = newMail(who);
        // A verdict reused for a back-off's look hands nothing over, though the back-off ran out meanwhile.
        if (mail.length) return !fresh || Date.now() < handAgainAt ? undefined : handOver(mail, who);
        if (state.status !== "idle" || Date.now() - idleSince < wakeMs) return;
        log("wake", { why: "timer" });
        try {
          await startTurn(CARRY_ON_TEXT);
        } catch (e) {
          failed("wake", e);
          // The next timer wake waits a whole interval, never a hot loop of failing turns.
          idleSince = Date.now();
        }
      });
    } finally {
      looking = false;
    }
  };

  const answer = async (conn: Conn, line: string) => {
    let reply: object;
    let after: (() => void) | null = null;
    try {
      const r = JSON.parse(line) as DriverRequest;
      if (r.op === "state") reply = { ok: true, state };
      else if (r.op === "input") reply = { ok: true, ...(await serial(() => input(String(r.text)))) };
      else if (r.op === "stop") {
        stopping = true;
        await serial(stop);
        reply = { ok: true };
        after = () => void finish(0);
      } else reply = { ok: false, error: `codex driver: no op ${(r as { op: unknown }).op}` };
    } catch (e) {
      reply = { ok: false, error: failed("control request", e) };
    }
    if (!after) return void conn.end(JSON.stringify(reply) + "\n");
    const done = after;
    const timer = setTimeout(done, 1_000);
    conn.end(JSON.stringify(reply) + "\n", () => {
      clearTimeout(timer);
      done();
    });
  };

  /** A signal's stop: a running turn is interrupted (stop's path) before app-server closes. */
  const onSignal = (code: number, name: string) => async () => {
    if (stopping || finishing) return log("signal ignored", { signal: name, why: "a stop is under way" });
    stopping = true;
    log("signalled", { signal: name });
    await serial(stop).catch((e: unknown) => log("interrupt failed", { error: (e as Error).message }));
    await finish(code, `codex driver: ${name}`);
  };
  process.on("SIGTERM", onSignal(143, "SIGTERM"));
  process.on("SIGINT", onSignal(130, "SIGINT"));

  try {
    rpc = await bounded(connect(child, { version: "risa" }), initializeMs, "initialize");
    void rpc.exited.then(() => finish(1, `codex app-server exited (${exitedHow || "unknown"})`));
    rpc.on<TurnCompletedNotification>("turn/completed", (p) => {
      completed.add(p.turn.id);
      log("turn completed", { turnId: p.turn.id, status: p.turn.status });
      if (p.turn.id === state.turnId) toIdle();
    });
    rpc.on<ItemCompletedNotification>("item/completed", (p) => {
      storeTurn(p);
      reportDenial(p);
    });
    rpc.on<AgentMessageDeltaNotification>("item/agentMessage/delta", storeDelta);
    rpc.on<ThreadTokenUsageUpdatedNotification>("thread/tokenUsage/updated", storeSize);
    rpc.on<AccountRateLimitsUpdatedNotification>("account/rateLimits/updated", (p) =>
      storeLimits(p?.rateLimits),
    );
    const threadParams = {
      cwd: spec.cwd,
      model: spec.model || null,
      approvalPolicy: "never",
      sandbox: "workspace-write",
      config: {
        "sandbox_workspace_write.writable_roots": spec.writable,
        "sandbox_workspace_write.network_access": true,
      },
    };
    const r = spec.threadId
      ? await req<{ thread: { id: string } }>("thread/resume", { threadId: spec.threadId, ...threadParams })
      : await req<{ thread: { id: string } }>("thread/start", threadParams);
    if (existsSync(spec.socket)) unlinkSync(spec.socket);
    server = createServer((conn: Conn) => {
      conn.setEncoding("utf8");
      let buf = "";
      conn.on("data", (chunk: string) => {
        buf += chunk;
        const i = buf.indexOf("\n");
        if (i < 0) return;
        void answer(conn, buf.slice(0, i));
        buf = "";
      });
      conn.on("error", (e: unknown) => log("control connection failed", { error: (e as Error).message }));
    });
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(spec.socket, resolve);
    });
    save({ threadId: r.thread.id, status: "idle" });
    log(spec.threadId ? "thread resumed" : "thread started", {
      session: spec.session,
      threadId: r.thread.id,
    });
    void req<GetAccountRateLimitsResponse>("account/rateLimits/read", undefined).then(
      (r) => storeLimits(r?.rateLimitsByLimitId?.codex ?? r?.rateLimits),
      (e: Error) => log("rate limits not read", { error: e.message }),
    );
    if (spec.prompt) await serial(() => startTurn(spec.prompt!));
    setInterval(() => void look(), pollMs);
  } catch (e) {
    return finish(1, failed("codex driver start", e));
  }
}

/**
 * Whether something answers a connect on SOCKET (a live driver). A refused connect or no file is false; one that
 * neither connects nor fails in 2 s counts as an answer, so a doubt never takes a live driver's socket.
 */
function answers(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const conn = createConnection(socket);
    const done = (live: boolean) => {
      clearTimeout(timer);
      conn.destroy();
      resolve(live);
    };
    const timer = setTimeout(() => done(true), 2_000);
    conn.on("connect", () => done(true));
    conn.on("error", () => done(false));
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** P, rejected with a Deadline past MS. */
function bounded<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Deadline(`codex app-server: no reply to ${what} in ${ms} ms`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

if (isMain(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: codex-driver.ts <spec file>");
    process.exit(2);
  }
  void drive(JSON.parse(readFileSync(file, "utf8")) as DriverSpec);
}
