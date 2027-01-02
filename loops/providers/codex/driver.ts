// The driver of one Codex session (offload-codex-app-server-1): a small process that owns the session's
// `codex app-server` (app-server.ts, through rpc.ts) and its one thread. Run as `node driver.ts <spec file>`; the
// spec (files.ts DriverSpec, JSON) names the session, cwd, env, model, effort, prompt, hook args (hooks.ts), writable
// dirs, log, state file, control socket, the companion's command and an optional thread to resume.
//
// First it probes the control socket: a driver answering there holds the session, and this one exits non-zero
// naming the socket, writing no state and starting nothing; a refused connect (a stale socket) carries on.
// It starts the thread (or resumes it), starts the first turn with the prompt, writes the state file (DriverState)
// on each change and appends every line app-server writes to the log. On the control socket (control.ts) `input`
// steers the running turn or starts a turn when idle; a steer refused because the
// turn ended (app-server's "no active turn" refusal, or a `turn/completed` for that turn already in) starts a new
// turn, and any other refusal fails the input, starting none, so no turn starts over a live one; `stop` interrupts
// a running turn, waits for its end up to a grace, closes app-server, removes the socket and exits; `state` answers
// the state. SIGTERM and SIGINT stop it the same way, interrupting a running turn first; one that comes
// while a stop is under way is logged and dropped. App-server exiting under it ends it, the state file saying so.
//
// It tells its companion (companion.ts) what a caller may want to know or keep, and keeps none of it itself: each
// `thread/tokenUsage/updated` as the session's size (the larger of the last turn's input and cached input tokens),
// each `account/rateLimits/updated`, and one `account/rateLimits/read` once the thread is up, as its limits (log.ts
// snapshotLimits maps them), a draft written (turns.ts), a turn's start and end, the thread idle, and the first
// command of a run whose output shows the sandbox refusing a write (sandboxDenial; RISA-4381: the session stalls
// while its log stays fresh).
//
// Codex's own helper agents (RISA-6373) are threads of their own, told on the same connection: what one says is not
// the session's, so its size, messages, drafts and turn ends are left out. The record of commands (commands.ts) has
// what it runs, and a sandbox denial or a refused login it meets is told, as the session meets them too.
//
// A text the companion hands over goes to `input`, in the control requests' order, under an id Codex gives back
// once the text is in the thread. One marked ONCE starts a turn after a failed steer only where app-server itself
// refused it: after any other failure Codex may have it (turn-facts.ts keeps what became of each, by turn). An idle thread due a carry-on
// turn (wake.ts) starts one once the companion says so, on a thread still idle with no stop asked; with the
// companion given up, it tries that once more, and wakes by itself if it dies again. What a turn was given before its
// login was refused opens the next turn, a carry-on one if no text comes first (owed-texts.ts). Told that the session is over, it ends itself, closing app-server (an idle
// thread only; a running one is left its turn). With no companion nothing wakes.
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isMain } from "../../shared/is-main.mjs";
import { Deadline, sleep, startAppServer, type AppServer } from "./app-server.ts";
import { chatFileOf } from "./chat-file.ts";
import { recordCommands } from "./commands.ts";
import { NotSent, companionOf, type Companion } from "./companion.ts";
import { answers, serveControl, type Answer, type DriverRequest } from "./control.ts";
import { SOCKET_PATH_MAX, readDriverState, type DriverSpec, type DriverState } from "./files.ts";
import { trustedHooks, type HooksListed } from "./hooks.ts";
import { ownSnapshot } from "./limits.ts";
import { snapshotLimits } from "./log.ts";
import { loginRefused } from "./outage.ts";
import { owedTexts } from "./owed-texts.ts";
import { NoAnswer, RpcRefusal } from "./rpc.ts";
import type {
  AccountRateLimitsUpdatedNotification,
  AgentMessageDeltaNotification,
  CodexRpc,
  GetAccountRateLimitsResponse,
  ItemCompletedNotification,
  ModelReroutedNotification,
  RateLimitSnapshot,
  SandboxPolicy,
  ThreadOpened,
  ThreadSettingsUpdatedNotification,
  ThreadTokenUsageUpdatedNotification,
  TurnCompletedNotification,
  TurnStartParams,
  TurnSteerParams,
} from "./rpc.ts";
import { turnFacts } from "./turn-facts.ts";
import { turnsOf } from "./turns.ts";
import { CARRY_ON_TEXT, MAX_BLIND_WAKES, WAKE_MS, wakeTimer } from "./wake.ts";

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

