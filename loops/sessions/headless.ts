#!/usr/bin/env node
// Headless sessions (RISA-438): a planner, orchestrator, slice or side agent run as a Claude Code
// background session (`claude --bg`), owned by Claude Code's daemon, with no
// terminal tab. This file is the policy (settings, records, refusals); runner.ts (the runner
// seam, offload-runner-0) runs claude's background commands (`--bg`, `agents --json`, `stop`,
// `attach`) and a Codex session's driver (codex-driver.ts), and reads their output; every other file calls this
// CLI or sessions.ts's daemonPid. The facts the runner relies on are the spike's
// (`risa research show self-recovery-4-spike`, Claude Code 2.1.332):
//
//   - `claude --bg …` exits at once, printing `backgrounded · <id> · <name>`: the
//     id is the session UUID's first 8 hex digits. An untrusted folder exits 1
//     (`Workspace not trusted. …`). `--bg` picks the session's UUID itself and
//     ignores `--session-id` ("--bg manages the session id", 2.1.340, RISA-3012),
//     so the row is found by that printed id, never by an id passed in.
//   - `claude agents --json` is one array of the config folder's live sessions; a
//     background row has pid, id, sessionId, name, cwd, kind "background",
//     startedAt, status, state. Interactive rows have no id and another kind.
//   - A session takes the daemon's environment, not its caller's, so its own
//     variables go in the `env` block of a settings file written for it.
//   - The row's pid is the session's; it starts up to a minute before startedAt,
//     so the record's `started` is that pid's own start (`ps -o lstart=`).
//   - `--bg --resume <full UUID> "<prompt>"` and nothing else wakes the same
//     session with its saved options (name, settings, model). A resume with any
//     other flag, or `--continue`, starts a copy without them: never used here.
//   - One daemon per Claude config folder: every command runs under the folder
//     the session was started in (the record's configDir).
//
// Pure parts:
//   settingsFor(kind, base, env)  the session's settings: BASE (the kind's
//       settings file from the host layer, parsed), `crossSessionInbound: "accept"` over
//       BASE's (a posted message is taken unattended, offload-last-hop-3), plus an `env` block of
//       RISA_SESSION_NAME, RISA_SESSIONS_DIR, RISA_CONTEXT_HOOK, RISA_SESSION_ID,
//       RISA_SESSION_PID set empty (the daemon's copy of another session's pid
//       is never this one's), every other RISA_* (a side's RISA_JOB_ID among them,
//       and launch's RISA_CONTEXT_LINK: contextLink(here, path), the `risa` the hooks follow)
//       and PATH of ENV. Only plan, prd, slice, side and hotfix run headless; any other
//       kind throws. A slice (RISA-912) takes the prd kind's BASE, plus a Stop hook
//       beside BASE's own (`node <loops>/sessions/slice-handoff.ts`, the hand-off writer)
//       and RISA_CONTEXT_HOOK set to <loops>/sessions/slice-context.ts (its context hook;
//       under node_modules session.sh's NODE_OPTIONS preloads ts-hook.mjs for it, RISA-2654).
//       A side (RISA-1202: an agent job's session, side-<job id>) takes the prd
//       kind's BASE too, plus a Stop hook beside BASE's own (`node
//       <loops>/dispatch/job-agent.ts stop-hook`, the job's result writer).
//   parseBg, rowFor, recordFields, terminateTree: runner.ts's, re-exported:
//   parseBg(text)                 the background id in `--bg`'s output, or null
//   rowFor(rows, { bgId, sessionId, name })  the background row whose id is BGID
//       (`--bg`'s printed id, RISA-3012), else the one with that sessionId, else
//       (NAME given) the one with that name; null
//   recordFields(row, startedMs, configDir)  the record's fields: pid, started
//       (ISO), sessionId, bgId, configDir
//   isHeadless(record)            whether RECORD is a headless session's (session.sh
//       --headless writes the string "true"): the one copy (RISA-3103), here because a
//       .mjs reached from node_modules can't import slice-session.ts
//   restartLine(topic, n, tool)   a headless slice's restart command, `<tool> slice
//       <topic> <n> --restart` (TOOL: toolCmd.prd by default)
//
// In-process (runs `agents --json`; sessions.ts's, re-exported):
//   daemonPid(record)             the pid the daemon runs a headless record's session
//       under now (a daemon restart resumes its sessions under new pids, RISA-3321):
//       live with it, gone (no row), or unknown (the call failed)
//
// CLI (RISA_SESSIONS_DIR: the records' folder, as sessions.ts; RISA_CLAUDE_BIN:
// the claude to run; RISA_HEADLESS_WAIT: seconds to wait for the row, default 30):
//   node headless.ts launch <name> <kind> --display <d> -- <claude args…>
//       makes the launch's UUID (launchId), writes its settings file (a slice's and a
//       side's from the host layer's prd settings; with what its role drops, host.ts dropsFor)
//       and auto memory off when the main checkout of the folder it runs in retired it,
//       host.ts memoryOff, RISA-1957)
//       (<sessions dir>/.headless/<name>.settings.json: not beside the records,
//       which every *.json there is taken for), runs `claude --bg --name <d>
//       --session-id <launchId> --settings <file> <args…>` (no --name of its own
//       when the args carry one; `--bg` ignores the --session-id) under the
//       current CLAUDE_CONFIG_DIR, polls `agents --json` every second for the row
//       of the id `--bg` printed, reads its pid's start, and prints the
//       record's fields as key=value lines (pid, started, sessionId and bgId: the
//       row's, the ids `--bg` chose; configDir; launchId: the UUID it made, the
//       env's RISA_SESSION_ID, which the heartbeat keys on, RISA-2577;
//       settingsFile). On failure it stops any session it saw start and exits 1
//       with one line on stderr. The settings are acceptingInbox's (offload-last-hop-4): the
//       env's RISA_INBOX_ACCEPT=1 mark, and for a kind with no hooks (withInboxHook) the
//       inbox recorder (inbox-record.ts) on UserPromptSubmit, PostToolUse and Stop.
//   node headless.ts launch <name> <kind> --display <d> --cli codex -- --model <m> "<prompt>"
//       a Codex session (offload-codex-app-server-1): makes the launchId and writes the
//       driver's spec (codex-driver.ts DriverSpec) to <sessions dir>/.headless/<name>.codex.spec.json,
//       the only copy, kept for the session's life: the current folder, the session env
//       settingsFor gives a Claude launch (RISA_SESSION_ID the launchId), the model, its role's effort, the prompt
//       led by agent-cli.ts codexPreface, the kind's context hook (a slice's slice-context.ts)
//       and its own Stop commands (a slice's hand-off writer) as Codex hooks, Risa's home folders
//       (agent-cli.ts homeFolders), the main checkout's .loops and .git and the worktree's own
//       gitdir (worktreeGitdir) as writable folders, and the log, state file and control
//       socket beside it (codex-runner.ts codexFiles). The runner starts the driver detached in its own
//       process group, its output to <name>.codex.log, and waits (RISA_HEADLESS_WAIT) for its
//       state file to name the thread; it prints pid (the driver's), started (the pid's start),
//       sessionId (the thread's), launchId and cli=codex, with bgId, configDir and
//       settingsFile empty (a Claude record's, cleared). Exit 1 as above, the driver's process
//       tree killed.
//   node headless.ts launch <name> --resume -- "<prompt>"
//       for a dead headless record: only `claude --bg --resume <sessionId>
//       "<prompt>"` under the record's configDir, the row matched by the id `--bg`
//       printed, else that sessionId; prints the new pid and started, the row's
//       sessionId and bgId (the record's when the row has none) and the record's
//       launchId, configDir, settingsFile, kept. A settings file without the inbox mark is
//       rewritten with acceptingInbox's keys first (markSettingsFile; a failure is one
//       warning and the resume goes on). Exit 1 as above, and for a live
//       record or one that isn't headless. A Codex record (cli codex), live or dead: the
//       runner's resume (runner.ts): a live driver takes the prompt as input (it steers the
//       running turn or starts one), and the record's pid and started are printed as they are;
//       a dead one is replaced by a driver from the kept spec resuming the record's sessionId,
//       its new pid and started printed. Live or dead is liveState's (unknown refused). A live
//       one's input also prints the record's own reopened and command, which session.sh would
//       otherwise overwrite: an input is no reopen.
//   node headless.ts stop <name>
//       `claude stop <bgId>` under the record's configDir (failing, under each of the machine's
//       account folders and the default: stopDirs, RISA-4382), then the record's
//       `ended`; when the stop fails and the record's own process still runs (a husk
//       the daemon dropped, RISA-3458), SIGTERM to it and its descendants first
//       (exit 1 when that fails). A Codex record (cli codex): while its pid runs, `stop` on
//       its driver's socket (interrupt the turn, then exit), SIGTERM to its process tree and
//       group past a grace or with no socket; then `ended`; never `claude stop`
//   node headless.ts attach-line <name>
//       the shell line a tab runs to attach: `CLAUDE_CONFIG_DIR=<dir> claude
//       attach <bgId>` (`env -u CLAUDE_CONFIG_DIR …` for Claude Code's default)
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { toolCmd } from "../config/config.ts";
import { ALL_HEADLESS_KINDS, accountsOf, loadMachineConfig } from "../config/machine.ts";
import { agentFor, agentRoleOfKind, codexPreface, homeFolders, worktreeGitdir } from "./agent-cli.ts";
import { codexHooks } from "./codex-hooks.ts";
import {
  CLAUDE,
  CODEX,
  INBOX_MARK,
  acceptingInbox,
  dropsFor,
  mainOf,
  memoryOff,
  memoryOffSettings,
  roleOfKind,
  settingsFor as hostSettingsFor,
  withInboxHook,
  withSettings,
} from "../config/host.ts";
import { loginRefusal } from "../config/login.ts";
import { startEnv } from "../config/account.ts";
import {
  daemonPid,
  defaultDir,
  isHeadless,
  isLive,
  isSessionName,
  liveDirRefusal,
  liveState,
  pendingPid,
  processOf,
  readRecord,
  writeRecord,
} from "./sessions.ts";
import { codexFiles } from "./codex-runner.ts";
import { Refusal, defaultHome, parseBg, recordFields, rowFor, runnerFor, terminateTree } from "./runner.ts";
import type { RunnerRecord, Stopped } from "./runner.ts";

