// The Codex adapter: one detached driver process (../codex/driver.ts) a session, holding its `codex
// app-server` and thread. Launch writes the driver's spec file (the only copy) and waits for the
// driver's state file to name the thread; the record's pid is the driver's, its sessionId the
// thread's. Send gives a live driver a text (a steer, or a turn on an idle thread). Stop asks the
// driver on its control socket (interrupt the turn, then exit), and signals its process tree only
// past a grace or with no socket. Resume replaces a dead driver with one from the same spec,
// resuming the record's thread. There is nothing to attach to. What the driver tells and is told
// goes through its companion (../codex/companion.ts), a command the caller names.
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Effort } from "../../config/machine.ts";
import {
  codexChatFile,
  codexFileOf,
  effortArgs,
  launchFiles,
  readDriverState,
  type DriverSpec,
} from "../codex/files.ts";
import { commandsFile } from "../codex/commands.ts";
import { CODEX } from "../codex/home.ts";
import { codexHooks } from "../codex/hooks.ts";
import { account } from "../codex/login.ts";
import { codexOutage } from "../codex/outage.ts";
import { codexWords, startWords } from "../codex/words.ts";
import { wrote } from "../codex/wrote.ts";
import { LOGIN_LIMIT_MS } from "../login.ts";
import { processOf, processProbe, sleep, startOf, terminateTree } from "../../shared/processes.ts";
import { Refusal, waitDeadline } from "../adapter.ts";
import type {
  Adapter,
  Launch,
  LaunchFound,
  Launched,
  LeftLaunch,
  RunnerRecord,
  StartShape,
} from "../adapter.ts";
import { SOCKET_PATH_MAX } from "../../shared/socket-path.ts";

/** Why nothing runs on it where its command isn't found. */
const MISSING = "Codex isn't installed";

/** The `gpt-…` names: the models a Codex account runs. */
const MODEL = /^gpt-[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Why a start of SHAPE can't run on Codex, or null: it runs in the background only, and takes a
 * model and one prompt. The one rule a launch, a terminal start and the early check read.
 */
function refusal({ terminal, tools, conversation, remote, permissionMode, words = [], prompt }: StartShape) {
  if (terminal) return "a codex session runs in the background only";
  const odd = [
    ...(permissionMode ? ["a permission mode"] : []),
    ...(remote ? ["a remote-control name"] : []),
    ...(conversation ? ["a conversation to go on with"] : []),
    ...(tools ? ["a list of tools"] : []),
    ...words,
  ];
  return odd.length || prompt === false
    ? `a codex launch takes --model and one prompt, not ${odd.join(", ") || "none"}`
    : null;
}

/** LAUNCH's shape, as `refusal` reads it. */
const shapeOf = (launch: Launch, terminal: boolean): StartShape => ({
  terminal,
  tools: !!launch.tools?.only,
  conversation: !!launch.conversation,
  remote: !!launch.remote,
  permissionMode: !!launch.permissionMode,
  words: launch.words ?? [],
  prompt: !!launch.prompt,
});

/** Refuses what LAUNCH asks that a Codex session can't be given. */
function refuseOthers(launch: Launch) {
  const why = refusal(shapeOf(launch, false));
  if (why) throw new Refusal(`${launch.name}: ${why}`);
}

/** The first line of OUT that says something. */
const firstLine = (out: string): string =>
  out
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean) ?? "";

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

/**
 * stopCodexRun on PID, then its exit waited for, up to EXITMS; with KILL, one still there is sent SIGKILL
 * with its group and waited for again. `failed`, what stopCodexRun says; `left`, why it isn't known gone,
 * null once ps finds it gone (a zombie counts): a read that failed is no exit.
 */
