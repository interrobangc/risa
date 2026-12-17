// The runner seam (offload-runner-0): the one module that launches, resumes, stops and
// checks a session through its CLI. One adapter a CLI, picked by runnerFor(record | cli):
//
//   - Claude: Claude Code's background sessions. It owns every spawn of `claude --bg`,
//     `claude --bg --resume`, `claude stop` and `claude agents --json`, and the `claude
//     attach` line. The facts it relies on are headless.ts's (the spike's): `--bg` prints
//     `backgrounded · <id> · <name>` and picks the session's UUID itself; `agents --json` is
//     one array of the config folder's live sessions; one daemon per config folder, so every
//     command runs under the folder the session was started in (the record's configDir); a
//     resume is `--bg --resume <sessionId> "<prompt>"` and nothing else.
//   - Codex: one detached driver process (codex-driver.ts) a session, holding its `codex
//     app-server` and thread (offload-codex-app-server-1). Launch writes the driver's spec file
//     (the caller's DriverSpec, the only copy) and waits for the driver's state file to name the
//     thread; the record's pid is the driver's, its sessionId the thread's. Stop asks the driver
//     on its control socket (interrupt the turn, then exit), and signals its process tree only
//     past a grace or with no socket. Resume gives a live driver the prompt as input (a steer, or a
//     turn on an idle thread), and replaces a dead one with a driver from the same spec resuming
//     the record's thread. It has nothing to attach to.
//
// The policy (settings files, records, refusals of a live or a non-headless record) stays in
// headless.ts, which calls this; sessions.ts's liveness reads `state` and `rows` here. This
// module imports neither of them. RISA_CLAUDE_BIN (host.ts claudeBin) is the claude it runs;
// RISA_HEADLESS_WAIT the seconds a launch waits for its session (default 30).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CODEX, claudeBin, claudeEnv, claudeEnvPrefix } from "../config/host.ts";
import { SOCKET_PATH_MAX, codexFileOf, readDriverState, type DriverSpec } from "./codex-driver-files.ts";

/** A row of `claude agents --json`. */
export type AgentRow = {
  pid?: number;
  id?: string;
  sessionId?: string;
  name?: string;
  kind?: string;
  startedAt?: number;
  status?: string | null;
  waitingFor?: unknown;
  state?: string;
  cwd?: string;
};

/** Which row a caller wants: by `--bg`'s printed id, else the session's id, else its name. */
export type Want = { bgId?: string | null; sessionId?: string; name?: string };

/** A process table: pid to its parent and command line. */
export type ProcTable = Map<number, { ppid: number; args: string }>;

/** The record fields the runner reads. */
export type RunnerRecord = {
  cli?: unknown;
  pid?: number;
  bgId?: string;
  sessionId?: string;
  configDir?: string;
  /** A Codex session's spec file (headless.ts gives it a stop and a resume; never a record's field). */
  codexSpec?: string;
  /** Whether a Codex session is live (headless.ts gives a resume its liveState's answer; never a record's field). */
  codexLive?: boolean;
  [key: string]: unknown;
};

/** A launch or a resume's answer: the record's fields. */
export type Launched = {
  pid: number;
  started: string;
  sessionId: string | undefined;
  bgId: string | undefined;
  configDir: string;
};

/** A session's state by its CLI: live under a pid, gone (no row), or unknown (the read failed). */
export type RunnerState =
  | { state: "live"; pid: number; status?: string | null; waitingFor?: unknown }
  | { state: "gone" }
  | { state: "unknown"; cause: string };

/** How a stop went: ok, or not with what the CLI said ("" when ok). */
export type Stopped = { ok: boolean; said: string };

/** `state`'s and `rows`' options: a read made before SINCE isn't used; PASS is the record's pass's start. */
export type RowsOpts = {
  since?: number;
  pass?: number;
  /** Applied to a fresh read before it is kept (sessions.ts: a gone pid's row made pidless). */
  filter?: (rows: unknown) => unknown;
  /** Stands in for the cached read (tests): the parsed output, or throws. */
  rows?: (env: NodeJS.ProcessEnv, since?: number, pass?: number) => unknown;
};