// The CLI's spawns and the daemon's rows live in runner.ts (offload-runner-0); daemonPid in
// sessions.ts (liveState's, RISA-3329); importers keep this path.
export { daemonPid, isHeadless, parseBg, recordFields, rowFor, terminateTree };

const HERE = dirname(fileURLToPath(import.meta.url));

/** The kinds that run headless: every kind Risa opens (machine.ts holds the one list). */
export const HEADLESS_KINDS = ALL_HEADLESS_KINDS;

/**
 * A headless session NAME's settings file (launch): in `.headless/` under DIR, the records'
 * folder, not beside the records, which every *.json there is taken for. Written before
 * `claude --bg`, its env block carrying the launch's id (RISA_SESSION_ID, the record's launchId).
 */
export const headlessSettingsFile = (dir: string, name: string): string => {
  if (!isSessionName(name)) throw new Error(`not a session name: ${name}`);
  return join(dir, ".headless", `${name}.settings.json`);
};

/**
 * Whether the headless launch LAUNCHID of NAME is still in flight (RISA-3063): its session may
 * already run while its record isn't written (session.sh writes it only once launch has seen
 * the agents row). True while a live wrapper holds NAME's start claim (sessions.ts pendingPid)
 * and NAME's settings file carries LAUNCHID: the session's own launch, never a later one's. No
 * settings file is no launch; one that can't be read or parsed is said on WARN and read as none.
 */
