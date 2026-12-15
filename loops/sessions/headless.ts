#!/usr/bin/env node
// Headless sessions (RISA-438): a planner, orchestrator, slice or side agent run as a Claude Code
// background session (`claude --bg`), owned by Claude Code's daemon, with no
// terminal tab. This is the one file that runs claude's background commands
// (`--bg`, `agents --json`, `stop`, `attach`) or reads their output, except
// sessions.ts's daemonPid (liveState's read of `agents --json`, re-exported here,
// RISA-3329); every other file calls this CLI. The facts it relies on are the spike's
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
//       settings file from the host layer, parsed) plus an `env` block of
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
//       with one line on stderr.
//   node headless.ts launch <name> <kind> --display <d> --cli codex -- --model <m> "<prompt>"
//       a Codex session (codex-adapter-later): makes the launchId, starts agent-cli.ts
//       longRun (`codex exec --json …`, the adapter's line) detached in its own process
//       group, in the current folder, under the session env settingsFor gives a Claude
//       launch, with the kind's context hook (a slice's slice-context.ts) and its own Stop
//       commands (a slice's hand-off writer) as Codex hooks, writing the main checkout's
//       .loops and .git; its output goes to <sessions dir>/.headless/<name>.codex.log. It
//       waits (RISA_HEADLESS_WAIT) for the first event naming the session's id and prints
//       pid, started (the pid's start), sessionId (Codex's), launchId and cli=codex, with
//       bgId, configDir and settingsFile empty (a Claude record's, cleared). Exit 1 as above,
//       the run's process tree killed. Codex's event, read from Codex 0.177.4 (its published
//       source, codex-rs/exec/src/exec_events.rs): `--json` prints one JSON object a line
//       on stdout, the first `{ "type": "thread.started", "thread_id": "<id>" }`, the id its
//       hook input's session_id and its session log's.
//   node headless.ts launch <name> --resume -- "<prompt>"
//       for a dead headless record: only `claude --bg --resume <sessionId>
//       "<prompt>"` under the record's configDir, the row matched by the id `--bg`
//       printed, else that sessionId; prints the new pid and started, the row's
//       sessionId and bgId (the record's when the row has none) and the record's
//       launchId, configDir, settingsFile, kept. Exit 1 as above, and for a live
//       record or one that isn't headless.
//   node headless.ts stop <name>
//       `claude stop <bgId>` under the record's configDir, then the record's
//       `ended`; when the stop fails and the record's own process still runs (a husk
//       the daemon dropped, RISA-3458), SIGTERM to it and its descendants first
//       (exit 1 when that fails). A Codex record (cli codex): SIGTERM to its process tree
//       and group while its pid runs, then `ended`; never `claude stop`
//   node headless.ts attach-line <name>
//       the shell line a tab runs to attach: `CLAUDE_CONFIG_DIR=<dir> claude
//       attach <bgId>` (`env -u CLAUDE_CONFIG_DIR …` for Claude Code's default)
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { toolCmd } from "../config/config.ts";
import { longRun, outboxFolder } from "./agent-cli.ts";
import {
  CODEX,
  claudeBin,
  claudeEnv,
  claudeEnvPrefix,
  dropsFor,
  mainOf,
  memoryOff,
  memoryOffSettings,
  roleOfKind,
  settingsFor as hostSettingsFor,
  withSettings,
} from "../config/host.ts";
import {
  choiceOf,
  daemonPid,
  defaultDir,
  defaultHome,
  isHeadless,
  isLive,
  isSessionName,
  liveDirRefusal,
  liveState,
  pendingPid,
  processOf,
  processTable,
  readRecord,
  rowFor,
  writeRecord,
} from "./sessions.ts";

import type { AgentRow, Want } from "./sessions.ts";

// The daemon's row read lives in sessions.ts (liveState's, RISA-3329); importers keep this path.
export { daemonPid, isHeadless, rowFor };

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The kinds that may run headless: planners, orchestrators, slices, side agents (agent jobs) and
 * hotfixes (an agent's, when iTerm2 won't open its tab: RISA-2298).
 */
export const HEADLESS_KINDS = ["plan", "prd", "slice", "side", "hotfix"] as const;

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

/** The kinds as words: `plan, prd, slice, side and hotfix`. */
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
  if (!own) return { ...(base ?? {}), env: { ...baseEnv, ...block } };
  if (kind === "slice") block.RISA_CONTEXT_HOOK = join(HERE, "slice-context.ts"); // session.sh preloads ts-hook.mjs
  const hooks = (base && typeof base.hooks === "object" && base.hooks ? base.hooks : {}) as Record<
    string,
    unknown[]
  >;
  const stop = Array.isArray(hooks.Stop) ? hooks.Stop : [];
  return {
    ...(base ?? {}),
    hooks: { ...hooks, Stop: [...stop, own] },
    env: { ...baseEnv, ...block },
  };
}

/** The background id in `claude --bg`'s output (`backgrounded · <id> · <name>`), or null. Pure. */
export function parseBg(text: string): string | null {
  const m = /^\s*backgrounded\s+·\s+([0-9a-f]{4,})(?:\s+·|\s*$)/m.exec(text ?? "");
  return m ? (m[1] as string) : null;
}