/** A Claude launch: the `--bg` session's name, settings and args under ENV (its config folder). */
export type ClaudeLaunch = {
  name: string;
  display: string;
  launchId: string;
  settingsFile: string;
  args: string[];
  env: NodeJS.ProcessEnv;
};

/** A Codex launch: the driver's spec (its log, state file and socket among it), its file and the driver's env. */
export type CodexLaunch = {
  name: string;
  spec: DriverSpec;
  /** Where the spec is written, beside the session's log: kept for the session's life. */
  specFile: string;
  env: NodeJS.ProcessEnv;
  /** Whether the driver's pid still runs (sessions.ts processOf; a zombie is gone). */
  running: (pid: number) => boolean;
};

export interface Runner {
  readonly cli: string;
  launch(spec: ClaudeLaunch | CodexLaunch): Launched & Record<string, unknown>;
  resume(record: RunnerRecord, prompt: string, name?: string): Launched;
  stop(record: RunnerRecord): Stopped;
  state(record: RunnerRecord, opts?: RowsOpts): RunnerState;
  attachLine(record: RunnerRecord): string | null;
  rows(configDir: string | undefined, opts?: RowsOpts): unknown;
}

/** A launch, resume or stop the runner refuses: its message is the one line said. */
export class Refusal extends Error {}

/** Claude Code's default config folder. */
export const defaultHome = (env = process.env) => join(env.HOME || homedir(), ".claude");

/** The host layer's choice for a recorded config folder: the default unsets the variable. */
export const choiceOf = (dir: string | undefined) =>
  !dir || dir === defaultHome() ? { dir: null, from: "record" } : { dir, from: "record" };

/** The env a claude runs under for a record's config folder. */
const envFor = (configDir: string | undefined): NodeJS.ProcessEnv =>
  claudeEnv(process.env, choiceOf(configDir));

/** The config folder a claude with ENV uses. */
const configDirOf = (env: NodeJS.ProcessEnv = process.env): string =>
  env.CLAUDE_CONFIG_DIR || defaultHome(env);

/** The background row of `agents --json` for BGID, else SESSIONID, else NAME; null. Pure. */
export function rowFor(rows: unknown, { bgId, sessionId, name }: Want): AgentRow | null {
  if (!Array.isArray(rows)) return null;
  const bg = (rows as AgentRow[]).filter((r) => r && typeof r === "object" && r.kind === "background");
  if (bgId) {
    const byBg = bg.find((r) => typeof r.id === "string" && r.id.startsWith(bgId));
    if (byBg) return byBg;
  }
  if (sessionId) {
    const byId = bg.find((r) => r.sessionId === sessionId);
    if (byId) return byId;
  }
  if (name) return bg.find((r) => r.name === name) ?? null;
  return null;
}

/** The background id in `claude --bg`'s output (`backgrounded · <id> · <name>`), or null. Pure. */
export function parseBg(text: string): string | null {
  const m = /^\s*backgrounded\s+·\s+([0-9a-f]{4,})(?:\s+·|\s*$)/m.exec(text ?? "");
  return m ? (m[1] as string) : null;
}

/** The record's fields from a row, its pid's start (epoch ms) and the config folder. Pure. */
export function recordFields(row: AgentRow, startedMs: number, configDir: string): Launched {
  return {
    pid: row.pid as number,
    started: new Date(startedMs).toISOString(),
    sessionId: row.sessionId,
    bgId: row.id,
    configDir,
  };
}