export function launchInFlight(
  dir: string,
  name: string,
  launchId: string,
  {
    warn = (l: string) => console.error(l),
    procOf = processOf,
    now = Date.now(),
  }: { warn?: (line: string) => void; procOf?: typeof processOf; now?: number } = {},
): boolean {
  if (!launchId || pendingPid(dir, name, procOf, now) === null) return false;
  const file = headlessSettingsFile(dir, name);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return false;
    warn(
      `headless: can't read ${file}: ${(e as Error)?.message ?? e}; no launch of ${name} taken as in flight`,
    );
    return false;
  }
  try {
    return JSON.parse(text)?.env?.RISA_SESSION_ID === launchId;
  } catch (e) {
    warn(
      `headless: ${file} isn't JSON (${(e as Error)?.message ?? e}); no launch of ${name} taken as in flight`,
    );
    return false;
  }
}

/** The kinds as words: `backlog, inbox, … and helper` (all of them). */
export const kindsWords = (kinds: readonly string[] = HEADLESS_KINDS): string =>
  kinds.length < 2 ? kinds.join("") : `${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1)}`;

/** The host layer's kind whose settings file a headless KIND starts from: a slice and a side take the orchestrator's. */
export const baseKindOf = (kind: string): string => (kind === "slice" || kind === "side" ? "prd" : kind);