/** A text's id, given back by Codex as its item's `clientId`; ONCE: it is never sent where Codex may have it. */
type TextId = { id: string; once: boolean };
type OwnId = TextId & { once: false; own: true };

type Log = (event: string, data?: Record<string, unknown>) => void;

/** A line of the driver's own in the session's log TO (a file or its descriptor). */
const logTo =
  (to: string | number): Log =>
  (event, data = {}) =>
    appendFileSync(
      to,
      JSON.stringify({ risa: "codex-driver", at: new Date().toISOString(), event, ...data }) + "\n",
    );

/** SPEC's state, saved whole (by rename) at once and on each change. */
function stateOf(spec: DriverSpec, log: Log) {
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
  // A relaunch keeps the turn counters its predecessor saved; a state file it cannot read is only logged.
  let priorError = "";
  try {
    const nextN = readDriverState(spec.state)?.nextN;
    if (nextN) state.nextN = nextN;
  } catch (e) {
    priorError = (e as Error).message;
  }
  save({});
  if (priorError) log("state counters not read", { error: priorError });
  return { state, save };
}

/** Runs the driver for SPEC: it ends with the process (finish exits). */
export async function drive(spec: DriverSpec): Promise<void> {
  // A driver answering on the socket owns the session: this one touches nothing of it (no state, no app-server, no
  // thread, no socket) and exits. A refused connect or no file is a stale socket or none; it is unlinked below.
  if (await answers(spec.socket)) {
    const error = `codex driver: ${spec.socket} answers: another driver holds it`;
    console.error(error);
    logTo(spec.log)("refused", { error });
    process.exit(1);
  }
  const graceMs = spec.stopGraceMs ?? 10_000;
  const logFd = openSync(spec.log, "a");
  const log = logTo(logFd);
  const { state, save } = stateOf(spec, log);
  const env = { ...process.env, ...spec.env };

  let server: Awaited<ReturnType<typeof serveControl>> | null = null;
  let app: AppServer | null = null;
  let companion: Companion | null = null;
  const chatFile = spec.chatFile
    ? chatFileOf({
        file: spec.chatFile,
        log,
        unsaved: (u) => companion?.tell({ tell: "unsaved", ...u }),
        saved: (id, isIn) => facts.saved(id, isIn),
      })
    : null;
  let finishing = false;
  let stopping = false;
  /** Ends the driver: the state file says why, app-server closes, the socket goes, the companion ends. */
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
    // Closed first: a text on its way is refused by it, which the companion hears before its end.
    await app?.close();
    chatFile?.close();
    companion?.end();
    process.exit(code);
  };

  if (Buffer.byteLength(spec.socket) > SOCKET_PATH_MAX)
    return finish(1, `codex driver: the socket path is over ${SOCKET_PATH_MAX} bytes: ${spec.socket}`);

  const codex = startAppServer({ spec, env, logFd, log });
  app = codex;
  const req = codex.request;

  // Control requests, the companion's texts and a wake run one at a time, in order.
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

  /** An idle thread's carry-on turn; one that fails waits a whole interval again, never a hot loop of failing turns. */
  const carryOn = () =>
    void serial(async () => {
      // A request that came first may have started a turn, or asked a stop.
      if (finishing || stopping || state.status !== "idle" || !wake.due()) return;
      log("wake", { why: "timer" });
      try {
        await startTurn(null, { id: randomUUID(), once: false });
      } catch (e) {
        failed("wake", e);
        wake.set();
      }
    });
  /** The carry-on turns started since the companion was given up. */
  let blindWakes = 0;
  companion = spec.companion?.length
    ? companionOf({
        command: spec.companion,
        cwd: spec.cwd,
        env,
        logFd,
        log,
        restartMs: spec.companionRestartMs,
        hello: () => ({
          session: spec.session,
          pid: process.pid,
          startedMs: Date.now() - process.uptime() * 1000,
          idle: state.status === "idle",
          due: wake.due(),
          thread: state.threadId,
          turnId: state.status === "running" ? state.turnId : null,
          chatFile: spec.chatFile ?? null,
        }),
        take: (text, of) =>
          serial(async () => {
            if (finishing || stopping) throw new NotSent("the session is stopping");
            return input(text, of);
          }),
        wake() {
          // Its own word that the session isn't over: only that opens the bound on blind wakes again.
          blindWakes = 0;
          return carryOn();
        },
        over(why) {
          if (state.status !== "idle" || finishing || stopping) return;
          log("woke to an end", { why });
          void finish(0);
        },
        gone() {
          save({ companion: "gone" });
          if (!wake.due()) return;
          if (blindWakes < MAX_BLIND_WAKES) {
            blindWakes++;
            return carryOn();
          }
          // Nobody can say whether the session is over: no more turns, only another try of the companion later.
          log("not woken", { why: "no companion", wakes: blindWakes });
          wake.set();
        },
        back() {
          save({ companion: undefined });
        },
      })
    : null;
  const wakeMs = Number(env.RISA_CODEX_WAKE_MS) > 0 ? Number(env.RISA_CODEX_WAKE_MS) : WAKE_MS;
  const wake = wakeTimer(wakeMs, () => {
    // One given up gets a fresh try, which ends in its say or in `gone`: it may hold claims to give back.
    if (state.companion === "gone" && companion?.retry()) return;
    // One that runs again but hasn't said a word yet is told like any other (RISA-4847).
    companion?.tell({ tell: "idle", due: true });
  });

  const turns = turnsOf({ spec, state, save, log, onDraft: () => companion?.tell({ tell: "draft" }) });
  const facts = turnFacts(
    (end) => companion?.tell({ tell: "turn-end", ...end }),
    (id) => companion?.entered(id),
  );
  const tellSize = (p: ThreadTokenUsageUpdatedNotification) => {
    const last = p?.tokenUsage?.last;
    if (!last) return;
    const size = Math.max(Number(last.inputTokens) || 0, Number(last.cachedInputTokens) || 0);
    companion?.tell({ tell: "size", size });
  };
  const tellLimits = (snapshot: RateLimitSnapshot | null | undefined) => {
    const limits = snapshotLimits(snapshot);
    // None of the account's own: another meter's snapshot, or none at all.
    if (Object.keys(limits).length) companion?.tell({ tell: "usage", limits, at: Date.now() });
  };
  /** The thread's own model; a turn Codex rerouted ran on another, which the state says until the next turn. */
  let ownModel: string | undefined;
  let rerouted: string | null = null;
  const runsOn = (model: string | undefined) => {
    if (model) save({ model: (ownModel = model) });
  };
  let denied = false;
  const tellDenial = (p: ItemCompletedNotification) => {
    // With no sandbox, such a line is the system's own.
    const line = spec.fullAccess ? null : sandboxDenial(p?.item);
    if (!line || denied) return;
    denied = true;
    const command = String((p.item as { command?: unknown }).command ?? "");
    log("sandbox denial", { line, command });
    const thread = p.threadId ?? state.threadId ?? "";
    companion?.tell({ tell: "denial", line, command, thread, log: spec.log, cwd: spec.cwd });
  };

  const sandboxPolicy: SandboxPolicy = spec.fullAccess
    ? { type: "dangerFullAccess" }
    : { type: "workspaceWrite", writableRoots: spec.writable, networkAccess: true };
  // With no sandbox, `never` refuses outright each command Codex flags (an `rm -f`): its own reviewer judges those.
  const approvals = spec.fullAccess
    ? { approvalPolicy: "on-request", approvalsReviewer: "auto_review" }
    : { approvalPolicy: "never" };
  const completed = new Set<string>();
  const owed = owedTexts();
  let idleWaiters: (() => void)[] = [];
  const toIdle = () => {
    save({ status: "idle" });
    wake.set();
    companion?.tell({ tell: "idle", due: false });
    for (const w of idleWaiters) w();
    idleWaiters = [];
  };

  /** TEXT as a request's input, sent under the id OF gives. */
  const inputOf = (text: string, of: TextId | OwnId) => ({
    threadId: state.threadId ?? "",
    input: [{ type: "text" as const, text, text_elements: [] }],
    ...("own" in of ? {} : { clientUserMessageId: of.id }),
  });

  /** The id of a text nobody gave one: the driver's own, which Codex isn't told. */
  const newId = (): OwnId => ({ id: randomUUID(), once: false, own: true });

  /** Starts a turn of TEXT on the thread, after what an earlier one still owes (null: that, or the carry-on text); its id. */
  const startTurn = async (text: string | null, of: TextId | OwnId = newId()): Promise<string> => {
    // A once text goes as it is: what is owed waits for the next turn.
    const opening = of.once ? null : owed.opening();
    const words = [opening, text].filter((t) => t !== null).join("\n\n") || CARRY_ON_TEXT;
    const params: TurnStartParams = { ...inputOf(words, of), ...approvals, sandboxPolicy };
    if (of.once) facts.start(of.id);
    else owed.give(of.id, { own: text, opens: true, named: !("own" in of) });
    let id: string | null = null;
    try {
      id = (await req<{ turn: { id: string } }>("turn/start", params)).turn.id;
    } finally {
      if (of.once) facts.started(of.id, id);
      else if (id) owed.inTurn(of.id, id);
      else owed.untaken(of.id);
    }
    // A reroute told before the answer is this turn's.
    save({ turnId: id, status: "running", ...(rerouted === id ? {} : { model: ownModel }) });
    wake.clear();
    companion?.tell({ tell: "turn-start", turnId: id });
    if (completed.has(id)) toIdle();
    log("turn started", { turnId: id });
    return id;
  };

  const input = async (
    text: string,
    of: TextId | OwnId = newId(),
  ): Promise<{ via: "steer" | "start"; turnId: string }> => {
    if (state.status === "running" && state.turnId) {
      const turnId = state.turnId;
      const params: TurnSteerParams = { ...inputOf(text, of), expectedTurnId: turnId };
      if (of.once) facts.steer(of.id, turnId);
      else owed.give(of.id, { own: text, opens: false, named: !("own" in of) });
      try {
        await req("turn/steer", params);
        if (of.once) facts.steered(of.id, turnId, false);
        else owed.inTurn(of.id, turnId);
        log("steered", { turnId });
        return { via: "steer", turnId };
      } catch (e) {
        const error = (e as Error).message;
        // For any text but a once one, a reply that says nothing counts as taken: never given a second time for it.
        if (!of.once && e instanceof NoAnswer) {
          owed.inTurn(of.id, turnId);
          log("steered", { turnId, reply: error });
          return { via: "steer", turnId };
        }
        const refused = e instanceof RpcRefusal;
        if (of.once) facts.steered(of.id, turnId, refused);
        else owed.untaken(of.id);
        const known = of.once ? refused : !(e instanceof Deadline);
        const ended = known && (completed.has(turnId) || TURN_ENDED.test(error));
        if (finishing || !ended) {
          // The turn may still be live: a turn started now would run over it.
          log("steer failed", { turnId, error });
          throw e;
        }
        // The turn ended as the steer went: the input starts a turn of its own.
        log("steer refused", { turnId, error });
      }
    }
    return { via: "start", turnId: await startTurn(text, of) };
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

  const answer = async (line: string): Promise<Answer> => {
    try {
      const r = JSON.parse(line) as DriverRequest;
      if (r.op === "state") return { reply: { ok: true, state } };
      if (r.op === "input") return { reply: { ok: true, ...(await serial(() => input(String(r.text)))) } };
      if (r.op === "stop") {
        if (r.pid !== undefined && r.pid !== process.pid)
          return { reply: { ok: false, error: `the driver here is pid ${process.pid} now, not ${r.pid}` } };
        stopping = true;
        await serial(stop);
        return { reply: { ok: true }, after: () => void finish(0) };
      }
      return { reply: { ok: false, error: `codex driver: no op ${(r as { op: unknown }).op}` } };
    } catch (e) {
      return { reply: { ok: false, error: failed("control request", e) } };
    }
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

  /** Whether P is of a helper's thread. Before the session's own is known there is none. */
  const ofHelper = (p: { threadId?: string } | null | undefined) =>
    !!state.threadId && !!p?.threadId && p.threadId !== state.threadId;

  /** The trust this launch's own hooks need to run in its thread; null for a launch with none. Throws where Codex lists none of them: no session runs without its guards (RISA-6389). */
  const trustOwnHooks = async () => {
    if (!spec.hookArgs.length) return null;
    const unguarded = (why: string) =>
      new Error(`Codex can't run Risa's hooks (${why}), so the session would have no guards: not started`);
    const listed = await req<HooksListed>("hooks/list", { cwds: [spec.cwd] }).catch((e: unknown) => {
      throw unguarded((e as Error).message);
    });
    const trusted = trustedHooks(listed);
    if (!Object.keys(trusted).length) throw unguarded("hooks/list names none of this launch's");
    return trusted;
  };

  const subscribe = (rpc: CodexRpc) => {
    if (spec.commands) recordCommands(rpc, { file: spec.commands, session: spec.session, log });
    rpc.on<TurnCompletedNotification>("turn/completed", (p) => {
      const { status, error } = p.turn;
      const refused = !!error && loginRefused(error);
      const ended = { turnId: p.turn.id, status, ...(error ? { error } : {}) };
      if (ofHelper(p)) {
        log("helper turn completed", { threadId: p.threadId, ...ended });
        if (refused) companion?.tell({ tell: "login", refused, at: Date.now() });
        return;
      }
      completed.add(p.turn.id);
      log("turn completed", ended);
      if (refused || status === "completed") companion?.tell({ tell: "login", refused, at: Date.now() });
      facts.completed(p.turn.id, p.turn.status, state.turnId);
      owed.ended(p.turn.id, refused ? "refused" : status === "failed" ? "failed" : "done");
      if (p.turn.id === state.turnId) toIdle();
    });
    rpc.on<ItemCompletedNotification>("item/completed", (p) => {
      tellDenial(p);
      if (ofHelper(p)) return;
      turns.completed(p);
      facts.item(p);
      const { clientId } = p.item as { clientId?: string | null };
      if (p.item.type === "userMessage") owed.item(clientId ?? null, p.turnId);
      if (chatFile) chatFile.completed(p);
      else if (clientId) facts.saved(clientId, true);
      if (clientId && facts.isSaving(clientId)) companion?.confirmed(clientId);
    });
    rpc.on<AgentMessageDeltaNotification>("item/agentMessage/delta", (p) => {
      if (!ofHelper(p)) turns.delta(p);
    });
    rpc.on<ThreadTokenUsageUpdatedNotification>("thread/tokenUsage/updated", (p) => {
      if (!ofHelper(p)) tellSize(p);
    });
    rpc.on<ThreadSettingsUpdatedNotification>("thread/settings/updated", (p) => {
      if (p?.threadId === state.threadId) runsOn(p.threadSettings?.model);
    });
    rpc.on<ModelReroutedNotification>("model/rerouted", (p) => {
      if (!p?.toModel || p.threadId !== state.threadId) return;
      rerouted = p.turnId;
      save({ model: p.toModel });
    });
    rpc.on<AccountRateLimitsUpdatedNotification>("account/rateLimits/updated", (p) =>
      tellLimits(p?.rateLimits),
    );
  };

  try {
    const rpc = await codex.connect();
    void rpc.exited.then(() => finish(1, `codex app-server exited (${codex.exitedHow()})`));
    subscribe(rpc);
    const hookState = await trustOwnHooks();
    const config = {
      ...(spec.fullAccess
        ? {}
        : {
            "sandbox_workspace_write.writable_roots": spec.writable,
            "sandbox_workspace_write.network_access": true,
          }),
      // By this dotted key alone: a nested `hooks` table would take the place of the hooks themselves.
      ...(hookState ? { "hooks.state": hookState } : {}),
    };
    const threadParams = {
      cwd: spec.cwd,
      model: spec.model || null,
      ...approvals,
      sandbox: spec.fullAccess ? "danger-full-access" : "workspace-write",
      ...(Object.keys(config).length ? { config } : {}),
    };
    const r = spec.threadId
      ? await req<ThreadOpened>("thread/resume", { threadId: spec.threadId, ...threadParams })
      : await req<ThreadOpened>("thread/start", threadParams);
    if (existsSync(spec.socket)) unlinkSync(spec.socket);
    server = await serveControl(spec.socket, answer, log);
    save({ threadId: r.thread.id, status: "idle" });
    runsOn(r.model);
    wake.set();
    log(spec.threadId ? "thread resumed" : "thread started", {
      session: spec.session,
      threadId: r.thread.id,
    });
    void req<GetAccountRateLimitsResponse>("account/rateLimits/read", undefined).then(
      (r) => tellLimits(ownSnapshot(r)),
      (e: Error) => log("rate limits not read", { error: e.message }),
    );
    if (spec.prompt) await serial(() => startTurn(spec.prompt!));
    // Only now: a text it hands over never comes before the prompt.
    if (!finishing) companion?.start();
  } catch (e) {
    return finish(1, failed("codex driver start", e));
  }
}

if (isMain(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: driver.ts <spec file>");
    process.exit(2);
  }
  void drive(JSON.parse(readFileSync(file, "utf8")) as DriverSpec);
}
