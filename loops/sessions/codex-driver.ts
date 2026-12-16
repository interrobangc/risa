// The driver of one Codex session (offload-codex-app-server-1): a small process that owns the session's
// `codex app-server` (stdio, through codex-rpc.ts) and its one thread. Run as `node codex-driver.ts <spec file>`;
// the spec (DriverSpec, JSON) names the session, cwd, env, model, prompt, hook args (codex-hooks.ts), writable
// dirs, log, state file, control socket and an optional thread to resume.
//
// It starts the thread (or resumes it), starts the first turn with the prompt, writes the state file (DriverState)
// on each change and appends every line app-server writes to the log. On the control socket it takes one JSON
// line and answers one: `input` steers the running turn (a steer refused because the turn just ended starts a
// new turn) or starts a turn when idle; `stop` interrupts a running turn, waits for its end up to a grace, closes
// app-server, removes the socket and exits; `state` answers the state. App-server exiting under it ends it, the
// state file saying so. Every request it sends has a deadline: one past it fails loudly, never waits forever.
//
// Live readings: each `thread/tokenUsage/updated` stores the session's context size (the larger of the last
// turn's input and cached input tokens) through context.ts writeCodexSize, in the context folder beside
// RISA_SESSIONS_DIR (the spec's env, else its own), which the context hook reads; each
// `account/rateLimits/updated`, and one `account/rateLimits/read` once the thread is up, writes the session's
// usage reading (usage.ts writeCodexReading, under `codex:<home>`; codex-log.ts snapshotLimits maps it). A
// reading that fails to write is logged; the session goes on.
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
import { isMain } from "../shared/is-main.mjs";
import { CODEX } from "../config/host.ts";
import { snapshotLimits } from "../cost/codex-log.ts";
import { usageDirOf, writeCodexReading } from "../cost/usage.ts";
import { HOOK_TRUST_BYPASS } from "./codex-hooks.ts";
import { writeCodexSize } from "./context.ts";
import {
  connect,
  type AccountRateLimitsUpdatedNotification,
  type CodexRpc,
  type GetAccountRateLimitsResponse,
  type RateLimitSnapshot,
  type SandboxPolicy,
  type ThreadTokenUsageUpdatedNotification,
  type TurnCompletedNotification,
} from "./codex-rpc.ts";

export interface DriverSpec {
  /** The session's name (its record's): the log, and the session its size and usage readings are under. */
  session: string;
  cwd: string;
  /**
   * Variables set over the driver's own env for app-server (the session's RISA_SESSION_ID among them); its
   * RISA_SESSIONS_DIR, RISA_USAGE_DIR and CODEX_HOME place the live readings too.
   */
  env?: Record<string, string>;
  /** The model; "" or none leaves Codex its own default. */
  model?: string;
  /** The first turn's text; none leaves the thread idle. */
  prompt?: string;
  /** Risa's hooks (codexHooks's args). */
  hookArgs: string[];
  /** Every folder the thread may write beside CWD (the outbox among them). */
  writable: string[];
  log: string;
  state: string;
  socket: string;
  /** A thread to resume (`thread/resume`) in place of a new one. */
  threadId?: string;
  /** Each request's deadline, ms (default 60 s). */
  requestMs?: number;
  /** How long a stop waits for the interrupted turn to end, ms (default 10 s). */
  stopGraceMs?: number;
}

export type DriverStatus = "starting" | "running" | "idle" | "ended";
export interface DriverState {
  pid: number;
  threadId: string | null;
  turnId: string | null;
  status: DriverStatus;
  /** Why the driver ended, or the last request that failed. */
  error?: string;
}

export type DriverRequest = { op: "input"; text: string } | { op: "stop" } | { op: "state" };

/** The longest control socket path both macOS (104 bytes with its NUL) and Linux (108) take. */
export const SOCKET_PATH_MAX = 103;

/** The parts of a control connection the driver uses. */
type Conn = {
  setEncoding(enc: string): unknown;
  on(event: string, fn: (chunk: string) => void): unknown;
  end(data: string, cb?: () => void): unknown;
};

/** A request that got no reply by its deadline. */
class Deadline extends Error {}

/** The state file FILE holds, or null when there is none yet (save writes it whole, by rename). */
export function readDriverState(file: string): DriverState | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as DriverState;
  } catch (e) {
    // fallback: no state file yet (a driver starting or never run); anything else is raised
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Sends REQ to the driver listening on SOCKET; its answer. Rejects past MS or when nothing listens. */
export function driverRequest(socket: string, req: DriverRequest, ms = 10_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const conn = createConnection(socket);
    let buf = "";
    const timer = setTimeout(() => {
      conn.destroy();
      reject(new Error(`codex driver: no answer to ${req.op} in ${ms} ms`));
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
  const requestMs = spec.requestMs ?? 60_000;
  const graceMs = spec.stopGraceMs ?? 10_000;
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
  save({});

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
      if (!gone) child.kill("SIGKILL");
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

  const args = [
    "app-server",
    ...spec.hookArgs,
    ...(spec.hookArgs.includes(HOOK_TRUST_BYPASS) ? [] : [HOOK_TRUST_BYPASS]),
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
  const storeSize = (p: ThreadTokenUsageUpdatedNotification) => {
    const last = p?.tokenUsage?.last;
    if (!last || !env.RISA_SESSIONS_DIR) return;
    const size = Math.max(Number(last.inputTokens) || 0, Number(last.cachedInputTokens) || 0);
    try {
      writeCodexSize(env.RISA_SESSIONS_DIR, spec.session, { pid: process.pid, size });
    } catch (e) {
      log("size not stored", { error: (e as Error).message });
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
  const toIdle = () => {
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
        if (e instanceof Deadline || finishing) throw e;
        // The turn ended as the steer went: the input starts a turn of its own.
        log("steer refused", { turnId, error: (e as Error).message });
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

  const answer = async (conn: Conn, line: string) => {
    let reply: object;
    let after: (() => void) | null = null;
    try {
      const r = JSON.parse(line) as DriverRequest;
      if (r.op === "state") reply = { ok: true, state };
      else if (r.op === "input") reply = { ok: true, ...(await serial(() => input(String(r.text)))) };
      else if (r.op === "stop") {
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

  process.on("SIGTERM", () => void finish(143, "codex driver: SIGTERM"));
  process.on("SIGINT", () => void finish(130, "codex driver: SIGINT"));

  try {
    rpc = await bounded(connect(child, { version: "risa" }), requestMs, "initialize");
    void rpc.exited.then(() => finish(1, `codex app-server exited (${exitedHow || "unknown"})`));
    rpc.on<TurnCompletedNotification>("turn/completed", (p) => {
      completed.add(p.turn.id);
      log("turn completed", { turnId: p.turn.id, status: p.turn.status });
      if (p.turn.id === state.turnId) toIdle();
    });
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
  } catch (e) {
    return finish(1, failed("codex driver start", e));
  }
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