/** A Stop hook running `node <loops>/<script> <args…>`, which never fails the hook. */
const stopHook = (script: string, args: string[] = []) => ({
  hooks: [
    {
      type: "command",
      command: `node ${[JSON.stringify(join(HERE, script)), ...args].join(" ")} 2>/dev/null || true`,
      timeout: 10,
    },
  ],
});

/** A kind's own Stop hook: a slice's hand-off writer (RISA-912), a side's job result writer (RISA-1202). */
const ownStopHook = (kind: string) =>
  kind === "slice"
    ? stopHook("slice-handoff.ts")
    : kind === "side"
      ? stopHook("../dispatch/job-agent.ts", ["stop-hook"])
      : null;

/**
 * The settings a headless session of KIND runs with: BASE's (hooks, status line)
 * plus the env block its hooks read, since the daemon's environment wins over the
 * launcher's. Pure.
 */
export function settingsFor(
  kind: string,
  base: Record<string, unknown> | null,
  env: Record<string, string | undefined>,
): Record<string, unknown> {
  if (!(HEADLESS_KINDS as readonly string[]).includes(kind))
    throw new Error(`only ${kindsWords()} sessions run headless, not ${kind || "none"}`);
  const block: Record<string, string> = {};
  for (const [k, v] of Object.entries(env))
    if ((k.startsWith("RISA_") || k === "PATH") && typeof v === "string") block[k] = v;
  for (const k of ["RISA_SESSION_NAME", "RISA_SESSIONS_DIR", "RISA_CONTEXT_HOOK", "RISA_SESSION_ID"])
    block[k] = env[k] ?? "";
  block.RISA_SESSION_PID = "";
  // session.sh's temp folder (RISA-2522), as TMPDIR and Claude Code's own CLAUDE_CODE_TMPDIR.
  if (env.RISA_SESSION_TMP) block.TMPDIR = block.CLAUDE_CODE_TMPDIR = env.RISA_SESSION_TMP;
  // The compile cache session.sh settled on, over the one the daemon was started with (RISA-3915).
  if (env.NODE_COMPILE_CACHE) block.NODE_COMPILE_CACHE = env.NODE_COMPILE_CACHE;
  const baseEnv = base && typeof base.env === "object" && base.env ? base.env : {};
  const own = ownStopHook(kind);
  // Never Claude's own worktree or draft PR for a main-checkout session (offload-runner-0).
  const worktree = {
    ...(typeof base?.worktree === "object" && base.worktree ? base.worktree : {}),
    bgIsolation: "none",
  };
  // A posted message is taken unattended, never held for an approval no one sees (offload-last-hop-3).
  const crossSessionInbound = "accept";
  if (!own) return { ...(base ?? {}), worktree, crossSessionInbound, env: { ...baseEnv, ...block } };
  if (kind === "slice") block.RISA_CONTEXT_HOOK = join(HERE, "slice-context.ts"); // session.sh preloads ts-hook.mjs
  const hooks = (base && typeof base.hooks === "object" && base.hooks ? base.hooks : {}) as Record<
    string,
    unknown[]
  >;
  const stop = Array.isArray(hooks.Stop) ? hooks.Stop : [];
  return {
    ...(base ?? {}),
    hooks: { ...hooks, Stop: [...stop, own] },
    worktree,
    crossSessionInbound,
    env: { ...baseEnv, ...block },
  };
}

// INBOX_MARK, withInboxHook and acceptingInbox are the host layer's (host.ts, offload-last-hop-4
// slice 4: a session opened in a terminal takes them too), re-exported here.
export { INBOX_MARK, acceptingInbox, withInboxHook };

/**
 * Before a reopen: rewrites the settings FILE of a session started before INBOX_MARK
 * (offload-last-hop-4) with acceptingInbox's keys, every other key as it was. A file already
 * marked is left alone; one that can't be read, parsed or written is one line on WARN, and the
 * reopen goes on.
 */
