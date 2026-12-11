#!/usr/bin/env node
// Headless sessions (RISA-438): a planner, orchestrator, slice or side agent run as a Claude Code
// background session (`claude --bg`), owned by Claude Code's daemon, with no
// terminal tab. This is the one file that runs claude's background commands
// (`--bg`, `agents --json`, `stop`, `attach`) or reads their output; every other
// file calls this CLI. The facts it relies on are the spike's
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
//       beside BASE's own (`node <loops>/sessions/slice-handoff.mjs`, the hand-off writer)
//       and RISA_CONTEXT_HOOK set to <loops>/sessions/slice-context.ts (its context hook).
//       A side (RISA-1202: an agent job's session, side-<job id>) takes the prd
//       kind's BASE too, plus a Stop hook beside BASE's own (`node
//       <loops>/dispatch/job-agent.mjs stop-hook`, the job's result writer).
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
// In-process (runs `agents --json`):
//   daemonPid(record)             the pid the daemon runs a headless record's session
//       under now (a daemon restart resumes its sessions under new pids, RISA-3321):
//       live with it, gone (no row), or unknown (the call failed)
//
// CLI (RISA_SESSIONS_DIR: the records' folder, as sessions.mjs; RISA_CLAUDE_BIN:
// the claude to run; RISA_HEADLESS_WAIT: seconds to wait for the row, default 30):
//   node headless.mjs launch <name> <kind> --display <d> -- <claude args…>
//       makes the launch's UUID (launchId), writes its settings file (a slice's and a
//       side's from the host layer's prd settings; with what its role drops, host.mjs dropsFor)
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
//   node headless.mjs launch <name> --resume -- "<prompt>"
//       for a dead headless record: only `claude --bg --resume <sessionId>
//       "<prompt>"` under the record's configDir, the row matched by the id `--bg`
//       printed, else that sessionId; prints the new pid and started, the row's
//       sessionId and bgId (the record's when the row has none) and the record's
//       launchId, configDir, settingsFile, kept. Exit 1 as above, and for a live
//       record or one that isn't headless.
//   node headless.mjs stop <name>
//       `claude stop <bgId>` under the record's configDir, then the record's
//       `ended` (exit 1 when the stop fails and the session is still live)
//   node headless.mjs attach-line <name>
//       the shell line a tab runs to attach: `CLAUDE_CONFIG_DIR=<dir> claude
//       attach <bgId>` (`env -u CLAUDE_CONFIG_DIR …` for Claude Code's default)
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { toolCmd } from "../config.mjs";
import {
  claudeBin,
  claudeEnv,
  claudeEnvPrefix,
  dropsFor,
  roleOfKind,
  settingsFor as hostSettingsFor,
  withSettings,
} from "../host.mjs";
import {
  defaultDir,
  isLive,
  isSessionName,
  liveDirRefusal,
  liveState,
  pendingPid,
  processOf,
  readRecord,
  writeRecord,
} from "./sessions.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The kinds that may run headless: planners, orchestrators, slices, side agents (agent jobs) and
 * hotfixes (an agent's, when iTerm2 won't open its tab: RISA-2298).
 */
export const HEADLESS_KINDS = /** @type {const} */ (["plan", "prd", "slice", "side", "hotfix"]);

/**
 * A headless session NAME's settings file (launch): in `.headless/` under DIR, the records'
 * folder, not beside the records, which every *.json there is taken for. Written before
 * `claude --bg`, its env block carrying the launch's id (RISA_SESSION_ID, the record's launchId).
 */
export const headlessSettingsFile = (/** @type {string} */ dir, /** @type {string} */ name) => {
  if (!isSessionName(name)) throw new Error(`not a session name: ${name}`);
  return join(dir, ".headless", `${name}.settings.json`);
};

/**
 * Whether the headless launch LAUNCHID of NAME is still in flight (RISA-3063): its session may
 * already run while its record isn't written (session.sh writes it only once launch has seen
 * the agents row). True while a live wrapper holds NAME's start claim (sessions.mjs pendingPid)
 * and NAME's settings file carries LAUNCHID: the session's own launch, never a later one's. No
 * settings file is no launch; one that can't be read or parsed is said on WARN and read as none.
 * @param {string} dir @param {string} name @param {string} launchId
 * @param {{ warn?: (line: string) => void, procOf?: typeof processOf, now?: number }} [opts]
 */