/** claude ARGS under ENV: { code, out } (stdout and stderr together). */
function claude(args: string[], env: NodeJS.ProcessEnv): { code: number; out: string } {
  const r = spawnSync(claudeBin(env), args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.error) return { code: 127, out: r.error.message };
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** The first line of OUT that says something. */
export const firstLine = (out: string): string =>
  out
    .split("\n")
    .map((l: string) => l.trim())
    .find((l: string) => l && !/^Starting background service/.test(l)) ?? "";

/** `agents --json`'s rows, or [] when it fails or doesn't parse (a launch's poll). */
function agents(env: NodeJS.ProcessEnv): AgentRow[] {
  const r = spawnSync(claudeBin(env), ["agents", "--json"], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  try {
    return r.status === 0 ? JSON.parse(r.stdout) : [];
  } catch (e) {
    console.error(`headless: can't parse the agents --json rows: ${(e as Error)?.message ?? e}`);
    return [];
  }
}

/** `agents --json`'s rows under ENV; throws when the call fails or its output doesn't parse. */
function agentsStrict(env: NodeJS.ProcessEnv): unknown {
  const r = spawnSync(claudeBin(env), ["agents", "--json"], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15_000,
  });
  if (r.error) throw r.error;
  if (r.status !== 0)
    throw new Error(
      `${r.stderr ?? ""}`
        .split("\n")
        .find((l: string) => l.trim())
        ?.trim() || `exit ${r.status}`,
    );
  return JSON.parse(r.stdout);
}

/** How long one `agents --json` read serves later records of the same config folder, whatever pass they are of. */
const ROWS_TTL_MS = 2000;
/** How long it serves the records of its own pass (one readRecords), which may be slow over many. */
const PASS_TTL_MS = 60_000;
const rowsRead = new Map<string, { at: number; rows?: unknown; error?: unknown }>();

/**
 * agentsStrict through FILTER, its result (rows or failure) kept per config folder: ROWS_TTL_MS,
 * or PASS_TTL_MS for a record of the pass it was made in (PASS, its start). A read made before
 * SINCE is not used.
 */
function agentsCached(
  env: NodeJS.ProcessEnv,
  since?: number,
  pass?: number,
  filter: (rows: unknown) => unknown = (r) => r,
): unknown {
  const key = env.CLAUDE_CONFIG_DIR ?? "";
  let hit: { at: number; rows?: unknown; error?: unknown } | undefined = rowsRead.get(key);
  const ttl = hit && pass !== undefined && hit.at >= pass ? PASS_TTL_MS : ROWS_TTL_MS;
  if (!hit || Date.now() - hit.at > ttl || (since !== undefined && hit.at < since)) {
    hit = { at: Date.now() };
    try {
      hit.rows = filter(agentsStrict(env));
    } catch (e) {
      hit.error = e;
    }
    rowsRead.set(key, hit);
  }
  if (hit.error) throw hit.error;
  return hit.rows;
}

/** PID's start in epoch ms (`ps -o lstart=`), or null. */
function startOf(pid: number): number | null {
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: process.env.TZ },
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.status !== 0) return null;
  const ms = Date.parse(r.stdout.trim());
  return Number.isNaN(ms) ? null : ms;
}

/** A word safe in a shell line as is, else single-quoted. */
const shWord = (s: string): string =>
  /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The deadline RISA_HEADLESS_WAIT sets from now. */
const waitDeadline = (): number => {
  const secs = Number(process.env.RISA_HEADLESS_WAIT ?? 30);
  return Date.now() + (Number.isFinite(secs) && secs >= 0 ? secs : 30) * 1000;
};

/** Polls `agents --json` every second for the row, up to RISA_HEADLESS_WAIT seconds. */
function waitRow(want: Want, env: NodeJS.ProcessEnv): AgentRow | null {
  const deadline = waitDeadline();
  for (;;) {
    const row = rowFor(agents(env), want);
    if (row && Number.isInteger(row.pid) && (row.pid as number) > 0) return row;
    if (Date.now() >= deadline) return null;
    sleep(1000);
  }
}

/**
 * Runs the `--bg` ARGS under ENV, waits for the row WANT names and returns its
 * fields with the pid's start; on failure stops what it saw start and throws.
 */