export function markSettingsFile(file: string, warn: (line: string) => void = (l) => console.error(l)) {
  try {
    const settings = JSON.parse(readFileSync(file, "utf8"));
    if (settings?.env?.[INBOX_MARK] === "1") return;
    writeFileSync(file, `${JSON.stringify(acceptingInbox(settings), null, 2)}\n`);
  } catch (e) {
    warn(
      `headless: ${file} wasn't marked to take posted mail (${(e as Error)?.message ?? e}); the session takes none until it is rotated`,
    );
  }
}

/** A headless slice's restart command: `<tool> slice <topic> <n> --restart`. Pure. */
export const restartLine = (topic: string, n: string | number, tool: string = toolCmd.prd): string =>
  `${tool} slice ${topic} ${n} --restart`;

/** A path with its symlinks resolved, or null when it doesn't resolve. */
const realOrNull = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch {
    // fallback: a path that doesn't resolve has no real path
    return null;
  }
};

/**
 * The session's RISA_CONTEXT_LINK (RISA-1315): the first `risa` on PATH when it
 * resolves to HERE's release (HERE/../bin/risa), else "" (a pin, a dev checkout, no
 * `risa`). The hooks run the release that link resolves to when they run
 * (context-link.sh), so a relink moves a running session's hook.
 */
export function contextLink(here: string, path: string | undefined): string {
  const own = realOrNull(join(here, "..", "bin", "risa"));
  if (!own) return "";
  for (const dir of (path ?? "").split(":")) {
    if (!dir) continue;
    const risa = join(dir, "risa");
    if (existsSync(risa)) return realOrNull(risa) === own ? risa : "";
  }
  return "";
}

/** A fresh headless session: the settings file, `--bg` and the row. */
function launch(name: string, kind: string, display: string, rest: string[]) {
  // The account's folder chosen again here, for every start (RISA-4379): session.sh's choice
  // when it came through there, and never one inherited by a launch that didn't (the
  // dispatcher's helper), which a daemon under that folder would serve from its spares.
  const role = roleOfKind(kind === "tender" || kind === "coordinator" ? "backlog" : kind);
  const start = startEnv(process.env, { main: mainOf(process.cwd()), role, session: name });
  refuseLoggedOut(CLAUDE, start.CLAUDE_CONFIG_DIR ?? null);
  const dir = defaultDir();
  // The launch's own id (launchId), the env's RISA_SESSION_ID; --bg picks the session's (RISA-3012).
  const launchId = randomUUID();
  const env = {
    ...start,
    RISA_SESSION_NAME: name,
    RISA_SESSIONS_DIR: dir,
    RISA_CONTEXT_HOOK: join(HERE, "context.ts"),
    RISA_CONTEXT_LINK: contextLink(join(HERE, ".."), process.env.PATH),
    RISA_SESSION_ID: launchId,
  };
  const basePath = hostSettingsFor(baseKindOf(kind));
  // With what a managed session drops of Claude Code's unused load (RISA-1323).
  const base = withSettings(
    withSettings(
      basePath ? JSON.parse(readFileSync(basePath, "utf8")) : null,
      dropsFor(roleOfKind(kind), { env: process.env }),
    ),
    // Auto memory off for a project that retired it (RISA-1957): the main checkout of the
    // folder the launch runs in (a worktree's by its main), the settings key, never the variable.
    memoryOffSettings(memoryOff(mainOf(process.cwd()), process.env)),
  );
  // Only a Claude launch is marked to take posts (a Codex one takes settingsFor's env too).
  const settings = acceptingInbox(settingsFor(kind, base, env));
  const refusal = liveDirRefusal(dir);
  if (refusal) throw new Error(refusal);
  // Before --bg: its launchId tells the session's own first wait its launch is in flight
  // until session.sh writes the record (launchInFlight, RISA-3063).
  const file = headlessSettingsFile(dir, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  // The record's sessionId is the row's; launchId the env's (RISA-2577; heartbeat.ts sessionPidFor).
  const fields = runnerFor("claude").launch({ name, display, launchId, settingsFile: file, args: rest, env });
  return { ...fields, launchId, settingsFile: file };
}

/** Whether RECORD is a Codex session's (headless.ts's Codex launch). Pure. */
export const isCodex = (record: { cli?: unknown } | null | undefined): boolean => record?.cli === CODEX;

/**
 * The model and the prompt of a Codex launch's ARGS: `--model <m>` (or `--model=<m>`), if any,
 * and one prompt, in any order; anything else throws (a Claude flag a Codex run has no use for).
 * No model is "": the run takes Codex's own default (RISA-4044).
 */
export function codexArgs(args: string[]): { model: string; prompt: string } {
  let model = "";
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--model") model = args[++i] ?? "";
    else if (a.startsWith("--model=")) model = a.slice("--model=".length);
    else rest.push(a);
  }
  if (rest.length !== 1 || (rest[0] as string).startsWith("-"))
    throw new Refusal(`a codex launch takes --model and one prompt, not ${rest.join(" ") || "none"}`);
  return { model, prompt: rest[0] as string };
}

