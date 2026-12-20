// Session records: .loops/.sessions/<name>.json, one per session started
// through session.sh: an orchestrator, planner, backlog, hotfix, recovery or inbox
// session (pid, kind, topic, started, command, model, remote, dir, auto, managed (the dispatcher started it), rotating,
// persona (one stepped off its hash, captain.ts's machinePersona), session (a hotfix's Claude conversation id), by (who started a hotfix: `risa hotfix --by`), ended and exit once it has exited, and bye when it signed off with `risa bye`). A record
// stays after its session exits and goes with its worktree (commands/rm.sh), so "no
// live session" is a pid check.
//
// The pure part decides; the CLI gathers the facts (ps) and acts.
//
//   - isLive(record, proc, now): a record is live while it has no `ended`, its
//     pid exists and that process started when the record says (within
//     START_SLACK_MS), so a reused pid isn't taken for the session.
//   - ancestorClaude(pid, table, name): walking parent pids up from PID, the
//     first claude process (isClaudeProcess: its command, or its script for
//     `bash <stub>`, is NAME, or, for a walk that only reads records, Claude Code's versioned binary):
//     the calling shell's own claude, for a session started before the wrapper.
//   - endTarget(name, record, facts): the claude process `end <name>`
//     may end (B-810): the record's pid only while it is a claude process of
//     that session (under `session.sh <name>`, or running in the record's dir),
//     else the one live claude under `session.sh <name>` in that dir (a reopen
//     the record doesn't name), else a refusal: never another process. A plain
//     record's (session.sh --plain, any command) is its pid alone, tied the same way.
//   - adoptRecord(pid, records, { cwd, live }): the record a claude with no live
//     record adopts (`caller`, B-1319: a session reopened by hand after its
//     record ended): the one ended or dead record whose dir is its cwd, the
//     latest started of one kind; a live record of another claude there, or
//     candidates of two kinds, are refused.
//   - claudeSessionId(args, env) / resumedRecord(pid, id, records, live): a
//     claude the daemon resumed under a new pid (RISA-4166) finds the record of
//     its session id (its `--resume <id>`, else CLAUDE_CODE_SESSION_ID), which
//     `caller` takes before adoptRecord; recordOfClaude gives `bye` and the
//     session requests the same, by pid first, and retakeRecord (the hooks')
//     puts the new pid in the record (RISA-4608).
//   - liveState(record, opts) / recordLive(record, opts): whether a record's
//     session runs now, by its pid or, for a headless record whose pid is
//     gone, the daemon's row (RISA-3329): the reader status, `message --to`
//     and `messages --wait` share.
//   - liveScan(dir, { table, claude }): the live claude pids whose working
//     directory is DIR or under it, recorded or not, a background session's
//     versioned claude among them (RISA-4463), and the unread ones, whose folder
//     couldn't be read, from one lsof (cwdsOf, RISA-4588; landing/finish.ts).
//     liveIn: its live pids alone (tidy).
//
// CLI (RISA_SESSIONS_DIR: the records' folder, default .loops/.sessions of
// the main checkout):
//   node sessions.ts set <name> key=value…   merge fields into the record (made
//                                             if missing); pid and exit are
//                                             numbers, auto, managed, builder,
//                                             plain and rotating booleans; key= removes
//                                             the key; --if-pid <pid> (before
//                                             the fields) writes only while the
//                                             record's pid is PID, else exit 3
//                                             and leaves it (a wrapper ending a
//                                             session a newer one replaced);
//                                             --release <pid> (after it) then drops
//                                             the start claim PID holds (session.sh's
//                                             record and release in one step)
//   node sessions.ts get <name> [<key>]      the record as JSON, or with KEY that
//                                             field's value (an empty line when
//                                             unset; a hotfix's `by`) (exit 1: none)
//   node sessions.ts list [--json]           every record, live or ended
//   node sessions.ts live <name>             its pid when live (exit 1 if not)
//   node sessions.ts mark-dead <name>        records `ended` (now) on a record with none
//                                             whose session is known dead (liveState);
//                                             any other stays as it is (RISA-3500)
//   node sessions.ts ancestor [<pid>]        the ancestor claude's pid (from the
//                                             CLI's parent by default; exit 1: none)
//   node sessions.ts self [<name>]           the calling session: "<pid> record"
//                                             when NAME's record is live, else
//                                             "<pid> ancestor" (exit 1: neither);
//                                             with --named, an ancestor that is another
//                                             live record's claude is refused (exit 3,
//                                             saying why: namedTarget)
//   node sessions.ts target <name> [--twins] the process `end <name>` ends
//                                             (endTarget): "<pid> record" (then
//                                             with --twins "<pid> twin" per twin), or
//                                             "<pid> reopened <stale pid>" (the
//                                             record is set to that pid first);
//                                             exit 4: it has ended; exit 1: refused,
//                                             saying why
//   node sessions.ts caller                  the live record of the calling shell's
//                                             ancestor claude: "<name>\t<kind>\t<pid>\t<topic>"
//                                             (exit 1, saying why: no ancestor, or
//                                             it has no live record); with none,
//                                             it takes the record of its session
//                                             id (resumedRecord), else adopts the
//                                             ended record of its
//                                             claude's cwd (adoptRecord), set to
//                                             its pid as target's reopen does,
//                                             saying so on stderr
//   node sessions.ts claim <name> <pid> [--alone start|rotation]
//                                             the start claim (RISA-1961): wrapper PID
//                                             (session.sh's own) takes <name>.pending,
//                                             before its slow steps; exit 3, naming
//                                             the other pid, when another live wrapper
//                                             holds it or a live record started since
//                                             PID did (a second start lost the race);
//                                             with --alone also for any live session or
//                                             rotation under way, saying which (startHolder;
//                                             `rotation`: the rotation's own start)
//   node sessions.ts release <name> <pid>    drops the claim while PID holds it
//   node sessions.ts pending <name>          the pid of a live wrapper still starting
//                                             NAME (exit 1: none)
// The claude name is basename($RISA_CLAUDE_BIN), default claude (host.ts).
//
// Under Vitest (VITEST set, and inherited by every script a test runs), a write
// to a `.loops/.sessions` outside the OS temp dir is refused (B-871): a test
// that forgets to name its own records' folder, and inherits the session's (the
// real one, which session.sh exports), fails instead of overwriting live records.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { CODEX, claudeName as hostClaudeName } from "../config/host.ts";
import { choiceOf, defaultHome, processTable, rowFor, runnerFor } from "./runner.ts";

import type { AgentRow, ProcTable, Want } from "./runner.ts";

// runner.ts's, kept on this path for their importers (offload-runner-0).
export { choiceOf, defaultHome, processTable, rowFor };
export type { AgentRow, Want };

/** How far a process's start may be from the record's `started`. */
export const START_SLACK_MS = 60_000;
/** How long an opened session has to be confirmed started (a request's window from its openingAt; a side job's start grace). */
export const START_CONFIRM_MS = 3 * 60_000;

/** A record marked `rotating` this recently is being rotated, not dead. */
export const ROTATING_GRACE_MS = 5 * 60_000;

/** ps's etime ([[dd-]hh:]mm:ss) in seconds, or null when it doesn't parse. */
export function parseEtime(s: string | undefined): number | null {
  const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(s ?? "");
  if (!m) return null;
  const [, d = "0", h = "0", mi, se] = m;
  return ((Number(d) * 24 + Number(h)) * 60 + Number(mi)) * 60 + Number(se);
}

export type SessionRecord = {
  pid?: number;
  kind?: string;
  topic?: string;
  started?: string;
  command?: string;
  model?: string;
  remote?: string;
  dir?: string;
  auto?: boolean;
  managed?: boolean;
  /** A builder topic's session (builder-topic.ts): one session builds the whole topic. */
  builder?: boolean;
  rotating?: boolean;
  rotatingAt?: string;
  ended?: string;
  exit?: number;
  bye?: string;
  removing?: string;
  persona?: string;
  role?: string;
  session?: string;
  release?: string;
  by?: string;
  lander?: string;
  landerBack?: number;
  bgId?: string;
  /** `codex` for a headless Codex session (headless.ts's Codex launch); else Claude's. */
  cli?: string;
  plain?: boolean;
  /** any other field a `set` wrote (key=value) */
  [key: string]: unknown;
};