function start(name: string, args: string[], want: Want, env: NodeJS.ProcessEnv): Launched {
  const bg = claude(args, env);
  const bgId = parseBg(bg.out);
  const stopIt = (id: string | null | undefined) => {
    if (id) claude(["stop", id], env);
  };
  if (bg.code !== 0) {
    stopIt(bgId);
    throw new Refusal(
      `${name} didn't start headless: ${firstLine(bg.out) || `claude --bg exited ${bg.code}`}`,
    );
  }
  // By the id --bg printed: it picks the session's UUID itself (RISA-3012).
  const row = waitRow({ ...want, bgId }, env);
  if (!row) {
    stopIt(bgId ?? want.sessionId?.slice(0, 8));
    throw new Refusal(`${name} didn't start headless: no agents --json row for it; stopped`);
  }
  const startedMs = startOf(row.pid as number);
  if (startedMs === null) {
    stopIt(row.id ?? bgId);
    throw new Refusal(`${name} didn't start headless: its pid ${row.pid} is gone; stopped`);
  }
  return recordFields({ ...row, id: row.id ?? bgId ?? undefined }, startedMs, configDirOf(env));
}

/** ps -A's pid, ppid and command lines. */
export function processTable(): ProcTable {
  const out = execFileSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "args="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const table: ProcTable = new Map();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), args: m[3] as string });
  }
  return table;
}

/**
 * SIGNAL (SIGTERM by default) to PID and its descendants, from one process table walked down the
 * ppid chain, never by pattern. Null when sent, else what failed. TABLE stands in for ps (tests).
 */
export function terminateTree(
  pid: number,
  table: () => Map<number, { ppid: number }> = processTable,
  signal: NodeJS.Signals = "SIGTERM",
): string | null {
  let rows;
  try {
    rows = table();
  } catch (e) {
    return `reading the process table failed: ${(e as Error)?.message ?? e}`;
  }
  const children = new Map<number, number[]>();
  for (const [p, { ppid }] of rows) children.set(ppid, [...(children.get(ppid) ?? []), p]);
  const tree = [pid];
  for (let i = 0; i < tree.length; i++)
    for (const c of children.get(tree[i] as number) ?? []) if (!tree.includes(c)) tree.push(c);
  for (const p of tree)
    try {
      process.kill(p, signal);
    } catch (e) {
      // A process gone meanwhile is stopped; any other failure is said.
      if ((e as NodeJS.ErrnoException).code !== "ESRCH")
        return `signalling pid ${p} failed: ${(e as Error).message}`;
    }
  return null;
}

/**
 * SIGTERM to a Codex driver PID's process tree and its process group (the runner starts it as
 * the group's leader). Null when sent, else what failed, both failures named.
 */
export function stopCodexRun(pid: number): string | null {
  const left = [terminateTree(pid)];
  try {
    process.kill(-pid, "SIGTERM");
  } catch (e) {
    // A group already gone is stopped; any other failure is said.
    if ((e as NodeJS.ErrnoException).code !== "ESRCH")
      left.push(`signalling group ${pid} failed: ${(e as Error).message}`);
  }
  const said = left.filter(Boolean);
  return said.length ? said.join("; ") : null;
}