/** A headless Codex session NAME's driver spec file, beside its log (codexFiles). */
export const codexSpecFile = (dir: string, name: string): string => {
  if (!isSessionName(name)) throw new Error(`not a session name: ${name}`);
  return codexFiles(join(dir, ".headless"), name, "").specFile;
};

/** Refuses a launch on a logged-out account (config/login.ts, RISA-4269): its session could make no call. */
function refuseLoggedOut(cli: string, dir?: string | null) {
  const why = loginRefusal(cli, dir === undefined ? {} : { dir });
  if (why) throw new Refusal(why);
}

/** A fresh headless Codex session: its driver's spec, the driver started, its thread's id and the record's fields. */
function launchCodex(name: string, kind: string, rest: string[]) {
  const { model, prompt } = codexArgs(rest);
  refuseLoggedOut(CODEX);
  const dir = defaultDir();
  const launchId = randomUUID();
  const env = {
    ...process.env,
    RISA_SESSION_NAME: name,
    RISA_SESSIONS_DIR: dir,
    RISA_CONTEXT_HOOK: join(HERE, "context.ts"),
    RISA_CONTEXT_LINK: contextLink(join(HERE, ".."), process.env.PATH),
    RISA_SESSION_ID: launchId,
  };
  // The env block a Claude launch's settings carry: here the run's own env.
  const own = settingsFor(kind, null, env).env as Record<string, string>;
  const refusal = liveDirRefusal(dir);
  if (refusal) throw new Error(refusal);
  const cwd = process.cwd();
  // What a Codex planner job writes (job-agent.ts writableFor): the records, heartbeats and
  // checks under .loops, and the commits in .git and in the worktree's own gitdir, which Codex
  // protects unless named (RISA-4381); and Risa's home folders. Codex refuses a missing root.
  const main = mainOf(cwd);
  const gitdir = worktreeGitdir(cwd);
  const writable = [
    ...homeFolders(env),
    ...(main ? [join(main, ".loops"), join(main, ".git")] : []),
    ...(gitdir ? [gitdir] : []),
  ];
  for (const d of writable) mkdirSync(d, { recursive: true });
  const stop = ownStopHook(kind)?.hooks.map((h) => h.command) ?? [];
  if (!isSessionName(name)) throw new Error(`not a session name: ${name}`);
  const files = codexFiles(join(dir, ".headless"), name, launchId);
  const run = runnerFor(CODEX).launch({
    name,
    specFile: files.specFile,
    spec: {
      session: name,
      cwd,
      // The session env, and the Codex home it runs under: a replacement driver has only the spec.
      env: { ...own, ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}) },
      model,
      effort: agentFor(agentRoleOfKind(kind), loadMachineConfig()).effort,
      prompt: `${codexPreface("long")}\n\n${prompt}`,
      hookArgs: codexHooks({ hook: own.RISA_CONTEXT_HOOK as string, stop }).args,
      writable,
      log: files.log,
      state: files.state,
      socket: files.socket,
    },
    env: { ...process.env, ...own },
    running: (pid) => processOf(pid) !== null,
  });
  return {
    pid: run.pid,
    started: run.started,
    sessionId: run.sessionId,
    launchId,
    cli: CODEX,
    // A Claude record's, cleared: none of them is a Codex session's.
    bgId: "",
    configDir: "",
    settingsFile: "",
  };
}