export function endCodexRun(
  pid: number,
  { kill = false, exitMs = STOP_EXIT_MS } = {},
): { failed: string | null; left: string | null } {
  const waited = (): string | null => {
    const until = Date.now() + exitMs;
    for (;;) {
      const p = processProbe(pid);
      if (p.state === "gone") return null;
      if (Date.now() >= until) return p.state === "running" ? "it still runs" : p.cause;
      sleep(50);
    }
  };
  const failed = stopCodexRun(pid);
  const left = waited();
  if (!left || !kill) return { failed, left };
  try {
    process.kill(-pid, "SIGKILL");
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ESRCH") return { failed, left: `${left}, and SIGKILL failed: ${message}` };
  }
  return { failed, left: waited() };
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

/**
 * What goes before a Codex prompt: the Claude tools the prompts name, and their stand-ins; TURNLINE,
 * the caller's, says what ending a turn means for this run. INTERACTIVE: the user talks to the session itself.
 */
export const codexPreface = (turnLine: string, interactive = false) =>
  [
    "You are running on the Codex CLI, not Claude Code. The prompt may name tools you don't have:",
    "- No AskUserQuestion, PushNotification, SendMessage, Agent tool, Monitor or background runs (`run_in_background`).",
    interactive
      ? "- The user reads your replies here: by `risa:asking`, ask open questions there, file ones with options (`risa ask --unanswered`)."
      : "- Put a question to the user with `risa ask`, unless the prompt sends your questions elsewhere.",
    "- Message a session with `risa message`. Subagents: `spawn_agent`, then `wait_agent` before your turn ends. Run background commands and waits in the foreground.",
    turnLine,
  ].join("\n");

/**
 * The git folder of the worktree CWD is in, when its `.git` is a pointer file (`gitdir: <path>`),
 * else null (a main checkout, or no checkout). Codex's workspace-write sandbox makes a writable
 * root's pointed-to gitdir read-only, even under a writable `.git` (RISA-4381): only the gitdir
 * named as a root of its own takes commits, so a run in a worktree lists it.
 */
export function worktreeGitdir(cwd: string): string | null {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) {
      if (!statSync(dotGit).isFile()) return null;
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
      return m ? resolve(dir, m[1] as string) : null;
    }
    if (dirname(dir) === dir) return null;
  }
}

/** The driver script a Codex session runs (`node driver.ts <spec file>`). */
const DRIVER = fileURLToPath(new URL("../codex/driver.ts", import.meta.url));
/** The module that talks to a driver on its socket. */
const CONTROL = new URL("../codex/control.ts", import.meta.url).href;

/** How long a stop waits for the driver's answer and then its exit before signalling its tree. */
const STOP_ANSWER_MS = 20_000;
const STOP_EXIT_MS = 5_000;

/**
 * The files of a Codex session NAME under the headless folder DIR (`<sessions>/.headless`): its
 * log, spec, state file and control socket. The socket goes beside them when its path fits
 * SOCKET_PATH_MAX, else under the temp folder, else /tmp, named by LAUNCHID. Pure but for tmpdir.
 */
export function codexFiles(dir: string, name: string, launchId: string) {
  const short = `risa-${launchId.slice(0, 8)}.sock`;
  const socket =
    [codexFileOf(dir, name, "sock"), join(tmpdir(), short), join("/tmp", short)].find(
      (p) => Buffer.byteLength(p) <= SOCKET_PATH_MAX,
    ) ?? join("/tmp", short);
  return { ...launchFiles(dir, name), socket };
}

/**
 * Sends REQ to the driver on SOCKET and waits up to MS for its answer: `error` null when it said
 * ok, else what failed. Synchronous: one node child runs driverRequest.
 */
function askDriver(
  socket: string,
  req: { op: "input"; text: string } | { op: "stop"; pid: number },
  ms: number,
): { error: string | null } {
  const code = `import(${JSON.stringify(CONTROL)})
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

/** Whether PID runs and isn't a zombie: a driver this process started and lost stays one. */
const running = (pid: number): boolean => processOf(pid) !== null;

/** The files RECORD's launch wrote, by the name and the folder the caller adds; null without them. */
const filesOf = ({ name, files }: RunnerRecord) => (name && files ? launchFiles(files, name) : null);

/** The driver's spec in the file RECORD's launch wrote; throws a line saying why it can't be read. */
function specOf(record: RunnerRecord): DriverSpec {
  const file = filesOf(record)?.specFile;
  if (!file) throw new Error("its launch's folder isn't named");
  try {
    return JSON.parse(readFileSync(file, "utf8")) as DriverSpec;
  } catch (e) {
    throw new Error(`its spec ${file} can't be read: ${(e as Error)?.message ?? e}`, { cause: e });
  }
}

/** Whether SPEC's driver takes phone chat, as a record's field: one of an older release keeps no conversation file. */
const chatOf = (spec: DriverSpec): 1 | "" => (spec.chatFile ? 1 : "");

