// The Codex adapter of the runner seam (split out of runner.ts, RISA-4156): one detached driver
// process (codex-driver.ts) a session, holding its `codex app-server` and thread
// (offload-codex-app-server-1). Launch writes the driver's spec file (the caller's DriverSpec, the
// only copy) and waits for the driver's state file to name the thread; the record's pid is the
// driver's, its sessionId the thread's. Stop asks the driver on its control socket (interrupt the
// turn, then exit), and signals its process tree only past a grace or with no socket. Resume gives
// a live driver the prompt as input (a steer, or a turn on an idle thread), and replaces a dead
// one with a driver from the same spec resuming the record's thread. It has nothing to attach to.
//
// runner.ts and this module import each other: both use the other only at run time, never at
// module load (runnerFor reads codexRunner, this reads runner.ts's helpers inside its functions).
// sessions.ts (which imports runner.ts) gives `state` its processOf, likewise at run time only.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CODEX } from "../config/host.ts";
import { loginRefusal } from "../config/login.ts";
import { SOCKET_PATH_MAX, codexFileOf, readDriverState, type DriverSpec } from "./codex-driver-files.ts";
import {
  Refusal,
  firstLine,
  sleep,
  startOf,
  terminateTree,
  waitDeadline,
  type CodexLaunch,
  type Launched,
  type Runner,
} from "./runner.ts";
import { processOf } from "./sessions.ts";

/**
 * SIGTERM to a Codex driver PID's process tree and its process group (the runner starts it as
 * the group's leader). Null when sent, else what failed, both failures named.
 */
export function stopCodexRun(pid: number): string | null {
  const left = [terminateTree(pid)];
  try {
    process.kill(-pid, "SIGTERM");
  } catch (e) {
    // A group already gone is stopped, as is one left only zombies (macOS says EPERM for those:
    // the leader the tree's signal ended, not yet reaped; RISA-4264); any other failure is said.
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ESRCH" && !(code === "EPERM" && !liveInGroup(pid)))
      left.push(`signalling group ${pid} failed: ${(e as Error).message}`);
  }
  const said = left.filter(Boolean);
  return said.length ? said.join("; ") : null;
}

/** Whether process group PGID has a member that isn't a zombie (`ps -A -o pgid=,stat=`). */
function liveInGroup(pgid: number): boolean {
  const r = spawnSync("ps", ["-A", "-o", "pgid=", "-o", "stat="], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
  // Unread, the group is taken as live: the EPERM stands.
  if (r.status !== 0) return true;
  return String(r.stdout)
    .split("\n")
    .some((l: string) => {
      const m = /^\s*(\d+)\s+(\S+)/.exec(l);
      return !!m && Number(m[1]) === pgid && !(m[2] as string).startsWith("Z");
    });
}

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
  // Nor a socket a killed driver left behind.
  rmSync(spec.socket, { force: true });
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
    const env = { ...process.env, ...(spec.env ?? {}) };
    // The login of the Codex home the driver runs on, the spec's (RISA-4269).
    const out = loginRefusal(CODEX, { env });
    if (out) throw new Refusal(out);
    return startDriver(name, next, record.codexSpec, env, running);
  },
  /**
   * `stop` on the driver's socket (the record's `codexSpec` names its spec file), then its exit
   * waited for; past that, or with no socket, SIGTERM to its process tree and group. A stop that
   * fell back to the signal says why in `said`, ok or not: the turn may never have been interrupted.
   * The socket (read from the spec once) is removed only once the driver is confirmed gone; a
   * driver still running after the signal's wait removes its own as it ends.
   */
  stop(record) {
    const pid = record.pid as number;
    let socket = "";
    const why = ((): string => {
      if (typeof record.codexSpec !== "string") return "no spec file named";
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
    // The driver is confirmed gone: a socket a killed one left goes with it.
    const gone = () => {
      if (socket) rmSync(socket, { force: true });
    };
    if (!why) {
      gone();
      return { ok: true, said: "" };
    }
    const fell = `the driver didn't stop on its socket: ${why}; its process tree was signalled`;
    const left = stopCodexRun(pid);
    if (left) return { ok: false, said: `${fell}, which failed: ${left}` };
    // Gone by its exit after the signal (a zombie counts as gone), never by the signal sent.
    const until = Date.now() + STOP_EXIT_MS;
    while (running(pid) && Date.now() < until) sleep(100);
    if (!running(pid)) gone();
    return { ok: true, said: fell };
  },
  /** By the driver's pid alone (no daemon): live while it runs, a zombie gone (sessions.ts processOf, RISA-4091). */
  state(record) {
    if (!record?.pid) return { state: "gone" };
    return processOf(record.pid) === null ? { state: "gone" } : { state: "live", pid: record.pid };
  },
  attachLine() {
    return null;
  },
  rows() {
    return [];
  },
};