/**
 * The record's fields from a row, its pid's start (epoch ms) and the config folder. Pure.
 */
export function recordFields(row: AgentRow, startedMs: number, configDir: string) {
  return {
    pid: row.pid,
    started: new Date(startedMs).toISOString(),
    sessionId: row.sessionId,
    bgId: row.id,
    configDir,
  };
}

/** A headless slice's restart command: `<tool> slice <topic> <n> --restart`. Pure. */
export const restartLine = (topic: string, n: string | number, tool: string = toolCmd.prd): string =>
  `${tool} slice ${topic} ${n} --restart`;

/** claude ARGS under ENV: { code, out } (stdout and stderr together). */
function claude(args: string[], env: NodeJS.ProcessEnv): { code: number; out: string } {
  const r = spawnSync(claudeBin(env), args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.error) return { code: 127, out: r.error.message };
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** The config folder a claude with ENV uses. */
const configDirOf = (env: NodeJS.ProcessEnv = process.env): string =>
  env.CLAUDE_CONFIG_DIR || defaultHome(env);

/** The first line of OUT that says something. */
const firstLine = (out: string): string =>
  out
    .split("\n")
    .map((l: string) => l.trim())
    .find((l: string) => l && !/^Starting background service/.test(l)) ?? "";

/** `agents --json`'s rows, or [] when it fails or doesn't parse. */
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

/** Polls `agents --json` every second for the row, up to RISA_HEADLESS_WAIT seconds. */
function waitRow(want: Want, env: NodeJS.ProcessEnv): AgentRow | null {
  const secs = Number(process.env.RISA_HEADLESS_WAIT ?? 30);
  const deadline = Date.now() + (Number.isFinite(secs) && secs >= 0 ? secs : 30) * 1000;
  for (;;) {
    const row = rowFor(agents(env), want);
    if (row && Number.isInteger(row.pid) && (row.pid as number) > 0) return row;
    if (Date.now() >= deadline) return null;
    sleep(1000);
  }
}

class Refusal extends Error {}

/**
 * Runs the `--bg` ARGS under ENV, waits for the row WANT names and returns its
 * fields with the pid's start; on failure stops what it saw start and throws.
 */
function start(name: string, args: string[], want: Want, env: NodeJS.ProcessEnv) {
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
  const dir = defaultDir();
  // The launch's own id (launchId), the env's RISA_SESSION_ID; --bg picks the session's (RISA-3012).
  const launchId = randomUUID();
  const env = {
    ...process.env,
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
  const settings = settingsFor(kind, base, env);
  const refusal = liveDirRefusal(dir);
  if (refusal) throw new Error(refusal);
  // Before --bg: its launchId tells the session's own first wait its launch is in flight
  // until session.sh writes the record (launchInFlight, RISA-3063).
  const file = headlessSettingsFile(dir, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  const named = rest.some((a) => a === "--name" || a === "-n" || a.startsWith("--name="));
  // --session-id: ignored by --bg since 2.1.340 (RISA-3012) and read by nothing here.
  const args = [
    "--bg",
    ...(named ? [] : ["--name", display]),
    "--session-id",
    launchId,
    "--settings",
    file,
    ...rest,
  ];
  // The record's sessionId is the row's; launchId the env's (RISA-2577; heartbeat.ts sessionPidFor).
  const fields = start(name, args, { name: named ? undefined : display }, env);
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

/** The session id in Codex's `--json` output TEXT: the first `thread.started` event's thread_id, or null. Pure. */
export function codexSessionId(text: string): string | null {
  for (const line of (text ?? "").split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const e = JSON.parse(line);
      if (e?.type === "thread.started" && typeof e.thread_id === "string" && e.thread_id) return e.thread_id;
    } catch {
      // fallback: a line cut short mid-write is read again on the next poll
    }
  }
  return null;
}

/**
 * SIGTERM to a Codex run PID's process tree and its process group (launchCodex starts it as
 * the group's leader). Null when sent, else what failed, both failures named.
 */
function stopCodexRun(pid: number): string | null {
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

/** A fresh headless Codex session: longRun detached, its first event's id, and the record's fields. */
function launchCodex(name: string, kind: string, rest: string[]) {
  const { model, prompt } = codexArgs(rest);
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
  // checks under .loops, and the commits in .git. Codex refuses a missing --add-dir.
  const main = mainOf(cwd);
  const writable = main ? [join(main, ".loops"), join(main, ".git")] : [];
  for (const d of [outboxFolder(env), ...writable]) mkdirSync(d, { recursive: true });
  const stop = ownStopHook(kind)?.hooks.map((h) => h.command) ?? [];
  const [cmd, ...args] = longRun({
    model,
    prompt,
    cwd,
    writable,
    hook: own.RISA_CONTEXT_HOOK as string,
    stop,
    env,
  });
  const log = join(dir, ".headless", `${name}.codex.log`);
  mkdirSync(dirname(log), { recursive: true });
  const fd = openSync(log, "w");
  let pid: number | undefined;
  try {
    const child = spawn(cmd as string, args, {
      cwd,
      env: { ...process.env, ...own },
      detached: true,
      stdio: ["ignore", fd, fd],
    });
    child.on("error", () => {}); // a missing codex: no pid, said below
    child.unref();
    pid = child.pid;
  } finally {
    closeSync(fd);
  }
  const tail = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .map((l: string) => l.trim())
      .filter(Boolean)
      .at(-1) ?? "";
  if (!pid) throw new Refusal(`${name} didn't start headless: ${cmd} didn't start`);
  // A run that names no session is stopped, its failure to stop said (no record will find it).
  const stopped = () => {
    const left = stopCodexRun(pid as number);
    return left ? `; stopping it failed: ${left}` : "; stopped";
  };
  const secs = Number(process.env.RISA_HEADLESS_WAIT ?? 30);
  const deadline = Date.now() + (Number.isFinite(secs) && secs >= 0 ? secs : 30) * 1000;
  let sessionId: string | null;
  while (!(sessionId = codexSessionId(readFileSync(log, "utf8")))) {
    if (!processOf(pid))
      throw new Refusal(`${name} didn't start headless: codex ended: ${tail() || "no output"}${stopped()}`);
    if (Date.now() >= deadline)
      throw new Refusal(`${name} didn't start headless: no session id from codex in time${stopped()}`);
    sleep(200);
  }
  const startedMs = startOf(pid);
  if (startedMs === null) throw new Refusal(`${name} didn't start headless: its pid ${pid} is gone`);
  return {
    pid,
    started: new Date(startedMs).toISOString(),
    sessionId,
    launchId,
    cli: CODEX,
    // A Claude record's, cleared: none of them is a Codex session's.
    bgId: "",
    configDir: "",
    settingsFile: "",
  };
}

/** A dead headless record woken with its saved options: `--bg --resume <id> "<prompt>"` only. */
function resume(name: string, rest: string[]) {
  if (rest.length !== 1) throw new Refusal(`launch ${name} --resume: one claude arg, the prompt`);
  const record = readRecord(defaultDir(), name) as Record<string, any> | null;
  if (!record?.headless || !record.sessionId) throw new Refusal(`${name} has no headless record to resume`);
  if (isCodex(record)) throw new Refusal(`${name} is a Codex session: it starts afresh, never resumes`);
  // Live by its pid, or by the daemon's row after a daemon restart (RISA-3329).
  const now = liveState(record);
  if (now.state === "live") throw new Refusal(`${name} is live (pid ${now.pid}): attach`);
  const env = claudeEnv(process.env, choiceOf(record.configDir));
  const fields = start(
    name,
    ["--bg", "--resume", record.sessionId, rest[0] as string],
    {
      sessionId: record.sessionId,
    },
    env,
  );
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
 * SIGTERM to PID and its descendants, from one process table walked down the ppid chain,
 * never by pattern. Null when sent, else what failed. TABLE stands in for ps (tests).
 */
export function terminateTree(
  pid: number,
  table: () => Map<number, { ppid: number }> = processTable,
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
      process.kill(p, "SIGTERM");
    } catch (e) {
      // A process gone meanwhile is stopped; any other failure is said.
      if ((e as NodeJS.ErrnoException).code !== "ESRCH")
        return `signalling pid ${p} failed: ${(e as Error).message}`;
    }
  return null;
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
        // No daemon: the run is its own process tree, in its own group (launchCodex).
        if (isLive(record, processOf(record.pid))) {
          const left = stopCodexRun(record.pid);
          if (left) throw new Refusal(`couldn't stop ${name}: ${left}`);
        }
        writeRecord(defaultDir(), name, { ended: new Date().toISOString() }, { ifPid: record.pid });
        console.log(`stopped ${name} (codex ${record.sessionId ?? record.pid})`);
      } else {
        const env = claudeEnv(process.env, choiceOf(record.configDir));
        const r = claude(["stop", record.bgId], env);
        // A husk (RISA-3458): the daemon has dropped the session, its pid kept by a child it left.
        if (r.code !== 0 && isLive(record, processOf(record.pid ?? 0))) {
          const left = terminateTree(record.pid);
          if (left)
            throw new Refusal(
              `couldn't stop ${name}: ${firstLine(r.out) || `claude stop exited ${r.code}`}; ${left}`,
            );
        }
        // Only on the record it stopped: a fresh session's may have replaced it meanwhile (RISA-3511).
        writeRecord(defaultDir(), name, { ended: new Date().toISOString() }, { ifPid: record.pid });
        console.log(`stopped ${name} (${record.bgId})`);
      }
    } else if (cmd === "attach-line") {
      const record = headlessRecord(name);
      if (isCodex(record)) throw new Refusal(`${name} is a Codex session: there is nothing to attach to`);
      console.log(
        `${claudeEnvPrefix(choiceOf(record.configDir))}${shWord(claudeBin())} attach ${shWord(record.bgId)}`,
      );
    } else throw new Refusal(usage);
  } catch (e) {
    console.error(`headless: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