/** ps -A's rows by pid: each process's parent and command line. */
/** A process's start, as ps gives it. */
type Proc = { startedMs: number };

/**
 * PROC is the record's pid's process, or null when there is none.
 */
export function isLive(
  record: SessionRecord | null | undefined,
  proc: Proc | null | undefined,
  now = Date.now(),
): boolean {
  if (!record || record.ended || !record.pid || !proc) return false;
  const started = Date.parse(record.started ?? "");
  if (Number.isNaN(started) || started > now + START_SLACK_MS) return false;
  return Math.abs(proc.startedMs - started) <= START_SLACK_MS;
}

/** Whether a ps command line runs NAME: as the command, or as the script of an interpreter. */
export function runs(args: string, name: string): boolean {
  const words = (args ?? "").trim().split(/\s+/).slice(0, 2);
  return words.some((w) => basename(w) === name);
}

/**
 * Whether a ps command line is Claude Code's background service rather than a session: its
 * daemon (`claude daemon run`) or a session's terminal host (`claude bg-pty-host`). Ending one
 * takes down every background session it hosts (RISA-4249).
 */
export function isClaudeService(args: string): boolean {
  const words = (args ?? "").trim().split(/\s+/);
  return words[1] === "daemon" || words.some((w) => w === "bg-pty-host" || w === "--bg-pty-host");
}

/**
 * Whether a ps command line is a claude process: one that runs NAME (runs), or, with BACKGROUND,
 * Claude Code's versioned binary (`…/claude/versions/<v> --resume …`: a background session's
 * claude, whose argv[0] names no `claude`, RISA-4366). The one test the ancestor walks share.
 * Without BACKGROUND that binary isn't one: a walk whose answer gets signalled (end, rotate's
 * ancestor) never finds it, as a TERM to it took the background daemon down (RISA-4249); a walk
 * that only reads records (caller: rotate --self, --brief-path, bye, the asks) passes it.
 */
export function isClaudeProcess(args: string, name: string, background = false): boolean {
  if (runs(args, name)) return true;
  const first = (args ?? "").trim().split(/\s+/)[0] ?? "";
  return background && /(?:^|\/)claude\/versions\/[^/]+$/.test(first);
}

/**
 * The first claude above PID (where the walk starts, not itself a candidate) in TABLE, every
 * process (isClaudeProcess, BACKGROUND as there). The walk ends, with none, at Claude Code's
 * background service (isClaudeService): above it nothing is the calling shell's session (RISA-4249).
 */
export function ancestorClaude(
  pid: number,
  table: ProcTable,
  name: string,
  { background = false }: { background?: boolean } = {},
): number | null {
  const seen = new Set<number>();
  let p = table.get(pid)?.ppid;
  while (p && p > 1 && !seen.has(p)) {
    seen.add(p);
    const row = table.get(p);
    if (!row || isClaudeService(row.args)) return null;
    if (isClaudeProcess(row.args, name, background)) return p;
    p = row.ppid;
  }
  return null;
}

/** The session name a `session.sh <name> …` command line runs (as the command or bash's script), or null. */
export function wrapperName(args: string): string | null {
  const words = (args ?? "").trim().split(/\s+/);
  const shell = /^(ba|z|da)?sh$/.test(basename(words[0] ?? ""));
  const i =
    basename(words[0] ?? "") === "session.sh"
      ? 0
      : shell && basename(words[1] ?? "") === "session.sh"
        ? 1
        : -1;
  return i < 0 ? null : (words[i + 1] ?? null);
}

/**
 * The name of the session.sh nearest above PID, or null when there is none or
 * another claude comes first (PID is then a process inside some session, not its claude).
 */
export function wrappedAs(pid: number, table: ProcTable, claude: string): string | null {
  const seen = new Set<number>();
  let p = table.get(pid)?.ppid;
  while (p && p > 1 && !seen.has(p)) {
    seen.add(p);
    const row = table.get(p);
    if (!row) return null;
    const w = wrapperName(row.args);
    if (w) return w;
    if (isClaudeProcess(row.args, claude, true)) return null;
    p = row.ppid;
  }
  return null;
}

/**
 * Which process `end <name>` ends (B-810: a reopened session's record
 * once named an older pid, and end killed that instead of the live session).
 *
 * The record's pid only while the record is live and the pid is a claude
 * process of this session: under `session.sh <name>`, running in the
 * record's dir (a session whose wrapper is gone), or the caller's own ancestor
 * claude (a session ending itself, `bye`). Otherwise the one live claude
 * right under `session.sh <name>` in the record's dir: a reopen whose record
 * still names the old pid. Two such sessions, or a pid that isn't the
 * session's, are refused: it never ends a process it can't tie to the session.
 *
 * With `twins` (RISA-1965: a duplicate started before RISA-1961's start claim), a live
 * record of the session's own claude beside other claudes under `session.sh <name>` in
 * its dir is the target, those others its twins (`end <name> --twins` ends them, the
 * record's kept); a record that isn't the session's is still refused: nothing says which is.
 *
 * A plain session's record (session.sh --plain) names any command, not a claude: its
 * live pid is the session's under `session.sh <name>` or in the record's dir, and a
 * claude the command itself runs is never taken for the session.
 */
export function endTarget(
  name: string,
  record: SessionRecord | null,
  {
    live,
    table,
    claude,
    cwdOf,
    caller = null,
    twins = false,
  }: {
    live: boolean;
    table: ProcTable;
    claude: string;
    cwdOf: (pid: number) => string | null;
    caller?: number | null;
    twins?: boolean;
  },
): { pid: number; how: "record" | "reopened"; twins?: number[] } | { ended: true } | { refuse: string } {
  const dir = record?.dir;
  const isClaude = (pid: number) => isClaudeProcess(table.get(pid)?.args ?? "", claude);
  const inDir = (pid: number) => !!dir && cwdOf(pid) === dir;
  const ofSession = (pid: number) =>
    isClaude(pid) && (pid === caller || wrappedAs(pid, table, claude) === name || inDir(pid));
  const pid = record?.pid ?? 0;
  if (record?.plain) {
    if (!live) return { ended: true };
    if (wrappedAs(pid, table, claude) === name || inDir(pid)) return { pid, how: "record" };
    return {
      refuse: `pid ${pid} in ${name}'s record is neither under session.sh ${name} nor in ${dir ?? "its record's dir"}: refusing to end it`,
    };
  }
  const recordOk = live && pid > 0 && ofSession(pid);
  const wrapped = [...table.keys()].filter(
    (p) => isClaude(p) && wrappedAs(p, table, claude) === name && (!dir || inDir(p)),
  );
  const others = wrapped.filter((p) => p !== pid);
  if (recordOk && !others.length) return { pid, how: "record" };
  if (recordOk && twins) return { pid, how: "record", twins: others };
  if (others.length > 1 || (recordOk && others.length))
    return {
      refuse: `${name} has more than one live claude (pids ${[...new Set([...(recordOk ? [pid] : []), ...others])].join(", ")}): refusing to guess which to end; \`risa end ${name} --twins\` ends all but the recorded one`,
    };
  if (others.length === 1) return { pid: others[0] as number, how: "reopened" };
  if (!live) return { ended: true };
  const row = table.get(pid);
  const what = !row
    ? "no such process"
    : isClaude(pid)
      ? `a claude neither under session.sh ${name}, nor in ${dir ?? "its record's dir"}, nor this shell's own`
      : `it runs ${row.args.slice(0, 80)}`;
  return { refuse: `pid ${pid} in ${name}'s record isn't its claude (${what}): refusing to end it` };
}

/**
 * The session `rotate <topic>` ends (RISA-4268: from a coordinator's shell in the PRD worktree it
 * ended the coordinator): NAME's live record's pid (RECORDPID) whenever there is one; else the
 * calling shell's ancestor claude, unless that claude has a live record of its own under another
 * name: then a refusal naming both, never that other session's claude.
 */