/** Claude Code's background sessions. */
export const claudeRunner: Runner = {
  cli: "claude",
  /** `claude --bg --name <d> --session-id <launchId> --settings <file> <args…>`, then its row. */
  launch(spec) {
    const { name, display, launchId, settingsFile, args: rest, env } = spec as ClaudeLaunch;
    const named = rest.some((a) => a === "--name" || a === "-n" || a.startsWith("--name="));
    // --session-id: ignored by --bg since 2.1.340 (RISA-3012) and read by nothing here.
    const args = [
      "--bg",
      ...(named ? [] : ["--name", display]),
      "--session-id",
      launchId,
      "--settings",
      settingsFile,
      ...rest,
    ];
    return start(name, args, { name: named ? undefined : display }, env);
  },
  /** `claude --bg --resume <sessionId> "<prompt>"` only, under the record's config folder. */
  resume(record, prompt, name = String(record.sessionId)) {
    if (!record.sessionId) throw new Refusal(`${name} has no session to resume`);
    return start(
      name,
      ["--bg", "--resume", record.sessionId, prompt],
      { sessionId: record.sessionId },
      envFor(record.configDir),
    );
  },
  /** `claude stop <bgId>` under the record's config folder. */
  stop(record) {
    const r = claude(["stop", String(record.bgId)], envFor(record.configDir));
    return r.code === 0
      ? { ok: true, said: "" }
      : { ok: false, said: firstLine(r.out) || `claude stop exited ${r.code}` };
  },
  /** The daemon's row of the record's bgId (else sessionId), from the cached read of its config folder. */
  state(record, { since, pass, filter, rows } = {}) {
    if (!record?.bgId) return { state: "gone" };
    let list;
    try {
      const env = envFor(record.configDir);
      list = rows ? rows(env, since, pass) : agentsCached(env, since, pass, filter);
    } catch (e) {
      return { state: "unknown", cause: `claude agents failed: ${(e as Error)?.message ?? e}` };
    }
    const row = rowFor(list, { bgId: record.bgId, sessionId: record.sessionId });
    return row && Number.isInteger(row.pid) && (row.pid as number) > 0
      ? { state: "live", pid: row.pid as number, status: row.status, waitingFor: row.waitingFor }
      : { state: "gone" };
  },
  /** `CLAUDE_CONFIG_DIR=<dir> claude attach <bgId>` (`env -u CLAUDE_CONFIG_DIR …` for the default). */
  attachLine(record) {
    if (!record.bgId) return null;
    return `${claudeEnvPrefix(choiceOf(record.configDir))}${shWord(claudeBin())} attach ${shWord(record.bgId)}`;
  },
  /** The config folder's rows, one `agents --json` a pass (throws when the read fails). */
  rows(configDir, { since, pass, filter } = {}) {
    return agentsCached(envFor(configDir), since, pass, filter);
  },
};

/** The driver script a Codex session runs (`node codex-driver.ts <spec file>`). */
const DRIVER = fileURLToPath(new URL("./codex-driver.ts", import.meta.url));

/** How long a stop waits for the driver's answer and then its exit before signalling its tree. */
const STOP_ANSWER_MS = 20_000;
const STOP_EXIT_MS = 5_000;

/**
 * The files of a Codex session NAME under the headless folder DIR (`<sessions>/.headless`): its
 * log, spec, state file and control socket. The socket goes beside them when its path fits
 * SOCKET_PATH_MAX, else under the temp folder, else /tmp, named by LAUNCHID. Pure but for tmpdir.
 */
export function codexFiles(dir: string, name: string, launchId: string) {
  const at = (ext: string) => codexFileOf(dir, name, ext);
  const short = `risa-${launchId.slice(0, 8)}.sock`;
  const socket =
    [at("sock"), join(tmpdir(), short), join("/tmp", short)].find(
      (p) => Buffer.byteLength(p) <= SOCKET_PATH_MAX,
    ) ?? join("/tmp", short);
  return { log: at("log"), specFile: at("spec.json"), state: at("state.json"), socket };
}

/**
 * Sends REQ to the driver on SOCKET and waits up to MS for its answer: `error` null when it said
 * ok, else what failed. Synchronous: one node child runs driverRequest.
 */