export function launchInFlight(
  dir,
  name,
  launchId,
  { warn = (l) => console.error(l), procOf = processOf, now = Date.now() } = {},
) {
  if (!launchId || pendingPid(dir, name, procOf, now) === null) return false;
  const file = headlessSettingsFile(dir, name);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e)?.code === "ENOENT") return false;
    warn(
      `headless: can't read ${file}: ${/** @type {Error} */ (e)?.message ?? e}; no launch of ${name} taken as in flight`,
    );
    return false;
  }
  try {
    return JSON.parse(text)?.env?.RISA_SESSION_ID === launchId;
  } catch (e) {
    warn(
      `headless: ${file} isn't JSON (${/** @type {Error} */ (e)?.message ?? e}); no launch of ${name} taken as in flight`,
    );
    return false;
  }
}

/** The kinds as words: `plan, prd, slice, side and hotfix`. */
export const kindsWords = (/** @type {readonly string[]} */ kinds = HEADLESS_KINDS) =>
  kinds.length < 2 ? kinds.join("") : `${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1)}`;

/** The host layer's kind whose settings file a headless KIND starts from: a slice and a side take the orchestrator's. */
export const baseKindOf = (/** @type {string} */ kind) =>
  kind === "slice" || kind === "side" ? "prd" : kind;

/** A Stop hook running `node <loops>/<script> <args…>`, which never fails the hook. */
const stopHook = (/** @type {string} */ script, /** @type {string[]} */ args = []) => ({
  hooks: [
    {
      type: "command",
      command: `node ${[JSON.stringify(join(HERE, script)), ...args].join(" ")} 2>/dev/null || true`,
      timeout: 10,
    },
  ],
});

/** A kind's own Stop hook: a slice's hand-off writer (RISA-912), a side's job result writer (RISA-1202). */
const ownStopHook = (/** @type {string} */ kind) =>
  kind === "slice"
    ? stopHook("slice-handoff.mjs")
    : kind === "side"
      ? stopHook("../dispatch/job-agent.mjs", ["stop-hook"])
      : null;

/**
 * The settings a headless session of KIND runs with: BASE's (hooks, status line)
 * plus the env block its hooks read, since the daemon's environment wins over the
 * launcher's. Pure.
 * @param {string} kind
 * @param {Record<string, unknown> | null} base
 * @param {Record<string, string | undefined>} env
 */
export function settingsFor(kind, base, env) {
  if (!HEADLESS_KINDS.includes(/** @type {any} */ (kind)))
    throw new Error(`only ${kindsWords()} sessions run headless, not ${kind || "none"}`);
  /** @type {Record<string, string>} */
  const block = {};
  for (const [k, v] of Object.entries(env))
    if ((k.startsWith("RISA_") || k === "PATH") && typeof v === "string") block[k] = v;
  for (const k of ["RISA_SESSION_NAME", "RISA_SESSIONS_DIR", "RISA_CONTEXT_HOOK", "RISA_SESSION_ID"])
    block[k] = env[k] ?? "";
  block.RISA_SESSION_PID = "";
  // session.sh's temp folder (RISA-2522), as TMPDIR and Claude Code's own CLAUDE_CODE_TMPDIR.
  if (env.RISA_SESSION_TMP) block.TMPDIR = block.CLAUDE_CODE_TMPDIR = env.RISA_SESSION_TMP;
  const baseEnv = base && typeof base.env === "object" && base.env ? base.env : {};
  const own = ownStopHook(kind);
  if (!own) return { ...(base ?? {}), env: { ...baseEnv, ...block } };
  if (kind === "slice") block.RISA_CONTEXT_HOOK = join(HERE, "slice-context.ts");
  const hooks = /** @type {Record<string, unknown[]>} */ (
    base && typeof base.hooks === "object" && base.hooks ? base.hooks : {}
  );
  const stop = Array.isArray(hooks.Stop) ? hooks.Stop : [];
  return {
    ...(base ?? {}),
    hooks: { ...hooks, Stop: [...stop, own] },
    env: { ...baseEnv, ...block },
  };
}