export function namedTarget(
  name: string,
  {
    recordPid,
    ancestor,
    records,
    live,
  }: {
    recordPid: number | null;
    ancestor: number | null;
    records: { name: string; record: SessionRecord | null }[];
    live: (record: SessionRecord) => boolean;
  },
): { pid: number; how: "record" | "ancestor" } | { refuse: string } | { none: true } {
  if (recordPid) return { pid: recordPid, how: "record" };
  if (!ancestor) return { none: true };
  const other = records.find(({ name: n, record }) => n !== name && record?.pid === ancestor && live(record));
  if (other)
    return {
      refuse: `no live record ${name}, and this shell's claude (pid ${ancestor}) is ${other.name}'s session, not ${name}'s: refusing to end it`,
    };
  return { pid: ancestor, how: "ancestor" };
}

/**
 * The record a claude with no live record adopts (RISA-1319: a session reopened
 * by hand after its record ended, so `rotate --self` finds itself). Of the
 * records whose dir is the claude's cwd: none live of another pid, and the
 * ended or dead ones all of one kind; the latest started of those. Never a guess. PID is the
 * calling claude.
 */
export function adoptRecord(
  pid: number,
  records: { name: string; record: SessionRecord }[],
  { cwd, live }: { cwd: string | null; live: (record: SessionRecord) => boolean },
): { name: string } | { refuse: string } | { none: true } {
  if (!cwd) return { none: true };
  const here = records.filter(({ record }) => record?.dir === cwd);
  const taken = here.filter(({ record }) => record.pid !== pid && live(record));
  if (taken.length)
    return {
      refuse: `${cwd} has a live session record of another claude (${taken.map((r) => `${r.name}, pid ${r.record.pid}`).join("; ")}): refusing to adopt one`,
    };
  const free = here.filter(({ record }) => !live(record));
  if (!free.length) return { none: true };
  const kinds = [...new Set(free.map(({ record }) => record.kind || "unknown"))];
  if (kinds.length > 1)
    return {
      refuse: `${cwd} has ended session records of more than one kind (${free.map((r) => `${r.name}: ${r.record.kind || "unknown"}`).join(", ")}): refusing to guess which to adopt`,
    };
  const at = (r: SessionRecord) => {
    const t = Date.parse(r.started ?? "");
    return Number.isNaN(t) ? -Infinity : t;
  };
  const best = free.reduce((a, b) => (at(b.record) > at(a.record) ? b : a));
  return { name: best.name };
}

/**
 * The Claude session id a claude runs (RISA-4166): its own command line's `--resume <id>`
 * (`-r`, `--session-id`, or `=<id>`; the id, or its transcript's path `…/<id>.jsonl`, RISA-4608),
 * as the daemon resumes a headless session; else ENV's
 * CLAUDE_CODE_SESSION_ID, which Claude Code gives the shells it runs. Null: neither. Pure.
 */
export function claudeSessionId(args: string, env: NodeJS.ProcessEnv): string | null {
  const words = (args ?? "").trim().split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const m = /^(--resume|-r|--session-id)(?:=(.+))?$/.exec(words[i] as string);
    const id = m ? basename(m[2] ?? words[i + 1] ?? "", ".jsonl") : undefined;
    if (id && /^[0-9a-f][0-9a-f-]{7,}$/i.test(id)) return id;
  }
  return env.CLAUDE_CODE_SESSION_ID || null;
}

/**
 * The record of a claude the daemon resumed under a new pid (RISA-4166): the one record whose
 * sessionId is ID, the claude's own, and that isn't live under another pid; else none (no id, no
 * such record) or a refusal (two such records). Never a guess. PID is the calling claude.
 */
export function resumedRecord(
  pid: number,
  id: string | null,
  records: { name: string; record: SessionRecord }[],
  live: (record: SessionRecord) => boolean,
): { name: string } | { refuse: string } | { none: true } {
  if (!id) return { none: true };
  const hits = records.filter(
    ({ record }) => record?.sessionId === id && (record.pid === pid || !live(record)),
  );
  if (hits.length > 1)
    return {
      refuse: `session ${id} is in more than one record (${hits.map((r) => r.name).join(", ")}): refusing to guess which is this claude's`,
    };
  return hits[0] ? { name: hits[0].name } : { none: true };
}