function askDriver(
  socket: string,
  req: { op: "input"; text: string } | { op: "stop" },
  ms: number,
): { error: string | null } {
  const code = `import(${JSON.stringify(pathToFileURL(DRIVER).href)})
  .then((m) => m.driverRequest(${JSON.stringify(socket)}, ${JSON.stringify(req)}, ${ms}))
  .then((r) => { if (!r?.ok) { console.error(r?.error ?? "the driver refused the ${req.op}"); process.exit(1); } },
    (e) => { console.error(e?.message ?? String(e)); process.exit(1); });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
    timeout: ms + 5_000,
  });
  if (r.error) return { error: r.error.message };
  return { error: r.status === 0 ? null : firstLine(r.stderr ?? "") || `exit ${r.status}` };
}

/** Whether PID runs and isn't a zombie (`ps -o stat=`): a driver this process started and lost stays one. */
function running(pid: number): boolean {
  const r = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return r.status === 0 && !!r.stdout.trim() && !r.stdout.trim().startsWith("Z");
}

/**
 * SPEC written to SPECFILE, the driver started from it detached in its own process group (its
 * output appended to the spec's log), until its state file names the thread. A driver that names
 * none in RISA_HEADLESS_WAIT, or ends first, is refused, its process tree signalled.
 */
function startDriver(
  name: string,
  spec: DriverSpec,
  specFile: string,
  env: NodeJS.ProcessEnv,
  isRunning: (pid: number) => boolean,
): Launched & { cli: string } {
  mkdirSync(dirname(specFile), { recursive: true });
  mkdirSync(dirname(spec.log), { recursive: true });
  writeFileSync(specFile, `${JSON.stringify(spec, null, 2)}\n`);
  // No state of a former driver.
  rmSync(spec.state, { force: true });
  const fd = openSync(spec.log, "a");
  let pid: number | undefined;
  try {
    const child = spawn(process.execPath, [DRIVER, specFile], {
      cwd: spec.cwd,
      env,
      detached: true,
      stdio: ["ignore", fd, fd],
    });
    child.on("error", () => {}); // no pid, said below
    child.unref();
    pid = child.pid;
  } finally {
    closeSync(fd);
  }
  if (!pid) throw new Refusal(`${name} didn't start headless: the codex driver didn't start`);
  // A driver that names no thread is stopped, its failure to stop said (no record will find it).
  const stopped = () => {
    const left = stopCodexRun(pid as number);
    return left ? `; stopping it failed: ${left}` : "; stopped";
  };
  const deadline = waitDeadline();
  for (;;) {
    const s = readDriverState(spec.state);
    if (s?.status === "ended")
      throw new Refusal(`${name} didn't start headless: codex ended: ${s.error ?? "no error"}${stopped()}`);
    if (s?.threadId && (s.status === "idle" || s.status === "running")) {
      const startedMs = startOf(pid);
      if (startedMs === null) throw new Refusal(`${name} didn't start headless: its pid ${pid} is gone`);
      return {
        pid,
        started: new Date(startedMs).toISOString(),
        sessionId: s.threadId,
        cli: CODEX,
        // A Claude record's, cleared: none of them is a Codex session's.
        bgId: "",
        configDir: "",
      };
    }
    if (!isRunning(pid))
      throw new Refusal(`${name} didn't start headless: the codex driver ended with no thread${stopped()}`);
    if (Date.now() >= deadline)
      throw new Refusal(`${name} didn't start headless: no thread from codex in time${stopped()}`);
    sleep(100);
  }
}