/** The driver a launch left running, whose command line names the spec the launch wrote. */
function find({ name, files, table }: LeftLaunch): LaunchFound {
  const { specFile, state } = launchFiles(files, name);
  const pid = [...table].find(([, p]) => p.args.trim().endsWith(` ${specFile}`))?.[0];
  if (!pid) return { state: "none" };
  const proc = processOf(pid);
  const thread = readDriverState(state);
  if (!proc || thread?.pid !== pid || !thread.threadId)
    return { state: "unknown", cause: `its Codex driver (pid ${pid}) has no thread yet` };
  const spec = specOf({ name, files });
  return {
    state: "live",
    pid,
    fields: {
      pid,
      started: new Date(proc.startedMs).toISOString(),
      sessionId: thread.threadId,
      launchId: spec.env?.RISA_SESSION_ID,
      cli: CODEX,
      model: spec.model,
      chat: chatOf(spec) || undefined,
    },
  };
}

/** The number after the last turn THREAD is known to have had, by SPEC and the state its driver left, read before that goes. */
function numberedTo(spec: DriverSpec, thread: string): number {
  let left = 0;
  try {
    left = readDriverState(spec.state)?.nextN?.[thread] ?? 0;
  } catch (e) {
    // fallback: what the spec was given at the resume before; the clock is past both but where it was set back
    console.error(`codex: ${spec.session}'s last turn number isn't known: ${(e as Error).message}`);
  }
  return Math.max(spec.nextN ?? 0, left);
}

/**
 * What of LAUNCH's spec is worked out at each start, a resume's too: what it may do, its hooks, and the environment
 * a replacement driver has from the spec alone, with its Codex HOME.
 */
function factsOf(launch: Launch, home: string | undefined) {
  const { tmp, hooks } = launch;
  // Codex protects a worktree's own gitdir unless it is named, and refuses a missing root (RISA-4381).
  const gitdir = worktreeGitdir(launch.cwd);
  const writable = [...(launch.writable ?? []), ...(gitdir ? [gitdir] : [])];
  for (const d of writable) mkdirSync(d, { recursive: true });
  const env: Record<string, string> = {
    ...launch.kept,
    ...(tmp ? { TMPDIR: tmp } : {}),
    ...(home ? { CODEX_HOME: home } : {}),
  };
  return {
    env,
    effort: launch.effort as Effort | undefined,
    hookArgs: hooks ? codexHooks({ hook: hooks.script, link: hooks.link, stop: hooks.stop }).args : [],
    writable,
    fullAccess: launch.fullAccess === true,
    companion: launch.companion,
  } satisfies Partial<DriverSpec>;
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
  // A driver that names no thread is stopped, its failure to stop said (no record will find it), and waited out:
  // still in the process table, the dispatcher would take it for a session that may have come up (RISA-4744).
  const stopped = () => {
    // Killed if it must be: a thread it never named holds nothing, and one left would be found as a session.
    const { failed, left } = endCodexRun(pid as number, { kill: true });
    if (left) return `; stopping it failed: ${[failed, `pid ${pid}: ${left}`].filter(Boolean).join("; ")}`;
    return failed ? `; stopped, though part of it failed: ${failed}` : "; stopped";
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
        chat: chatOf(spec),
      };
    }
    if (!running(pid))
      throw new Refusal(`${name} didn't start headless: the codex driver ended with no thread${stopped()}`);
    if (Date.now() >= deadline)
      throw new Refusal(`${name} didn't start headless: no thread from codex in time${stopped()}`);
    sleep(100);
  }
}