/** A Codex resume's record fields: the driver's pid, started and thread, the record's launchId. */
const codexFields = (
  record: Record<string, any>,
  fields: { pid: number; started: string; sessionId?: string },
) => ({
  pid: fields.pid,
  started: fields.started,
  sessionId: fields.sessionId ?? record.sessionId,
  launchId: record.launchId,
});

/** A dead headless record woken with its saved options: `--bg --resume <id> "<prompt>"` only. */
function resume(name: string, rest: string[]) {
  if (rest.length !== 1) throw new Refusal(`launch ${name} --resume: one claude arg, the prompt`);
  const record = readRecord(defaultDir(), name) as Record<string, any> | null;
  if (!record?.headless || !record.sessionId) throw new Refusal(`${name} has no headless record to resume`);
  let fields;
  if (isCodex(record)) {
    // Live or dead by liveState (its pid and that pid's start), then the runner's: a live driver
    // takes the prompt as input, a dead one is replaced by a driver resuming the thread from the
    // kept spec. An unknown state starts nothing: a second driver on the thread is worse.
    const now = liveState(record);
    if (now.state === "unknown") throw new Refusal(`${name}: can't tell whether it is live: ${now.cause}`);
    const live = now.state === "live";
    fields = runnerFor(record).resume(
      { ...record, codexSpec: codexSpecFile(defaultDir(), name), codexLive: live },
      rest[0] as string,
      name,
    );
    // Input only: no reopen, and the command it runs is the record's (session.sh writes these first).
    // Its marks too: session.sh clears rotating, lander, removing and bye before these, and the
    // flows that set them still run on this driver (RISA-4157).
    if (live)
      return {
        ...codexFields(record, fields),
        reopened: record.reopened ?? "",
        command: record.command ?? "",
        rotating: record.rotating ?? "",
        // The old stamp, so a reopen never renews the rotation's grace (RISA-4271).
        rotatingAt: record.rotatingAt ?? "",
        lander: record.lander ?? "",
        removing: record.removing ?? "",
        bye: record.bye ?? "",
      };
    return codexFields(record, fields);
  } else {
    // Live by its pid, or by the daemon's row after a daemon restart (RISA-3329).
    const now = liveState(record);
    if (now.state === "live") throw new Refusal(`${name} is live (pid ${now.pid}): attach`);
    refuseLoggedOut(CLAUDE, record.configDir || null);
    // A session started before the mark takes posts once its settings carry it (offload-last-hop-4).
    if (record.settingsFile) markSettingsFile(record.settingsFile);
    fields = runnerFor(record).resume(record, rest[0] as string, name);
  }
  return {
    pid: fields.pid,
    started: fields.started,
    // The live row's ids (RISA-3012), the record's where it has none.
    sessionId: fields.sessionId ?? record.sessionId,
    // The env's id: a record from before launchId's had its launch's id as sessionId.
    launchId: record.launchId ?? record.sessionId,
    bgId: fields.bgId ?? record.bgId,
    configDir: record.configDir ?? fields.configDir,
    settingsFile: record.settingsFile,
  };
}

/**
 * The config folders `claude stop <bgId>` tries for a Claude record (RISA-4382): the record's,
 * then each of the machine's accounts', then Claude Code's default; each once. A job runs under
 * one daemon, its config folder's: a record naming another (a session started under another
 * account, RISA-4379) failed its stop, and the signal after it had the job host resume the
 * conversation beside its successor. Pure.
 */
export function stopDirs(recordDir: string | undefined, accountDirs: string[], home: string): string[] {
  return [...new Set([recordDir || home, ...accountDirs, home].filter(Boolean))];
}

/** The machine config's account folders (`~/…` under HOME); none without a machine config (or one that doesn't read). */
export function accountDirs(): string[] {
  try {
    const home = dirname(defaultHome());
    return accountsOf(loadMachineConfig()).map((a) =>
      a.dir.startsWith("~/") ? join(home, a.dir.slice(2)) : a.dir,
    );
  } catch {
    return []; // fallback: the record's folder and the default are still tried
  }
}