/** Codex sessions: one detached driver a session (codex-driver.ts), no daemon. */
export const codexRunner: Runner = {
  cli: CODEX,
  /**
   * The spec written, the driver started detached in its own process group (its output to the
   * spec's log), until its state file names the thread. A driver that names none in
   * RISA_HEADLESS_WAIT, or ends first, is refused, its process tree signalled.
   */
  launch(launch) {
    const { name, spec, specFile, env, running } = launch as CodexLaunch;
    mkdirSync(dirname(spec.log), { recursive: true });
    // A fresh log; the driver appends to it itself.
    writeFileSync(spec.log, "");
    return startDriver(name, spec, specFile, env, running);
  },
  /**
   * A live driver (the record's `codexLive`) gets PROMPT as `input` on its socket (it steers a running turn or
   * starts one on an idle thread) and the record's pid, started and sessionId come back as they
   * are. A dead one is replaced: the spec (the record's `codexSpec`) rewritten with only the thread
   * to resume (the record's sessionId) and the prompt changed, its env (RISA_SESSION_ID the
   * record's launchId) kept, and a new driver started from it as `launch` does, the log appended to.
   */
  resume(record, prompt, name = String(record.sessionId)) {
    if (!record.sessionId) throw new Refusal(`${name} has no Codex thread to resume`);
    if (typeof record.codexSpec !== "string") throw new Refusal(`${name}: no Codex spec file named`);
    let spec: DriverSpec;
    try {
      spec = JSON.parse(readFileSync(record.codexSpec, "utf8")) as DriverSpec;
    } catch (e) {
      throw new Refusal(`${name}: its spec ${record.codexSpec} can't be read: ${(e as Error)?.message ?? e}`);
    }
    const pid = record.pid;
    // Live by the caller's liveState (pid and its start against the record's), never by the pid alone:
    // a dead driver's pid taken by another process is replaced, not sent input.
    if (record.codexLive && pid) {
      // Two requests at most (a refused steer, then a turn), each under the driver's deadline.
      const ms = 2 * (spec.requestMs ?? 60_000) + 5_000;
      const r = askDriver(spec.socket, { op: "input", text: prompt }, ms);
      if (r.error !== null)
        throw new Refusal(`${name}'s codex driver (pid ${pid}) took no input: ${r.error}`);
      return {
        pid,
        started: String(record.started ?? ""),
        sessionId: record.sessionId,
        bgId: "",
        configDir: "",
      };
    }
    const next: DriverSpec = { ...spec, threadId: record.sessionId, prompt };
    return startDriver(name, next, record.codexSpec, { ...process.env, ...(spec.env ?? {}) }, running);
  },
  /**
   * `stop` on the driver's socket (the record's `codexSpec` names its spec file), then its exit
   * waited for; past that, or with no socket, SIGTERM to its process tree and group. A stop that
   * fell back to the signal says why in `said`, ok or not: the turn may never have been interrupted.
   */
  stop(record) {
    const pid = record.pid as number;
    const why = ((): string => {
      if (typeof record.codexSpec !== "string") return "no spec file named";
      let socket: string;
      try {
        socket = String((JSON.parse(readFileSync(record.codexSpec, "utf8")) as DriverSpec).socket ?? "");
      } catch (e) {
        return `its spec ${record.codexSpec} can't be read: ${(e as Error)?.message ?? e}`;
      }
      if (!socket) return `its spec ${record.codexSpec} names no socket`;
      if (!existsSync(socket)) return `no socket at ${socket}`;
      const refused = askDriver(socket, { op: "stop" }, STOP_ANSWER_MS).error;
      if (refused) return refused;
      const until = Date.now() + STOP_EXIT_MS;
      while (startOf(pid) !== null && Date.now() < until) sleep(100);
      return startOf(pid) === null ? "" : `it answered the stop but didn't exit in ${STOP_EXIT_MS} ms`;
    })();
    if (!why) return { ok: true, said: "" };
    const fell = `the driver didn't stop on its socket: ${why}; its process tree was signalled`;
    const left = stopCodexRun(pid);
    return left ? { ok: false, said: `${fell}, which failed: ${left}` } : { ok: true, said: fell };
  },
  /** By the driver's pid alone (no daemon): live while ps gives it a start. */
  state(record) {
    if (!record?.pid) return { state: "gone" };
    return startOf(record.pid) === null ? { state: "gone" } : { state: "live", pid: record.pid };
  },
  attachLine() {
    return null;
  },
  rows() {
    return [];
  },
};

/** The runner of a record (by its `cli`) or of a CLI's name: Codex's for codex, else Claude's. */
export const runnerFor = (of: RunnerRecord | string | null | undefined): Runner =>
  (typeof of === "string" ? of : of?.cli) === CODEX ? codexRunner : claudeRunner;