/** The fields that give a record to its session's claude PID, live now: its pid and start, no end. */
export const takenBy = (pid: number, startedMs = processOf(pid)?.startedMs ?? Date.now()) => ({
  pid,
  started: new Date(startedMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
  ended: undefined,
  exit: undefined,
  bye: undefined,
  removing: undefined,
});

/** Whether RECORD's own pid runs its session, the daemon not asked. */
const pidLive = (record: SessionRecord) => isLive(record, processOf(record.pid ?? 0));

/**
 * The record of the claude PID among RECORDS: the live one naming its pid, else the one of its
 * session id (resumedRecord), whose pid is STALE: the daemon restarted the session under PID
 * (RISA-4608). Undefined: none, or two of that id. It writes nothing (takenBy gives the fields).
 */
export function recordOfClaude(
  pid: number,
  records: { name: string; record: SessionRecord }[],
  { args, env = process.env }: { args: string; env?: NodeJS.ProcessEnv },
): { name: string; record: SessionRecord; stale: boolean } | undefined {
  const own = records.find(({ record }) => record?.pid === pid && recordLive(record));
  if (own) return { ...own, stale: false };
  const r = resumedRecord(pid, claudeSessionId(args, env), records, pidLive);
  const hit = "name" in r ? records.find(({ name }) => name === r.name) : undefined;
  return hit && { ...hit, stale: true };
}

/**
 * Puts the calling hook's claude in NAME's RECORD when the daemon restarted the session under a
 * new pid (RISA-4608): the record's conversation is SESSIONID, its pid is gone, and it hasn't
 * ended, signed off or begun to rotate. The record's pid now, for a later write's ifPid. The
 * process table is read only for a gone pid. OWNPID stands in for the walk (tests).
 */
export function retakeRecord(
  dir: string,
  name: string,
  record: SessionRecord,
  sessionId: unknown,
  ownPid = () => ancestorClaude(process.pid, processTable(), claudeName(), { background: true }),
): number | undefined {
  const old = record.pid;
  if (!old || record.ended || record.bye || record.rotating || !isHeadless(record) || record.cli === CODEX)
    return old;
  if (!sessionId || record.sessionId !== sessionId || !isGone(old)) return old;
  const pid = ownPid();
  if (!pid || pid === old) return old;
  return writeRecord(dir, name, takenBy(pid), { ifPid: old }) ? pid : old;
}

/** The pids of TABLE's claude sessions: a background one's versioned claude counts, Claude Code's own services don't. */
export const claudePids = (table: ProcTable, claude: string): number[] =>
  [...table]
    .filter(([, p]) => isClaudeProcess(p.args, claude, true) && !isClaudeService(p.args))
    .map(([pid]) => pid);

/**
 * The live claude processes working in DIR (a real path; their cwd is DIR or under it), by pid, and
 * UNREAD, those whose folder couldn't be read: they may work in DIR, so a caller removes nothing on
 * them. One read (cwdsOf) serves every claude (RISA-4588).
 * A background session's versioned claude counts (isClaudeProcess with BACKGROUND, RISA-4463): its
 * readers (finish's unrecorded claude, tidy's claudes) only report it, never signal it. Claude
 * Code's own daemon and terminal host (isClaudeService) are no session: never counted (RISA-4491).
 */
export function liveScan(
  dir: string,
  { table, claude, read = cwdsOf }: { table: ProcTable; claude: string; read?: CwdsRead },
): { live: number[]; unread: number[] } {
  const root = dir.replace(/\/+$/, "");
  const out: { live: number[]; unread: number[] } = { live: [], unread: [] };
  if (!root) return out;
  for (const [pid, cwd] of read(claudePids(table, claude))) {
    if (cwd === null) out.unread.push(pid);
    else if (cwd === root || cwd.startsWith(`${root}/`)) out.live.push(pid);
  }
  return out;
}

/** liveScan's live pids alone, for a caller that only lists them. CWDOF: a stand-in, asked per pid. */
export function liveIn(
  dir: string,
  { table, cwdOf, claude }: { table: ProcTable; cwdOf?: (pid: number) => string | null; claude: string },
): number[] {
  const read = cwdOf && ((pids: number[]) => new Map(pids.map((pid) => [pid, cwdOf(pid)])));
  return liveScan(dir, { table, claude, read }).live;
}

/** How long one lsof may take: about 0.4 s for 19 claudes at load 15 (RISA-3804: it had no limit). */
const LSOF_LIMIT_MS = 10_000;

/** Each pid's working directory; null: unread. A pid that is gone is left out. */
export type CwdsRead = (pids: number[]) => Map<number, string | null>;

/**
 * The working directories (real paths) of PIDS, from /proc, else one lsof for them all. null: it
 * couldn't be read (lsof timed out, failed or left the pid out), which is never "not there". A pid
 * whose process is gone is left out.
 */
export function cwdsOf(
  pids: number[],
  { timeoutMs = LSOF_LIMIT_MS }: { timeoutMs?: number } = {},
): Map<number, string | null> {
  const found = new Map<number, string>();
  for (const pid of pids)
    try {
      found.set(pid, realpathSync(`/proc/${pid}/cwd`));
    } catch {
      // fallback: not Linux (no /proc), or the process is gone: lsof answers
    }
  const rest = pids.filter((pid) => !found.has(pid));
  // An empty -p would list every process.
  if (rest.length) {
    let out = "";
    try {
      // No host or port names, and none of the kernel calls that can block.
      out = execFileSync("lsof", ["-nPbw", "-a", "-p", rest.join(","), "-d", "cwd", "-Fn"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: timeoutMs,
        killSignal: "SIGKILL",
      });
    } catch (e) {
      const err = e as { status?: number; stdout?: unknown; message?: string } | undefined;
      // lsof's exit 1 is a pid gone (or one it may not read), the others still printed: anything else is a failed read.
      if (err?.status === 1) out = String(err.stdout ?? "");
      else console.error(`sessions: reading the directory of pid ${rest.join(", ")} failed: ${err?.message}`);
    }
    let pid = 0;
    for (const line of out.split("\n")) {
      if (line[0] === "p") pid = Number(line.slice(1));
      // Linux's lsof names a folder it may not read by its /proc link: unread.
      else if (line[0] === "n" && pid && !unreadName(line.slice(1))) {
        const cwd = line.slice(1);
        try {
          found.set(pid, realpathSync(cwd));
        } catch {
          // fallback: a cwd that no longer resolves (deleted) stands as lsof gave it
          found.set(pid, cwd);
        }
      }
    }
  }
  const cwds = new Map<number, string | null>();
  for (const pid of pids) {
    const cwd = found.get(pid);
    if (cwd !== undefined) cwds.set(pid, cwd);
    else if (!isGone(pid)) cwds.set(pid, null);
  }
  return cwds;
}

/** Whether lsof's NAME for a cwd is its "couldn't read it" (`/proc/7/cwd (readlink: Permission denied)`). */
export const unreadName = (name: string): boolean => /^\/proc\/\d+\/cwd(?: \(|$)/.test(name);

/** Whether no process has PID now; one we may not signal is there. */
function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** PID's working directory (its real path), or null when it can't be read. */
export const cwdOf = (pid: number): string | null => cwdsOf([pid]).get(pid) ?? null;

export type ProcessState =
  { state: "running"; proc: Proc } | { state: "gone" } | { state: "unknown"; cause: string };

/** What execFileSync throws when ps fails. */
type PsError = { status?: number; stdout?: unknown; code?: string; signal?: string };

/** ps with ARGS, its stdout (throws as execFileSync does). */
const runPs = (args: string[]): string =>
  execFileSync("ps", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/**
 * One `ps` row's STAT and ETIME read as a process's state (RISA-3045: processProbe and
 * processesOf share it): a zombie is `gone`; a missing stat or an unreadable etime is
 * `unknown`; else `running`, its start NOW less the elapsed time.
 */
export function psRowState(stat: string | undefined, etime: string | undefined, now: number): ProcessState {
  if (!stat) return { state: "unknown", cause: "ps gave a row with no state" };
  if (stat.startsWith("Z")) return { state: "gone" };
  const secs = parseEtime(etime);
  if (secs === null) return { state: "unknown", cause: `ps gave an unreadable elapsed time (${etime})` };
  return { state: "running", proc: { startedMs: now - secs * 1000 } };
}

/**
 * PID's state by one `ps` read, telling a gone process from a read that failed (RISA-2803):
 * `running` with its start time; `gone` when ps finds no such pid (its exit 1 with no output)
 * or a zombie; `unknown` with the CAUSE when ps itself failed (not spawned, killed, timed out,
 * another exit) or its output can't be read. processOf is its running case (null otherwise).
 * PS runs ps (a test's stand-in).
 */
export function processProbe(
  pid: number,
  now = Date.now(),
  ps: (args: string[]) => string = runPs,
): ProcessState {
  if (!pid) return { state: "gone" };
  let out;
  try {
    out = ps(["-o", "stat=", "-o", "etime=", "-p", String(pid)]).trim();
  } catch (e) {
    const err = e as PsError | undefined;
    if (err?.status === 1 && !String(err.stdout ?? "").trim()) return { state: "gone" };
    const how = err?.code ?? (err?.signal ? `signal ${err.signal}` : `exit ${err?.status}`);
    return { state: "unknown", cause: `ps failed (${how})` };
  }
  if (!out) return { state: "gone" };
  const [stat, etime] = out.split(/\s+/);
  return psRowState(stat, etime, now);
}

/** The process PID, with its start time, or null when it doesn't exist (or is a zombie). */
export function processOf(pid: number, now = Date.now()): Proc | null {
  const p = processProbe(pid, now);
  return p.state === "running" ? p.proc : null;
}

// Claude Code's daemon (RISA-3329): runner.ts runs its commands and keeps its rows a pass;
// daemonPid here is liveState's read of them (headless.ts imports this file, not the reverse).

/** Whether RECORD is a headless session's (session.sh --headless writes the string "true"). Pure. */
export const isHeadless = (record: Record<string, any> | null | undefined): boolean =>
  record?.headless === true || record?.headless === "true";

/**
 * Where Claude Code's daemon runs RECORD's background session now (RISA-3321): the daemon
 * restarts its sessions under new pids (a daemon restart resumes each), so a live headless
 * session's record may name a pid long gone. `live` with the pid of the `agents --json` row
 * of its bgId (else its sessionId), run under the record's configDir; `gone` for a record
 * that isn't headless or has no bgId, or no such row; `unknown` when the call fails or
 * doesn't parse. ROWS runs the call (tests): the parsed output, or throws; by default
 * the runner's (runner.ts rows), whose one call per config folder serves a whole pass over the
 * records, each fresh read's rows of a gone pid made pidless (runningRows).
 * SINCE (a Date.now() time) refuses a kept read made before it: liveState's second, fresh read
 * (RISA-3341).
 */
export function daemonPid(
  record: Record<string, any> | null | undefined,
  {
    rows,
    since,
  }: { rows?: (env: NodeJS.ProcessEnv, since?: number, pass?: number) => unknown; since?: number } = {},
): DaemonState {
  if (!isHeadless(record) || !record?.bgId) return { state: "gone" };
  const s = runnerFor(record).state(record, { since, pass: passOf.get(record), rows, filter: runningRows });
  return s.state === "live" ? { state: "live", pid: s.pid } : s;
}

/** When readRecords read each record it gave: the start of that record's pass. */
const passOf = new WeakMap<object, number>();

/**
 * The SINCE that a read deciding RECORD has no row must meet (RISA-3341, RISA-3500): its pass's
 * start, so one read made after the records were read serves every dead one of them; now for a
 * record read alone.
 */
export const freshSince = (record: object | null | undefined): number =>
  (record && passOf.get(record)) ?? Date.now();

/**
 * ROWS with no pid on those whose process is gone now, by one ps: such a row can't make a later
 * record of the pass ask again, while a pid that goes after the read still does. As given when ps fails.
 */
function runningRows(rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows;
  const procs = processesOf(rows.map((r: AgentRow | null | undefined) => r?.pid as number));
  if (!procs) return rows;
  return rows.map((r: AgentRow | null | undefined) =>
    r?.pid && !procs.has(r.pid) ? { ...r, pid: undefined } : r,
  );
}

export type LiveState =
  { state: "live"; pid: number; startedMs: number } | { state: "dead" } | { state: "unknown"; cause: string };

/** The daemon's answer for a record: the pid it runs it under, none, or a failed read. */
type DaemonState = { state: "live"; pid: number } | { state: "gone" } | { state: "unknown"; cause: string };

/** liveState's options: NOW, STARTLESS, and PROBE and DAEMON standing in for ps and the daemon (tests). */
type LiveOpts = {
  now?: number;
  startless?: boolean;
  probe?: (pid: number, now: number) => ProcessState;
  daemon?: (record: any, opts?: { since?: number }) => DaemonState;
};

/**
 * Whether RECORD's session runs now, the one reader for every caller that probes (RISA-3329).
 * A record is live by isLive on its pid's process; with STARTLESS, a record with no `started`
 * is live while its pid runs. A headless record with a bgId whose pid runs is dead when the
 * daemon has no row of it, on a second, fresh read too (RISA-3458): a session the daemon dropped
 * can leave its pid running under a child that outlived it; a failed read keeps the pid's answer.
 * A headless record (headless.ts isHeadless) whose pid is gone
 * asks Claude Code's daemon (headless.ts daemonPid): a daemon restart resumes its sessions
 * under new pids, so a running pid in the daemon's row keeps it live, returned with that
 * pid's start (a caller may read it again with that pid). No row: dead, but only on a fresh
 * read: the daemon's rows are kept a moment (daemonPid), and a session it moved twice within
 * that time has a kept row naming a pid already gone, so a kept read without a running pid is
 * read once more past the keep (RISA-3341): a row naming a gone pid asks for a read made from
 * now on, no row for one made since RECORD's pass began (freshSince), so a pass over many dead
 * records makes one call, not one each (RISA-3500). A ps or daemon call that fails is `unknown` with
 * its cause, never dead. An ended record is never probed. PROBE and DAEMON stand in for ps
 * and the daemon (tests); DAEMON's second argument, `{ since }`, asks for a read made since then.
 * A headless Codex record (cli codex) has no daemon: it is live by its pid and start alone.
 */
export function liveState(
  record: SessionRecord | null | undefined,
  { now = Date.now(), startless = false, probe = processProbe, daemon }: LiveOpts = {},
): LiveState {
  if (!record || record.ended || !record.pid) return { state: "dead" };
  const p = probe(record.pid, now);
  if (p.state === "unknown") return p;
  const ask = daemon ?? daemonPid;
  if (record.cli === CODEX)
    return p.state === "running" && isLive(record, p.proc, now)
      ? { state: "live", pid: record.pid, startedMs: p.proc.startedMs }
      : { state: "dead" };
  if (p.state === "running" && ((startless && !record.started) || isLive(record, p.proc, now))) {
    // A husk (RISA-3458): the daemon dropped the session, its pid kept by a child it left.
    if (
      isHeadless(record) &&
      record.bgId &&
      ask(record).state === "gone" &&
      ask(record, { since: freshSince(record) }).state === "gone"
    )
      return { state: "dead" };
    return { state: "live", pid: record.pid, startedMs: p.proc.startedMs };
  }
  if (!isHeadless(record)) return { state: "dead" };
  // A read this call makes itself is fresh, so the second one reads again only past a kept read.
  const start = Date.now();
  let row = ask(record);
  for (let again = true; ; again = false) {
    if (row.state === "unknown") return row;
    if (row.state === "live") {
      const q = probe(row.pid, now);
      if (q.state === "unknown") return q;
      if (q.state === "running") return { state: "live", pid: row.pid, startedMs: q.proc.startedMs };
    }
    if (!again) break;
    row = ask(record, { since: row.state === "live" ? start : Math.min(start, freshSince(record)) });
  }
  return { state: "dead" };
}

/**
 * liveState as a yes or no for a reader that shows or counts sessions: `unknown` reads as
 * live (a failed read is never taken for a dead session).
 */
export const recordLive = (record: SessionRecord | null | undefined, opts?: LiveOpts): boolean =>
  liveState(record, opts).state !== "dead";

/** The highest pid the platform gives (macOS's PID_MAX, Linux's PID_MAX_LIMIT); else none. */
export const platformMaxPid = (platform = process.platform) =>
  platform === "darwin" ? 99_999 : platform === "linux" ? 4_194_304 : Number.MAX_SAFE_INTEGER;

/**
 * PIDS's processes from one ps call, as processOf finds each (RISA-2985: the asks relay
 * the console polls ran one ps per record, ~200 a run): a Map of pid to its process for
 * those running; a pid missing or a zombie is absent. Null when ps fails other than by
 * missing pids (exit 1, whose stdout still lists the found ones) or a line doesn't parse:
 * the caller probes each with processOf. PS runs ps, as processProbe's does. A pid over
 * MAXPID, the platform's highest, is dropped before the call: it can't be live here, and
 * macOS's ps, given one, prints no rows and exits 1, every pid in the batch read as gone
 * (RISA-3093).
 */
export function processesOf(
  pids: number[],
  now = Date.now(),
  ps: (args: string[]) => string = runPs,
  maxPid = platformMaxPid(),
): Map<number, Proc> | null {
  const list = [...new Set(pids.map(Number).filter((p) => Number.isInteger(p) && p > 0 && p <= maxPid))];
  const found = new Map<number, Proc>();
  if (!list.length) return found;
  let out;
  try {
    out = ps(["-o", "pid=", "-o", "stat=", "-o", "etime=", "-p", list.join(",")]);
  } catch (e) {
    const err = e as PsError | undefined;
    if (err?.status !== 1) return null;
    out = String(err.stdout ?? "");
  }
  for (const line of out.split("\n")) {
    const [pid, stat, etime] = line.trim().split(/\s+/);
    if (!pid) continue;
    const row = psRowState(stat, etime, now);
    if (row.state === "unknown" || !Number.isInteger(Number(pid))) return null;
    if (row.state === "running") found.set(Number(pid), row.proc);
  }
  return found;
}

/**
 * A lookup of PIDS's processes: processesOf's one ps call, else, when it fails, PROBE
 * (processOf) on each pid asked, WARN told once (a fallback leaves a trace).
 */
export function processLookup(
  pids: number[],
  now = Date.now(),
  {
    batch = processesOf,
    probe = processOf,
    warn = (l) => console.error(l),
  }: {
    batch?: (pids: number[], now: number) => Map<number, Proc> | null;
    probe?: (pid: number, now: number) => Proc | null;
    warn?: (line: string) => void;
  } = {},
): (pid: number) => Proc | null {
  const procs = batch(pids, now);
  if (procs) return (pid) => procs.get(Number(pid)) ?? null;
  warn(`sessions: one ps for ${pids.length} pids failed: each probed alone`);
  return (pid) => probe(pid, now);
}

/**
 * A liveState probe for RECORDS (readRecords' rows), read at NOW: one `ps` over the pids of
 * the un-ended ones (liveState's default probe runs one a record, RISA-3430). A pid outside
 * them (a moved headless session's daemon pid) is probed alone. When the one `ps` fails each
 * pid asked is probed alone, said once on stderr, so a read that fails stays `unknown`. PS
 * stands in for ps (tests).
 */
export function passProbe(
  records: readonly { record: any }[],
  now = Date.now(),
  {
    ps,
    warn = (line) => console.error(line),
  }: { ps?: (args: string[]) => string; warn?: (line: string) => void } = {},
): (pid: number, at: number) => ProcessState {
  const pids = new Set(
    records.filter(({ record }) => record?.pid && !record.ended).map(({ record }) => Number(record.pid)),
  );
  const alone = (pid: number, at: number) => processProbe(pid, at, ps);
  const procs = processesOf([...pids], now, ps);
  if (!procs) {
    warn(`sessions: one ps for ${pids.size} pids failed: each probed alone`);
    return alone;
  }
  return (pid, at) => {
    if (!pids.has(Number(pid))) return alone(pid, at);
    const proc = procs.get(Number(pid));
    return proc ? { state: "running", proc } : { state: "gone" };
  };
}

/** The name claude's processes show (the host layer's). */
export const claudeName = () => hostClaudeName();

/** The records' folder of the checkout whose main worktree is MAIN. */
export const sessionsDirOf = (main: string): string => join(main, ".loops", ".sessions");

export const defaultDir = (): string => {
  if (process.env.RISA_SESSIONS_DIR) return process.env.RISA_SESSIONS_DIR;
  if (process.env.RISA_MAIN) return sessionsDirOf(process.env.RISA_MAIN);
  const here = dirname(fileURLToPath(import.meta.url));
  const first = execFileSync("git", ["-C", here, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");
  return sessionsDirOf(first);
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The rule a record's name follows, in words (isSessionName). */
export const SESSION_NAME_RULE = "a letter or digit, then letters, digits, '.', '_' or '-'";
/** Whether NAME can name a record (NAME's rule). */
export const isSessionName = (name: unknown): name is string => typeof name === "string" && NAME.test(name);
const fileOf = (dir: string, name: string) => {
  if (!NAME.test(name)) throw new Error(`not a session name: ${name}`);
  return join(dir, `${name}.json`);
};

/**
 * NAME's record, null only when its file is absent; a read or parse that fails throws, so a
 * caller can tell a gone record from one it couldn't read (RISA-2788). readRecord reads both as null.
 */
export function readRecordStrict(dir: string, name: string): SessionRecord | null {
  const f = fileOf(dir, name);
  if (!existsSync(f)) return null;
  return JSON.parse(readFileSync(f, "utf8"));
}

/** readRecordStrict with an unreadable record read as null; a bad NAME still throws. */
export function readRecord(dir: string, name: string): SessionRecord | null {
  fileOf(dir, name);
  try {
    return readRecordStrict(dir, name);
  } catch (e) {
    const err = e as NodeJS.ErrnoException | undefined;
    if (err?.code !== "ENOENT") console.error(`sessions: reading ${name}'s record failed: ${err?.message}`);
    return null;
  }
}

/**
 * The start claim (RISA-1961): `<name>.pending` beside the record, {pid, started}, written by
 * session.sh's wrapper as it begins and dropped once its claude's record is written (just
 * before the exec). Between the two the wrapper may stall for minutes (2026-12-03: ~8), and
 * the record alone shows no session: the claim is what tells the opener, its tab retry and the
 * keep-alive that one is starting, and a second wrapper for the name exits on it.
 */
const pendingFileOf = (dir: string, name: string) => {
  if (!NAME.test(name)) throw new Error(`not a session name: ${name}`);
  return join(dir, `${name}.pending`);
};

/** NAME's claim as written, or null. */
export function readPending(dir: string, name: string): { pid: number; started: string } | null {
  try {
    const c = JSON.parse(readFileSync(pendingFileOf(dir, name), "utf8"));
    return Number.isInteger(c?.pid) && typeof c?.started === "string" ? c : null;
  } catch (e) {
    const err = e as NodeJS.ErrnoException | undefined;
    if (err?.code !== "ENOENT")
      console.error(`sessions: reading ${name}'s start claim failed: ${err?.message}`);
    return null;
  }
}

/** The pid of a live wrapper still starting NAME (its claim's pid, started when the claim says), or null. */
export function pendingPid(
  dir: string,
  name: string,
  procOf: (pid: number, now: number) => Proc | null = processOf,
  now = Date.now(),
): number | null {
  const c = readPending(dir, name);
  return c && isLive({ pid: c.pid, started: c.started }, procOf(c.pid, now), now) ? c.pid : null;
}

/**
 * Whether RECORD (NAME's, in DIR) is marked rotating within ROTATING_GRACE_MS: its rotatingAt,
 * else the file's mtime (a marking from before writeRecord stamped it); neither read: just now.
 */
export function rotatingNow(
  dir: string,
  name: string,
  record: SessionRecord | null | undefined,
  now = Date.now(),
): boolean {
  if (!record?.rotating) return false;
  let at = Date.parse(record.rotatingAt ?? "");
  if (Number.isNaN(at))
    try {
      at = statSync(fileOf(dir, name)).mtimeMs;
    } catch {
      return true; // fallback: the record went since its read
    }
  return now - at < ROTATING_GRACE_MS;
}

/** Which session RECORD names, the same one across a daemon restart (which changes its pid). */
export const sessionIdOf = (record: Record<string, any> | null | undefined): string =>
  String(record?.bgId ?? record?.sessionId ?? record?.pid ?? "");

/**
 * What holds NAME now, in words, so that a start of it must start nothing (RISA-3511), or null:
 * a rotation under way (rotatingNow; not asked for the ROTATION's own start), a live session
 * (one that can't be read counts as live), or a wrapper other than PID still starting one.
 */
export function startHolder(
  dir: string,
  name: string,
  { rotation = false, pid }: { rotation?: boolean; pid?: number } = {},
): string | null {
  const record = readRecord(dir, name);
  if (!rotation && rotatingNow(dir, name, record))
    return `${name} is being rotated (${record?.rotatingAt ? `since ${record.rotatingAt}, ` : ""}session ${sessionIdOf(record)}): its fresh session takes over`;
  if (recordLive(record))
    return `${name} is already live (session ${sessionIdOf(record)}, pid ${record?.pid}, started ${record?.started})`;
  const starting = pendingPid(dir, name);
  return starting !== null && starting !== pid ? `${name} is already starting (pid ${starting})` : null;
}

/**
 * Claims NAME's start for wrapper PID: {ok: true}, or {held: pid} when another live wrapper
 * holds the claim, or when NAME's record is live with a session started since PID began (both
 * wrappers stalled before the claim, and the other got through first). A dead claim is taken over.
 * ALONE (RISA-3511) also refuses while NAME has any other holder (startHolder, its words as
 * `why`), whenever it started: `rotation` is the rotation's own start, `start` any other.
 * BEGUN (RISA-1973) is PID's begin in ms as the wrapper read it itself (session.sh's start_t0),
 * used in place of ps's second-precision start when given.
 */
export function claimPending(
  dir: string,
  name: string,
  pid: number,
  procOf: (pid: number, now: number) => Proc | null = processOf,
  now = Date.now(),
  alone: "start" | "rotation" | undefined = undefined,
  begun: number | undefined = undefined,
): { ok: true } | { held: number; why?: string } {
  const refusal = liveDirRefusal(dir);
  if (refusal) throw new Error(refusal);
  mkdirSync(dir, { recursive: true });
  const own = begun === undefined ? procOf(pid, now) : null;
  const startedMs = begun ?? (own ? own.startedMs : now);
  const got = takeClaim(dir, name, pid, startedMs, procOf, now);
  if ("held" in got) return got;
  const why = alone ? startHolder(dir, name, { rotation: alone === "rotation", pid }) : null;
  if (why) {
    releasePending(dir, name, pid);
    return { held: readRecord(dir, name)?.pid ?? 0, why };
  }
  // Checked with the claim held: a wrapper that ran ahead writes its record before it drops its
  // claim, so once this one holds the claim, a session that started meanwhile is on record.
  const r = readRecord(dir, name);
  // With BEGUN, startedMs is PID's begin to the ms, and session.sh writes the record's `started`
  // to the ms (RISA-1973): a record later than it began after PID, even under a second apart.
  // Without it (a start by hand, other callers), ps gives PID's start to the second, rounded late
  // (startedMs is never before it), and a record's `started` may be cut to the second (never
  // after it): a record later than startedMs surely began after PID, and a session already
  // running when PID began never reads so, but two begun under about 2 s apart can both pass.
  if (
    r?.pid &&
    r.pid !== pid &&
    isLive(r, procOf(r.pid, now), now) &&
    Date.parse(r.started ?? "") > startedMs
  ) {
    releasePending(dir, name, pid);
    return { held: r.pid };
  }
  return got;
}

/**
 * Drops GUARD when it still holds TEXT (the claim judged dead; a fresh guard names another, live
 * wrapper): moved aside first (atomic), so of two wrappers dropping one dead guard only one gets
 * it; a fresh guard taken aside by mistake (another wrapper dropped the dead one and took a new
 * one in between) is linked back.
 */
function dropStaleGuard(guard: string, text: string, pid: number): void {
  const aside = `${guard}.${pid}.stale`;
  try {
    renameSync(guard, aside);
  } catch {
    // fallback: gone: another wrapper dropped it
    return;
  }
  try {
    if (readFileSync(aside, "utf8") !== text) linkSync(aside, guard);
  } catch {
    // fallback: a newer guard is in place already
  } finally {
    unlinkSync(aside);
  }
}

/**
 * Creates FILE holding BODY whole, or throws EEXIST when it exists: written to a temp file and
 * linked into place, so a reader never sees it empty and takes it for a dead claim.
 */
function createWhole(file: string, body: string, pid: number): void {
  const tmp = `${file}.${pid}.new`;
  writeFileSync(tmp, body);
  try {
    linkSync(tmp, file);
  } finally {
    unlinkSync(tmp);
  }
}

/**
 * Takes NAME's claim file for PID (claimPending's): {ok: true}, or {held: pid} for another live
 * wrapper's.
 */
function takeClaim(
  dir: string,
  name: string,
  pid: number,
  startedMs: number,
  procOf: (pid: number, now: number) => Proc | null,
  now: number,
): { ok: true } | { held: number } {
  const f = pendingFileOf(dir, name);
  const body = `${JSON.stringify({ pid, started: new Date(startedMs).toISOString() })}\n`;
  // A dead claim is replaced only under a guard (`<name>.pending.takeover`, made atomically):
  // of two wrappers that both found it dead, the guard's holder re-reads and replaces it, and
  // the other waits and reads the new claim, so neither deletes a claim the other just wrote.
  const guard = `${f}.takeover`;
  for (let tries = 0; tries < 100; tries++) {
    try {
      createWhole(f, body, pid);
      return { ok: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const other = pendingPid(dir, name, procOf, now);
    if (other === pid) return { ok: true };
    if (other !== null) return { held: other };
    let guarded = false;
    try {
      createWhole(guard, body, pid);
      guarded = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if (guarded) {
      try {
        const again = pendingPid(dir, name, procOf, now);
        if (again !== null && again !== pid) return { held: again };
        const tmp = `${f}.${pid}.tmp`;
        writeFileSync(tmp, body);
        renameSync(tmp, f);
        return { ok: true };
      } finally {
        unlinkSync(guard);
      }
    }
    // Another wrapper holds the guard: wait for its claim. A guard whose holder is gone is dropped.
    let holder: { pid: number; started: string } | null = null;
    let text = "";
    try {
      text = readFileSync(guard, "utf8");
      holder = JSON.parse(text);
    } catch {
      // fallback: gone, or not yet written
    }
    if (holder && !isLive({ pid: holder.pid, started: holder.started }, procOf(holder.pid, now), now))
      dropStaleGuard(guard, text, pid);
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  const other = pendingPid(dir, name, procOf, now);
  if (other !== null && other !== pid) return { held: other };
  throw new Error(`couldn't take ${name}'s start claim: ${guard} stays held`);
}

/** Drops NAME's claim while PID holds it; true when it did. */
export function releasePending(dir: string, name: string, pid: number): boolean {
  if (readPending(dir, name)?.pid !== pid) return false;
  try {
    unlinkSync(pendingFileOf(dir, name));
    return true;
  } catch (e) {
    const err = e as NodeJS.ErrnoException | undefined;
    if (err?.code !== "ENOENT")
      console.error(`sessions: dropping ${name}'s start claim failed: ${err?.message}`);
    return false;
  }
}

/** Every record in DIR, by name: one pass, whose records share one daemon read (freshSince). */
export function readRecords(dir: string): { name: string; record: SessionRecord }[] {
  if (!existsSync(dir)) return [];
  const found: { name: string; record: SessionRecord }[] = readdirSync(dir)
    .filter((f: string) => f.endsWith(".json"))
    .sort()
    .map((f: string) => ({ name: f.slice(0, -5), record: readRecord(dir, f.slice(0, -5)) }))
    .filter((r: { name: string; record: SessionRecord | null }) => r.record !== null);
  const at = Date.now();
  for (const { record } of found) if (record && typeof record === "object") passOf.set(record, at);
  return found;
}

/** The fields a set's key=value words give (pid, exit: numbers; auto, managed, builder, plain, rotating: booleans; key=: removed). */
export function parseFields(words: string[]): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const w of words) {
    const i = w.indexOf("=");
    if (i < 1) throw new Error(`set: key=value, not ${w}`);
    const key = w.slice(0, i);
    const value = w.slice(i + 1);
    if (value === "") fields[key] = undefined;
    else if (key === "pid" || key === "exit") fields[key] = Number(value);
    else if (
      key === "auto" ||
      key === "managed" ||
      key === "plain" ||
      key === "rotating" ||
      key === "builder"
    )
      fields[key] = value === "true" || value === "1";
    else fields[key] = value;
  }
  return fields;
}

/** P's real path, through its nearest existing ancestor when P doesn't exist yet. */
const realish = (p: string): string => {
  const rest: string[] = [];
  let cur = resolve(p);
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    rest.unshift(basename(cur));
    cur = up;
  }
  return join(realpathSync(cur), ...rest);
};

/**
 * Why a write to DIR is refused, or null: under Vitest (ENV.VITEST), a
 * `.loops/.sessions` that isn't inside the test run's temp dir is a real checkout's. That
 * dir is RISA_TEST_TEMP (test-global-setup.mjs), which a session's claude keeps when
 * session.sh moves its TMPDIR (RISA-2522), else the OS temp dir.
 */
export function liveDirRefusal(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  tmp: string = env.RISA_TEST_TEMP || tmpdir(),
): string | null {
  if (!env.VITEST) return null;
  const real = realish(dir);
  if (!real.endsWith(`${sep}.loops${sep}.sessions`)) return null;
  const t = realish(tmp);
  if (real.startsWith(t.endsWith(sep) ? t : t + sep)) return null;
  return `sessions.ts: refusing to write session records into ${real} under Vitest: a test names a records' folder in a temp dir (B-871)`;
}

/**
 * Merges FIELDS into NAME's record (undefined removes a key), written atomically.
 * A write of `rotating` stamps or removes its `rotatingAt`, so a later write never renews the grace;
 * one whose fields carry a `rotatingAt` too keeps that stamp (a live Codex reopen, headless.ts resume).
 * With `ifPid`, only while the record's pid is that pid: otherwise nothing is
 * written and it returns null (the record belongs to a newer session).
 */
export function writeRecord(
  dir: string,
  name: string,
  fields: Record<string, unknown>,
  { ifPid }: { ifPid?: number } = {},
): Record<string, unknown> | null {
  const refusal = liveDirRefusal(dir);
  if (refusal) throw new Error(refusal);
  mkdirSync(dir, { recursive: true });
  const current = readRecord(dir, name);
  if (ifPid !== undefined && current?.pid !== ifPid) return null;
  const next: Record<string, unknown> = { ...(current ?? {}), ...fields };
  if ("rotating" in fields)
    next.rotatingAt = fields.rotating ? fields.rotatingAt || new Date().toISOString() : undefined;
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  const f = fileOf(dir, name);
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, f);
  return next;
}

/**
 * NAME's record in DIR with the pid and start liveState found, or null when it isn't live: a
 * headless session the daemon moved runs under its row's pid, never the record's stale one
 * (rotate kills the pid this gives).
 */
export function liveRecord(dir: string, name: string): SessionRecord | null {
  const r = readRecord(dir, name);
  const s = liveState(r);
  return r && s.state === "live" ? { ...r, pid: s.pid, started: new Date(s.startedMs).toISOString() } : null;
}

/**
 * The live record in DIR of the calling shell's ancestor claude, or why there is none. With no
 * live one it takes the record of a session the daemon resumed under a new pid, by its session
 * id (RISA-4166), else adopts one reopened by hand after its record ended (adoptRecord): that
 * record is given the claude's pid, said on stderr.
 */
export function callerRecord(
  dir: string,
): { name: string; record: SessionRecord; pid: number } | { refuse: string } {
  const p = ancestorClaude(process.pid, processTable(), claudeName(), { background: true });
  if (!p) return { refuse: "this shell isn't under a claude process" };
  const proc = processOf(p);
  const records = readRecords(dir);
  const hit = records.find(({ record }) => record?.pid === p && isLive(record, proc));
  if (hit) return { ...hit, pid: p };
  const id = claudeSessionId(processTable().get(p)?.args ?? "", process.env);
  const resumed = resumedRecord(p, id, records, pidLive);
  const a = "none" in resumed ? adoptRecord(p, records, { cwd: cwdOf(p), live: pidLive }) : resumed;
  const none = `its claude (pid ${p}) has no live session record`;
  if ("refuse" in a) return { refuse: `${none}; ${a.refuse}` };
  if (!("name" in a)) return { refuse: none };
  const record = writeRecord(dir, a.name, takenBy(p, proc?.startedMs)) as SessionRecord;
  console.error(`caller: adopted ${a.name}'s record for its claude (pid ${p})`);
  return { name: a.name, record, pid: p };
}

if (isMain(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  const fail: (msg: string, code?: number) => never = ((msg: string, code = 1) => {
    if (msg) console.error(msg);
    process.exit(code);
  }) as (msg: string, code?: number) => never;
  try {
    const dir = defaultDir();
    const ancestor = (from: number) => ancestorClaude(from, processTable(), claudeName());
    switch (cmd) {
      case "set": {
        const [name, ...rest] = args;
        if (!name) fail("usage: sessions.ts set <name> [--if-pid <pid>] [--release <pid>] key=value…", 2);
        let ifPid;
        if (rest[0] === "--if-pid") {
          ifPid = Number(rest[1]);
          if (!Number.isInteger(ifPid) || ifPid <= 0) fail("set: --if-pid <pid>", 2);
          rest.splice(0, 2);
        }
        let claimPid;
        if (rest[0] === "--release") {
          claimPid = Number(rest[1]);
          if (!Number.isInteger(claimPid) || claimPid <= 0) fail("set: --release <pid>", 2);
          rest.splice(0, 2);
        }
        if (!writeRecord(dir, name, parseFields(rest), { ifPid })) {
          const pid = readRecord(dir, name)?.pid;
          fail(`set: ${name}'s record is pid ${pid ?? "none"}, not ${ifPid}; left as it is`, 3);
        }
        // The start claim goes once the record is written, never before (session.sh, RISA-3588);
        // a claim that won't go is one line and the wrapper's EXIT trap's to retry, never the
        // record's failure.
        if (claimPid !== undefined)
          try {
            releasePending(dir, name, claimPid);
          } catch (e) {
            console.error(
              `set: ${name}'s start claim stays for its wrapper's exit: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
        break;
      }
      case "get": {
        const r = args[0] ? readRecord(dir, args[0]) : null;
        if (!r) fail("");
        if (args[1]) console.log(String((r as Record<string, unknown>)[args[1]] ?? ""));
        else console.log(JSON.stringify(r));
        break;
      }
      case "list": {
        const rows = readRecords(dir).map(({ name, record }) => ({
          name,
          ...record,
          live: recordLive(record),
        }));
        if (args.includes("--json")) console.log(JSON.stringify(rows));
        else
          for (const r of rows)
            console.log(`${r.name}\t${r.live ? "live" : "ended"}\t${r.pid ?? ""}\t${r.started ?? ""}`);
        break;
      }
      case "live": {
        const r = args[0] ? liveRecord(dir, args[0]) : null;
        if (!r) fail("");
        console.log(r.pid);
        break;
      }
      case "mark-dead": {
        const r = args[0] ? readRecord(dir, args[0]) : null;
        if (r && r.pid && !r.ended && liveState(r).state === "dead")
          writeRecord(dir, args[0], { ended: new Date().toISOString() }, { ifPid: r.pid });
        break;
      }
      case "ancestor": {
        const p = ancestor(args[0] ? Number(args[0]) : process.pid);
        if (!p) fail("");
        console.log(p);
        break;
      }
      case "self": {
        const r = args[0] ? liveRecord(dir, args[0]) : null;
        if (args[0] && args[1] === "--named") {
          // rotate <topic>'s target: never another recorded session's claude (namedTarget).
          const t = namedTarget(args[0], {
            recordPid: r?.pid ?? null,
            ancestor: r ? null : ancestor(process.pid),
            records: r ? [] : readRecords(dir),
            live: (x) => recordLive(x),
          });
          if ("refuse" in t) fail(t.refuse, 3);
          else if ("none" in t) fail("");
          else console.log(`${t.pid} ${t.how}`);
        } else if (r) console.log(`${r.pid} record`);
        else {
          const p = ancestor(process.pid);
          if (!p) fail("");
          console.log(`${p} ancestor`);
        }
        break;
      }
      case "target": {
        const name = args[0];
        const twins = args[1] === "--twins";
        if (!name || name.startsWith("-") || args.length > (twins ? 2 : 1))
          fail("usage: sessions.ts target <name> [--twins]", 2);
        const r = readRecord(dir, name as string);
        if (!r) fail(`end: no session record ${name}`);
        const live = !!r && isLive(r, processOf(r.pid ?? 0));
        const table = processTable();
        const t = endTarget(name as string, r, {
          live,
          table,
          claude: claudeName(),
          cwdOf,
          caller: ancestorClaude(process.pid, table, claudeName()),
          twins,
        });
        if ("ended" in t) fail("", 4);
        else if ("refuse" in t) fail(`end: ${t.refuse}`);
        else if (t.how === "record") {
          console.log(`${t.pid} record`);
          for (const twin of t.twins ?? []) console.log(`${twin} twin`);
        } else {
          // The record takes the live session's pid, so its wrapper records the end.
          writeRecord(dir, name as string, takenBy(t.pid));
          console.log(`${t.pid} reopened ${r?.pid ?? "none"}`);
        }
        break;
      }
      case "caller": {
        const hit = callerRecord(dir);
        if ("refuse" in hit) fail(hit.refuse);
        else
          console.log([hit.name, hit.record.kind || "unknown", hit.pid, hit.record.topic ?? ""].join("\t"));
        break;
      }
      case "claim":
      case "release": {
        const [name, p, ...flags] = args;
        const pid = Number(p);
        if (!name || !Number.isInteger(pid) || pid <= 0) fail(`usage: sessions.ts ${cmd} <name> <pid>`, 2);
        let alone: "start" | "rotation" | undefined;
        let begun: number | undefined;
        const claimUsage = "usage: sessions.ts claim <name> <pid> [--alone start|rotation] [--begun <ms>]";
        for (let i = 0; i < flags.length; i += 2) {
          const [flag, value] = [flags[i], flags[i + 1]];
          if (flag === "--alone" && (value === "start" || value === "rotation")) alone = value;
          else if (flag === "--begun" && /^\d+$/.test(value ?? "")) begun = Number(value);
          else fail(claimUsage, 2);
        }
        if (cmd === "release") releasePending(dir, name, pid);
        else {
          const c = claimPending(dir, name, pid, processOf, Date.now(), alone, begun);
          if ("held" in c)
            fail(alone ? (c.why ?? `${name} is already starting (pid ${c.held})`) : String(c.held), 3);
        }
        break;
      }
      case "pending": {
        const pid = args[0] ? pendingPid(dir, args[0]) : null;
        if (!pid) fail("");
        console.log(pid);
        break;
      }
      default:
        fail("usage: sessions.ts set|get|list|live|ancestor|self|target|caller|claim|release|pending …", 2);
    }
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}