/** STOP of RECORD's job by its own id under each of DIRS until one stops it: the first ok, else the record's folder's answer. */
export function stopAnywhere(
  record: RunnerRecord,
  stop: (record: RunnerRecord) => Stopped,
  dirs: string[],
): Stopped {
  let first: Stopped | null = null;
  for (const dir of dirs) {
    const r = stop({ ...record, configDir: dir });
    if (r.ok) return r;
    first ??= r;
  }
  return first ?? stop(record);
}

/** The record of a headless session NAME (a Codex one by its pid, a Claude one by its bgId), or a refusal. */
function headlessRecord(name: string): Record<string, any> {
  const record = readRecord(defaultDir(), name) as Record<string, any> | null;
  if (!record?.headless || !(isCodex(record) ? record.pid : record.bgId))
    throw new Refusal(`${name} has no headless record`);
  return record;
}

if (isMain(import.meta.url)) {
  const [cmd, name, ...rest] = process.argv.slice(2);
  const usage =
    "usage: headless.ts launch <name> <kind> --display <d> [--cli claude|codex] -- <claude args…> | launch <name> --resume -- <prompt> | stop <name> | attach-line <name>";
  try {
    if (!name) throw new Refusal(usage);
    if (cmd === "launch") {
      const dash = rest.indexOf("--");
      const opts = dash < 0 ? rest : rest.slice(0, dash);
      const claudeArgs = dash < 0 ? [] : rest.slice(dash + 1);
      let fields;
      if (opts[0] === "--resume" && opts.length === 1) fields = resume(name, claudeArgs);
      else {
        const [kind, flag, display, cliFlag, cli] = opts;
        if (!kind || flag !== "--display" || !display) throw new Refusal(usage);
        if (opts.length === 5 && cliFlag === "--cli" && cli === CODEX) {
          if (!(HEADLESS_KINDS as readonly string[]).includes(kind))
            throw new Refusal(`only ${kindsWords()} sessions run headless, not ${kind}`);
          fields = launchCodex(name, kind, claudeArgs);
        } else if (opts.length === 3 || (opts.length === 5 && cliFlag === "--cli" && cli === "claude"))
          fields = launch(name, kind, display, claudeArgs);
        else throw new Refusal(usage);
      }
      for (const [k, v] of Object.entries(fields))
        if (v !== undefined && v !== null) console.log(`${k}=${v}`);
    } else if (cmd === "stop") {
      const record = headlessRecord(name);
      if (isCodex(record)) {
        // No daemon: the driver is its own process tree, in its own group (launchCodex).
        if (isLive(record, processOf(record.pid))) {
          const r = runnerFor(record).stop({ ...record, codexSpec: codexSpecFile(defaultDir(), name) });
          if (!r.ok) throw new Refusal(`couldn't stop ${name}: ${r.said}`);
          // Stopped, but by the signal: why the driver's own stop didn't do it.
          if (r.said) console.error(`headless: ${name}: ${r.said}`);
        }
        writeRecord(defaultDir(), name, { ended: new Date().toISOString() }, { ifPid: record.pid });
        console.log(`stopped ${name} (codex ${record.sessionId ?? record.pid})`);
      } else {
        // By the job's own id, under every config folder it may run under, before any signal: a
        // signalled background session is resumed by Claude Code's job host (RISA-4382).
        const r = stopAnywhere(
          record,
          (rec) => runnerFor(rec).stop(rec),
          stopDirs(record.configDir, accountDirs(), defaultHome()),
        );
        // A husk (RISA-3458): the daemon has dropped the session, its pid kept by a child it left.
        if (!r.ok && isLive(record, processOf(record.pid ?? 0))) {
          const left = terminateTree(record.pid);
          if (left) throw new Refusal(`couldn't stop ${name}: ${r.said}; ${left}`);
        }
        // Only on the record it stopped: a fresh session's may have replaced it meanwhile (RISA-3511).
        writeRecord(defaultDir(), name, { ended: new Date().toISOString() }, { ifPid: record.pid });
        console.log(`stopped ${name} (${record.bgId})`);
      }
    } else if (cmd === "attach-line") {
      const record = headlessRecord(name);
      const line = runnerFor(record).attachLine(record);
      if (line === null) throw new Refusal(`${name} is a Codex session: there is nothing to attach to`);
      console.log(line);
    } else throw new Refusal(usage);
  } catch (e) {
    console.error(`headless: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