/** The background id in `claude --bg`'s output (`backgrounded · <id> · <name>`), or null. Pure. */
export function parseBg(/** @type {string} */ text) {
  const m = /^\s*backgrounded\s+·\s+([0-9a-f]{4,})(?:\s+·|\s*$)/m.exec(text ?? "");
  return m ? m[1] : null;
}

/**
 * @typedef {{ pid?: number, id?: string, sessionId?: string, name?: string, kind?: string,
 *   startedAt?: number, status?: string | null, state?: string, cwd?: string }} AgentRow
 */

/** @typedef {{ bgId?: string | null, sessionId?: string, name?: string }} Want */

/**
 * The background row of `agents --json` for BGID, else SESSIONID, else NAME; null. Pure.
 * @param {unknown} rows
 * @param {Want} want
 * @returns {AgentRow | null}
 */
export function rowFor(rows, { bgId, sessionId, name }) {
  if (!Array.isArray(rows)) return null;
  const bg = /** @type {AgentRow[]} */ (rows).filter(
    (r) => r && typeof r === "object" && r.kind === "background",
  );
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

/**
 * The record's fields from a row, its pid's start (epoch ms) and the config folder. Pure.
 * @param {AgentRow} row
 * @param {number} startedMs
 * @param {string} configDir
 */
export function recordFields(row, startedMs, configDir) {
  return {
    pid: row.pid,
    started: new Date(startedMs).toISOString(),
    sessionId: row.sessionId,
    bgId: row.id,
    configDir,
  };
}

/**
 * Whether RECORD is a headless session's (session.sh --headless writes the string "true"). Pure.
 * @param {Record<string, any> | null | undefined} record
 */
export const isHeadless = (record) => record?.headless === true || record?.headless === "true";

/** A headless slice's restart command: `<tool> slice <topic> <n> --restart`. Pure. */
export const restartLine = (
  /** @type {string} */ topic,
  /** @type {string | number} */ n,
  /** @type {string} */ tool = toolCmd.prd,
) => `${tool} slice ${topic} ${n} --restart`;

/** Claude Code's default config folder. */
const defaultHome = (env = process.env) => join(env.HOME || homedir(), ".claude");

/** The config folder a claude with ENV uses. */
const configDirOf = (env = process.env) => env.CLAUDE_CONFIG_DIR || defaultHome(env);

/** The host layer's choice for a recorded config folder: the default unsets the variable. */
const choiceOf = (/** @type {string | undefined} */ dir) =>
  !dir || dir === defaultHome() ? { dir: null, from: "record" } : { dir, from: "record" };

/** claude ARGS under ENV: { code, out } (stdout and stderr together). */
function claude(/** @type {string[]} */ args, /** @type {NodeJS.ProcessEnv} */ env) {
  const r = spawnSync(claudeBin(env), args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.error) return { code: 127, out: r.error.message };
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** The first line of OUT that says something. */
const firstLine = (/** @type {string} */ out) =>
  out
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !/^Starting background service/.test(l)) ?? "";

/** `agents --json`'s rows, or [] when it fails or doesn't parse. */
function agents(/** @type {NodeJS.ProcessEnv} */ env) {
  const r = spawnSync(claudeBin(env), ["agents", "--json"], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  try {
    return r.status === 0 ? JSON.parse(r.stdout) : [];
  } catch {
    return [];
  }
}

/**
 * Where Claude Code's daemon runs RECORD's background session now (RISA-3321): the daemon
 * restarts its sessions under new pids (a daemon restart resumes each), so a live headless
 * session's record may name a pid long gone. `live` with the pid of the `agents --json` row
 * of its bgId (else its sessionId), run under the record's configDir; `gone` for a record
 * that isn't headless or has no bgId, or no such row; `unknown` when the call fails or
 * doesn't parse. ROWS runs the call (tests): the parsed output, or throws; by default one call
 * per config folder serves every record read within ROWS_TTL_MS (a status pass reads many).
 * @param {Record<string, any> | null | undefined} record
 * @param {{ rows?: (env: NodeJS.ProcessEnv) => unknown }} [deps]
 * @returns {{ state: "live", pid: number } | { state: "gone" } | { state: "unknown", cause: string }}
 */
export function daemonPid(record, { rows = agentsCached } = {}) {
  if (!isHeadless(record) || !record?.bgId) return { state: "gone" };
  let list;
  try {
    list = rows(claudeEnv(process.env, choiceOf(record.configDir)));
  } catch (e) {
    return { state: "unknown", cause: `claude agents failed: ${/** @type {Error} */ (e)?.message ?? e}` };
  }
  const row = rowFor(list, { bgId: record.bgId, sessionId: record.sessionId });
  return row && Number.isInteger(row.pid) && /** @type {number} */ (row.pid) > 0
    ? { state: "live", pid: /** @type {number} */ (row.pid) }
    : { state: "gone" };
}

/** How long one `agents --json` read serves daemonPid's later records of the same config folder. */
const ROWS_TTL_MS = 2000;
/** @type {Map<string, { at: number, rows?: unknown, error?: unknown }>} */
const rowsRead = new Map();

/** agentsStrict, its result (rows or failure) kept ROWS_TTL_MS per config folder. */
function agentsCached(/** @type {NodeJS.ProcessEnv} */ env) {
  const key = env.CLAUDE_CONFIG_DIR ?? "";
  let hit = rowsRead.get(key);
  if (!hit || Date.now() - hit.at > ROWS_TTL_MS) {
    hit = { at: Date.now() };
    try {
      hit.rows = agentsStrict(env);
    } catch (e) {
      hit.error = e;
    }
    rowsRead.set(key, hit);
  }
  if (hit.error) throw hit.error;
  return hit.rows;
}

/** `agents --json`'s rows under ENV; throws when the call fails or its output doesn't parse. */
function agentsStrict(/** @type {NodeJS.ProcessEnv} */ env) {
  const r = spawnSync(claudeBin(env), ["agents", "--json"], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15_000,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(firstLine(`${r.stderr ?? ""}`) || `exit ${r.status}`);
  return JSON.parse(r.stdout);
}

/** PID's start in epoch ms (`ps -o lstart=`), or null. */
function startOf(/** @type {number} */ pid) {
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
const shWord = (/** @type {string} */ s) =>
  /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Polls `agents --json` every second for the row, up to RISA_HEADLESS_WAIT seconds. */
function waitRow(/** @type {Want} */ want, /** @type {NodeJS.ProcessEnv} */ env) {
  const secs = Number(process.env.RISA_HEADLESS_WAIT ?? 30);
  const deadline = Date.now() + (Number.isFinite(secs) && secs >= 0 ? secs : 30) * 1000;
  for (;;) {
    const row = rowFor(agents(env), want);
    if (row && Number.isInteger(row.pid) && /** @type {number} */ (row.pid) > 0) return row;
    if (Date.now() >= deadline) return null;
    sleep(1000);
  }
}

class Refusal extends Error {}

/**
 * Runs the `--bg` ARGS under ENV, waits for the row WANT names and returns its
 * fields with the pid's start; on failure stops what it saw start and throws.
 */
function start(
  /** @type {string} */ name,
  /** @type {string[]} */ args,
  /** @type {Want} */ want,
  /** @type {NodeJS.ProcessEnv} */ env,
) {
  const bg = claude(args, env);
  const bgId = parseBg(bg.out);
  const stopIt = (/** @type {string | null | undefined} */ id) => {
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
  const startedMs = startOf(/** @type {number} */ (row.pid));
  if (startedMs === null) {
    stopIt(row.id ?? bgId);
    throw new Refusal(`${name} didn't start headless: its pid ${row.pid} is gone; stopped`);
  }
  return recordFields({ ...row, id: row.id ?? bgId ?? undefined }, startedMs, configDirOf(env));
}

/** A path with its symlinks resolved, or null when it doesn't resolve. @param {string} p */
const realOrNull = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/**
 * The session's RISA_CONTEXT_LINK (RISA-1315): the first `risa` on PATH when it
 * resolves to HERE's release (HERE/../bin/risa), else "" (a pin, a dev checkout, no
 * `risa`). The hooks run the release that link resolves to when they run
 * (context-link.sh), so a relink moves a running session's hook.
 * @param {string} here @param {string | undefined} path
 */
export function contextLink(here, path) {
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
function launch(
  /** @type {string} */ name,
  /** @type {string} */ kind,
  /** @type {string} */ display,
  /** @type {string[]} */ rest,
) {
  const dir = defaultDir();
  // The launch's own id (launchId), the env's RISA_SESSION_ID; --bg picks the session's (RISA-3012).
  const launchId = randomUUID();
  const env = {
    ...process.env,
    RISA_SESSION_NAME: name,
    RISA_SESSIONS_DIR: dir,
    RISA_CONTEXT_HOOK: join(HERE, "context.mjs"),
    RISA_CONTEXT_LINK: contextLink(join(HERE, ".."), process.env.PATH),
    RISA_SESSION_ID: launchId,
  };
  const basePath = hostSettingsFor(baseKindOf(kind));
  // With what a managed session drops of Claude Code's unused load (RISA-1323).
  const base = withSettings(
    basePath ? JSON.parse(readFileSync(basePath, "utf8")) : null,
    dropsFor(roleOfKind(kind), { env: process.env }),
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
  // The record's sessionId is the row's; launchId the env's (RISA-2577; heartbeat.mjs sessionPidFor).
  const fields = start(name, args, { name: named ? undefined : display }, env);
  return { ...fields, launchId, settingsFile: file };
}

/** A dead headless record woken with its saved options: `--bg --resume <id> "<prompt>"` only. */
function resume(/** @type {string} */ name, /** @type {string[]} */ rest) {
  if (rest.length !== 1) throw new Refusal(`launch ${name} --resume: one claude arg, the prompt`);
  const record = /** @type {Record<string, any> | null} */ (readRecord(defaultDir(), name));
  if (!record?.headless || !record.sessionId) throw new Refusal(`${name} has no headless record to resume`);
  // Live by its pid, or by the daemon's row after a daemon restart (RISA-3329).
  const now = liveState(record);
  if (now.state === "live") throw new Refusal(`${name} is live (pid ${now.pid}): attach`);
  const env = claudeEnv(process.env, choiceOf(record.configDir));
  const fields = start(
    name,
    ["--bg", "--resume", record.sessionId, /** @type {string} */ (rest[0])],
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

/** The record of a headless session NAME, or a refusal. */
function headlessRecord(/** @type {string} */ name) {
  const record = /** @type {Record<string, any> | null} */ (readRecord(defaultDir(), name));
  if (!record?.headless || !record.bgId) throw new Refusal(`${name} has no headless record`);
  return record;
}

if (isMain(import.meta.url)) {
  const [cmd, name, ...rest] = process.argv.slice(2);
  const usage =
    "usage: headless.mjs launch <name> <kind> --display <d> -- <claude args…> | launch <name> --resume -- <prompt> | stop <name> | attach-line <name>";
  try {
    if (!name) throw new Refusal(usage);
    if (cmd === "launch") {
      const dash = rest.indexOf("--");
      const opts = dash < 0 ? rest : rest.slice(0, dash);
      const claudeArgs = dash < 0 ? [] : rest.slice(dash + 1);
      let fields;
      if (opts[0] === "--resume" && opts.length === 1) fields = resume(name, claudeArgs);
      else {
        const [kind, flag, display] = opts;
        if (!kind || flag !== "--display" || !display || opts.length !== 3) throw new Refusal(usage);
        fields = launch(name, kind, display, claudeArgs);
      }
      for (const [k, v] of Object.entries(fields))
        if (v !== undefined && v !== null) console.log(`${k}=${v}`);
    } else if (cmd === "stop") {
      const record = headlessRecord(name);
      const env = claudeEnv(process.env, choiceOf(record.configDir));
      const r = claude(["stop", record.bgId], env);
      if (r.code !== 0 && isLive(record, processOf(record.pid ?? 0)))
        throw new Refusal(`couldn't stop ${name}: ${firstLine(r.out) || `claude stop exited ${r.code}`}`);
      writeRecord(defaultDir(), name, { ended: new Date().toISOString() });
      console.log(`stopped ${name} (${record.bgId})`);
    } else if (cmd === "attach-line") {
      const record = headlessRecord(name);
      console.log(
        `${claudeEnvPrefix(choiceOf(record.configDir))}${shWord(claudeBin())} attach ${shWord(record.bgId)}`,
      );
    } else throw new Refusal(usage);
  } catch (e) {
    console.error(`headless: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