/** Codex sessions: one detached driver a session (../codex/driver.ts), no daemon. */
export const adapter: Adapter = {
  id: CODEX,
  label: "Codex",
  wrote,
  account,
  // It gives its shells none that a session of it takes for its own.
  sessionVars: [],
  can: {
    remoteControl: false,
    liveInput: true,
    attach: false,
    skills: false,
    sandbox: true,
    ownUsage: true,
    hosted: false,
    companion: true,
    accounts: false,
    agents: false,
    permissionMode: false,
    posts: false,
    background: false,
    lastMessage: true,
  },
  words: codexWords,
  startWords,
  remoteName: () => null,
  command: () => `${CODEX} exec`,
  // Any will do that can be run: a script whose interpreter went, or a folder of that name, can't.
  version(env = process.env) {
    const r = spawnSync(CODEX, ["--version"], {
      env,
      stdio: "ignore",
      timeout: LOGIN_LIMIT_MS,
      killSignal: "SIGKILL",
    });
    const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") return { problem: MISSING };
    return code === "EACCES" || code === "ENOEXEC" ? { problem: `${CODEX} can't be run (${code})` } : {};
  },
  models: { runs: (name) => MODEL.test(name), named: ["gpt-6.3-astra"] },
  refusal,
  outage: ({ said, missing }) => (missing ? MISSING : codexOutage(said)),
  terminal(launch) {
    throw new Refusal(`${launch.name}: ${refusal(shapeOf(launch, true))}`);
  },
  /**
   * The spec written, the driver started detached in its own process group (its output to the
   * spec's log), until its state file names the thread. A driver that names none in
   * RISA_HEADLESS_WAIT, or ends first, is refused, its process tree signalled.
   */
  launch(launch) {
    const { name, launchId, cwd, prompt = "", model, turnLine = "" } = launch;
    const interactive = launch.interactive === true;
    refuseOthers(launch);
    const out = account.refusal(null);
    if (out) throw new Refusal(out);
    const facts = factsOf(launch, launch.env.CODEX_HOME);
    const env = { ...launch.env, ...facts.env };
    const { specFile, ...files } = codexFiles(launch.files, name, launchId);
    const spec: DriverSpec = {
      session: name,
      cwd,
      model,
      prompt: `${codexPreface(turnLine, interactive)}\n\n${prompt}`,
      ...facts,
      commands: commandsFile(launch.files),
      chatFile: codexChatFile(launch.files, name, launchId),
      ...files,
    };
    mkdirSync(dirname(spec.log), { recursive: true });
    // A fresh log; the driver appends to it itself.
    writeFileSync(spec.log, "");
    try {
      return startDriver(name, spec, specFile, env);
    } catch (e) {
      wrote.discard?.(spec.chatFile as string);
      throw e;
    }
  },
  /** TEXT as `input` on the driver's socket: it steers a running turn or starts one on an idle thread. */
  send(record, text, sending) {
    const name = record.name ?? String(record.sessionId);
    let spec: DriverSpec;
    try {
      spec = specOf(record);
    } catch (e) {
      throw new Refusal(`${name}: ${(e as Error).message}`);
    }
    // Two requests at most (a refused steer, then a turn), each under the driver's deadline.
    const ms = 2 * (spec.requestMs ?? 60_000) + 5_000;
    sending();
    const r = askDriver(spec.socket, { op: "input", text }, ms);
    if (r.error !== null)
      throw new Refusal(`${name}'s codex driver (pid ${record.pid}) took no input: ${r.error}`);
  },
  /**
   * A new driver in place of a dead one, on the thread to resume (the record's sessionId). Of the old spec it keeps
   * the conversation's own: its model, its Codex home (the thread is there), its files and the variables ANEW names
   * (`keeps`). The rest, its access and its hooks among it, is ANEW's, as a launch now would have it: the spec may be
   * an older release's (RISA-6394). Started as `launch` does, the log appended to. Whether the old one is dead is the
   * caller's to know (its pid and start), as a dead driver's pid may be another process's by now.
   */
  resume(record, prompt, anew) {
    const name = record.name ?? String(record.sessionId);
    if (!record.sessionId) throw new Refusal(`${name} has no Codex thread to resume`);
    let spec: DriverSpec;
    try {
      spec = specOf(record);
    } catch (e) {
      throw new Refusal(`${name}: ${(e as Error).message}`);
    }
    const had = spec.env ?? {};
    const facts = anew && factsOf(anew, had.CODEX_HOME);
    if (facts) for (const k of anew.keeps ?? []) if (had[k] !== undefined) facts.env[k] = had[k];
    const env = { ...(anew?.env ?? process.env), ...(facts?.env ?? had) };
    // The login of the Codex home the driver runs on, the spec's (RISA-4269).
    const out = account.refusal(null, { env });
    if (out) throw new Refusal(out);
    const files = record.files as string;
    const launchId = had.RISA_SESSION_ID;
    const next: DriverSpec = {
      ...spec,
      ...facts,
      chatFile: launchId ? codexChatFile(files, name, launchId) : undefined,
      commands: commandsFile(files),
      threadId: record.sessionId,
      nextN: numberedTo(spec, record.sessionId),
      prompt,
      companion: facts?.companion ?? record.companion ?? spec.companion,
    };
    return startDriver(name, next, launchFiles(files, name).specFile, env);
  },
  /**
   * `stop` on the driver's socket (its spec names it), for this pid alone, then its exit
   * waited for; past that, or with no socket, SIGTERM to its process tree and group. A stop that
   * fell back to the signal says why in `said`, ok or not: the turn may never have been interrupted.
   * The socket (read from the spec once) is removed only once the driver is confirmed gone; a
   * driver still running after the signal's wait removes its own as it ends.
   */
  stop(record) {
    const pid = record.pid as number;
    let socket = "";
    const why = ((): string => {
      try {
        socket = String(specOf(record).socket ?? "");
      } catch (e) {
        return (e as Error).message;
      }
      if (!socket) return `its spec ${filesOf(record)?.specFile} names no socket`;
      if (!existsSync(socket)) return `no socket at ${socket}`;
      const refused = askDriver(socket, { op: "stop", pid }, STOP_ANSWER_MS).error;
      if (refused) return refused;
      const until = Date.now() + STOP_EXIT_MS;
      while (startOf(pid) !== null && Date.now() < until) sleep(100);
      return startOf(pid) === null ? "" : `it answered the stop but didn't exit in ${STOP_EXIT_MS} ms`;
    })();
    // The driver is confirmed gone: a socket a killed one left goes with it, never that of one started since.
    const gone = () => {
      if (!socket) return;
      const now = readDriverState(specOf(record).state);
      if (!now || now.pid === pid) rmSync(socket, { force: true });
    };
    if (!why) {
      gone();
      return { ok: true, said: "" };
    }
    const fell = `the driver didn't stop on its socket: ${why}; its process tree was signalled`;
    const end = endCodexRun(pid);
    if (end.failed) return { ok: false, said: `${fell}, which failed: ${end.failed}` };
    // Not known gone: no end of the session.
    if (end.left) return { ok: false, said: `${fell}, but pid ${pid}: ${end.left}` };
    gone();
    return { ok: true, said: fell };
  },
  /**
   * By the driver's pid alone (no service): live while it runs, a zombie gone (RISA-4091). With the
   * launch's folder named, what it does and whether its companion is gone too, by the driver's own state.
   */
  state(record) {
    if (!record?.pid || processOf(record.pid) === null) return { state: "gone" };
    const live = { state: "live" as const, pid: record.pid };
    const files = filesOf(record);
    // Its launch wrote none: run with no driver, it has no companion to lose.
    if (!files || !existsSync(files.specFile)) return live;
    const driver = readDriverState(specOf(record).state);
    // A former driver's file says nothing of this one.
    if (driver?.pid !== record.pid) return live;
    const told = { ...live, status: driver.status };
    return driver.companion === "gone" ? { ...told, companion: "gone", log: files.log } : told;
  },
  /** None by its command line: a session is its driver, a node process judged by its pid and start. */
  ours() {
    return false;
  },
  service() {
    return false;
  },
  /** Its driver's record names the thread. */
  conversationOf() {
    return null;
  },
  find,
  ownJob() {
    return null;
  },
  stopJob(id) {
    return { ok: false, said: `codex has no background session ${id}: it has no service` };
  },
  /** Nothing to remove: no list of its own keeps an ended one. */
  remove() {
    return { ok: true, said: "" };
  },
  attachLine() {
    return null;
  },
  /** `codex exec`, which writes its last message to a file. The hooks go in its arguments: no file is written. */
  oneShot({
    prompt,
    cwd,
    model,
    effort,
    turnLine,
    sandbox,
    lastMessage,
    hook,
    hookLink,
    homeFolders = [],
    writable = [],
  }) {
    if (!model || !lastMessage)
      throw new Error("oneShot: a codex run needs a model and a last message's file");
    if (prompt === null) throw new Error("oneShot: a codex run takes its prompt as an argument");
    const bound = sandbox === "workspace-write";
    // In a worktree whose gitdir is under a WRITABLE folder (the main `.git`), that gitdir as a root of its
    // own, which Codex protects otherwise: commits work only then (RISA-4373, RISA-4378).
    const own = bound ? worktreeGitdir(cwd) : null;
    const gitdir = own && writable.some((dir) => own.startsWith(`${resolve(dir)}/`)) ? own : null;
    const writes = bound
      ? [
          "-c",
          "sandbox_workspace_write.network_access=true",
          ...[...homeFolders, ...writable, ...(gitdir ? [gitdir] : [])].flatMap((dir) => ["--add-dir", dir]),
        ]
      : [];
    return [
      CODEX,
      "exec",
      "-m",
      model,
      "--sandbox",
      sandbox,
      "-C",
      cwd,
      "--skip-git-repo-check",
      "--output-last-message",
      lastMessage,
      ...writes,
      ...effortArgs(effort as Effort | undefined),
      ...codexHooks({ hook, link: hookLink }).args,
      `${codexPreface(turnLine)}\n\n${prompt}`,
    ];
  },
};
