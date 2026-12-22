// `bye`: the hand-over check a session runs when the user says just
// "bye". It works out the calling session's role, gathers what that role may
// leave open, and either closes the session or lists each open thing.
//
//   node bye.ts [--dry-run] [--json] [--handed <path-or-branch>]... [--hand-off]
//
// The role: a slice/ branch is a loop (a subagent, whatever claude it runs
// under); else the record of the shell's ancestor claude, by its pid or, restarted under
// a new one, its session id (RISA-4608: a real close puts the pid right first) (prd, plan,
// backlog, inbox, hotfix, recovery); else the branch (prd/, plan/, hotfix/);
// else an unrecorded session. A shell left in a worktree `rm` removed (RISA-1200:
// lib.sh moves the command to the nearest folder still there and names the gone
// one in RISA_GONE_CWD) reads the role the same way, the gone folder's name
// standing in for its branch: <topic>-<n> a slice (when that slice branch is
// there), plan-<t>, hotfix-<t>, else the prd <name>.
//
// Open things (each blocks the close):
//   - uncommitted work in the role's worktree (the backlog session: the backlog
//     files in the main checkout; never the user's other edits there);
//   - commits on no remote and not in the trunk (prd, plan, hotfix);
//   - the role's worktrees and unmerged branches still out (prd: the PRD and
//     its slices; plan; hotfix). A prd session whose own worktree is gone reads
//     its branch past its last landing (landing/landed.ts tailOf) and its registry
//     row instead: a branch with nothing past the landing but its own plan
//     counts as landed; Markdown past it is open (rm lands it), code is open,
//     and a landed branch whose row isn't done (nor standing) is open;
//   - a stack still up or a dev server running (a slice or hotfix worktree;
//     a running server in any role's worktree);
//   - a lease whose holder is still running (a check, a browser run): the
//     worktree's, or one under the session's claude;
//   - background jobs: shells the session's claude started that are still
//     running (not this command's own, nor its context hook's: context-link.sh,
//     context.ts (an older release's context.mjs), which restart under a new pid
//     on each tool call; nor the
//     harness's own git wrapper: its helpers and fsmonitor daemon; nor the
//     session's own watcher, `risa tend --watch` or `risa asks --watch`, its
//     long-running listener rather than unfinished work);
//   - questions it filed that still await an answer;
//   - a prd session's plan unsaved: a store topic whose pulled copy in its worktree
//     `backlog plans status` reads as `unsaved:` (a plan in the repo is the dirty
//     check's); open even with the worktree handed off. A slice still working is
//     already open as its worktree still out.
// A worktree or branch the user chose to hand off (--handed, repeatable: a path,
// a worktree folder's name or a branch) is kept in the session's record
// (handedOff), so later runs leave it out of the open list too; the clean line
// still names it as handed off (RISA-1507). The role's own worktree handed off the
// same way leaves out its unpushed commits, never its uncommitted work, stack or
// server (RISA-1634).
// Notices for its topic from other sessions are listed to read, never blocking
// (not for a slice: its orchestrator reads them).
//
// Clean: it prints the hand-off line, releases the leases the session itself
// holds (its claude's pid, or a holder that is gone), marks its record `bye`
// (the keep-alive reads that end as clean) and ends the session through
// end-session.sh. A loop is never ended: it sends its hand-off message.
// Not clean: it lists each open thing with how to clear it, closes nothing and
// --hand-off (the coordinator only, RISA-4340) opens its fresh successor as rotate does: clean, a
// detached opener (startSuccessor: open-session.sh coordinator in the main checkout, its output in
// <sessions>/coordinator.hand-off.log) waits for the session's pid to go, then opens the
// coordinator fresh; another role is refused (it rotates with `rotate --self`).
// exits 3; the session asks the user about each (finish, hand off with
// --handed, drop) and runs it again. It never discards work: it removes no file, worktree, branch
// or ask. --dry-run only reports; --json prints the facts and the verdict.
//
// Env: TRUNK (dev), RISA_SESSIONS_DIR, RISA_ASKS_DIR,
// RISA_NOTICES_DIR, RISA_LEASE_ROOT (default the main checkout's
// .loops/…), RISA_CLAUDE_BIN (tests).
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { awaitsAnswer, fromHere, listAsks } from "../asks/asks.ts";
import { thisMachine } from "../store/live-backend.ts";
import { listNotices } from "../asks/notices.ts";
import { processTable } from "../shared/processes.ts";
import {
  ancestorClaude,
  claudeName,
  defaultDir,
  readRecords,
  recordOfClaude,
  takenBy,
  writeRecord,
} from "./sessions.ts";
import { branchKinds, loadConfig, toolCmd } from "../config/config.ts";

/**
 * A shell running the session's context hook: one naming Risa's hook scripts
 * (loops/context-settings.json: context-link.sh, context.ts; an older release's context.mjs,
 * still running in a session started on it), or one whose command opens with the settings'
 * guard on RISA_CONTEXT_HOOK, whatever it runs after it (an older release's
 * `node "$RISA_CONTEXT_HOOK" hook`, usage.mjs; RISA-1514).
 */
const CONTEXT_HOOK =
  /(?:^|[\s/"'])(?:context-link\.sh|context\.(?:mjs|ts))(?=$|[\s"'])|\s-c\s+\[ -n "?\$\{?RISA_CONTEXT_HOOK\}?"? \] &&/;

/**
 * A shell running the Claude Code harness's own git: its wrapper (`sh -c 'exec 3<&0; "$@" &
 * watcher=$!; … kill $stopper' sh git …`) around git, its for-each-ref helpers (RISA-3283) and
 * its fsmonitor daemon, which bye's own git calls restart (RISA-3245). The wrapper around
 * anything but git still counts as a job.
 */
const HARNESS_GIT =
  /\s-c\s+exec 3<&0;\s*"\$@" & watcher=\$!;.*\bkill \$stopper\s+\S+\s+(?:\S*\/)?git(?:\s|$)/;

/** The risa call that is a shell's whole command, up to its words (SESSION_WATCHER). */
const RISA_CALL = String.raw`(?:\s-c\s+|&&\s+eval\s+')(?:cd\s+[^\s;&|<>']+\s+&&\s+)?(?:[^\s;&|<>']*\/)?risa`;
/** What may follow it: redirects, then `&` or `& disown`. */
const CALL_END = String.raw`(?:\s+\d?>>?\s*[^\s;&|<>']+|\s+2>&1)*(?:\s*&(?:\s*disown)?)?\s*(?:$|')`;

/** A shell running the session's one wait, `risa wait any` (sessions/wait-any.ts): its listener, as below. */
const ONE_WAIT = new RegExp(String.raw`${RISA_CALL}\s+wait\s+any(?:\s+--timeout\s+[^\s;&|<>']+)?${CALL_END}`);

/**
 * A shell running the session's own watcher, `risa tend --watch` or `risa asks --watch`
 * (sessions/tend.ts, asks/ask.ts; either word order), the session's long-running listener and
 * not unfinished work (RISA-1768). The risa call (`risa`, or a path ending `/risa`) is the
 * shell's whole command: the `-c` text, or the harness's `eval '…'`, after at most a `cd DIR &&`,
 * ending in optional redirects and `&` or `& disown`. A chain (`sleep 30; risa tend --watch`),
 * another subcommand or another program's `--watch` still counts as a job.
 */
const SESSION_WATCHER = new RegExp(
  RISA_CALL +
    String.raw`(?=(?:\s+--?[\w-]+)*\s+(?:tend|asks)(?=[\s&']|$))` +
    String.raw`(?=(?:\s+(?:tend|asks|--?[\w-]+))*?\s+--watch(?=[\s&']|$))` +
    String.raw`(?:\s+(?:tend|asks|--?[\w-]+))+` +
    CALL_END,
);

/** Exit code when something is open. */
export const OPEN = 3;

type Lease = {
  kind: string;
  n: string;
  path: string;
  worktree: string;
  check: string;
  pid: number;
  alive: boolean;
};
export type Facts = {
  role: string;
  name: string;
  topic: string;
  sessionPid: number | null;
  recorded: boolean;
  /** The record is this session's by its session id but names its pid before a restart (RISA-4608). */
  stale?: boolean;
  worktree: {
    path: string;
    branch: string;
    dirty: string[];
    unpushed: number;
    stack: boolean;
    server: boolean;
  } | null;
  left: { worktrees: string[]; branches: string[] };
  handed?: string[];
  landing?: { branch: string; kind: string; commits: number; row: "done" | "open" | "none" } | null;
  planUnsaved?: boolean;
  leases: Lease[];
  jobs: { pid: number; args: string }[];
  asks: { id: string; text: string }[];
  notices: { id: string; session: string | null; text: string }[];
};

/** "3 files", "1 commit". */
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const short = (s: string, max = 90) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * Pure: what is open, what a clean close releases, and what to read.
 */
export function byeVerdict(f: Facts) {
  const open: { what: string; detail: string; clear: string }[] = [];
  // Handed off (the record's handedOff): a worktree by path or folder name, a branch by name.
  const given = new Set(f.handed ?? []);
  const handed: string[] = [];
  const worktreesOut = f.left.worktrees.filter((t) => {
    if (!given.has(t) && !given.has(basename(t))) return true;
    handed.push(t);
    return false;
  });
  const branchesOut = f.left.branches.filter((b) => {
    if (!given.has(b)) return true;
    handed.push(b);
    return false;
  });
  const w = f.worktree;
  // The role's own worktree handed off (by path, folder name or branch): its commits go on
  // without this session, so they aren't open; uncommitted files, a stack and a server
  // still are (RISA-1634).
  const ownHanded = w
    ? ([w.branch, w.path].find((k) => k && given.has(k)) ??
      (given.has(basename(w.path)) ? w.path : undefined))
    : undefined;
  if (ownHanded && !handed.includes(ownHanded)) handed.push(ownHanded);
  if (w) {
    if (w.dirty.length)
      open.push({
        what: "uncommitted work",
        detail: `${count(w.dirty.length, "file")} in ${w.path} (${short(w.dirty.slice(0, 3).join(", "), 60)}${w.dirty.length > 3 ? ", …" : ""})`,
        clear: "commit it, or drop it on the user's word",
      });
    if (w.unpushed && !ownHanded)
      open.push({
        what: "unpushed commits",
        detail: `${count(w.unpushed, "commit")} on ${w.branch} on no remote and not in the trunk`,
        clear: `push or land them (${toolCmd.prd} pr / land), or hand them off`,
      });
    if (w.stack) open.push({ what: "a stack still up", detail: w.path, clear: `${toolCmd.prd} stack down` });
    if (w.server)
      open.push({ what: "a dev server running", detail: w.path, clear: `${toolCmd.prd} serve --stop` });
  }
  // Like uncommitted work, an unsaved plan stays open with the worktree handed off.
  if (f.planUnsaved)
    open.push({
      what: "the plan unsaved",
      detail: `${f.topic}'s pulled plan in ${w?.path ?? "its worktree"} differs from the store's`,
      clear: `${toolCmd.backlog} plans save ${f.topic}`,
    });
  for (const t of worktreesOut)
    open.push({
      what: "a worktree still out",
      detail: t,
      clear: `finish and land it, then ${toolCmd.prd} rm`,
    });
  for (const b of branchesOut)
    open.push({ what: "a branch not merged into the trunk", detail: b, clear: "land it, or hand it off" });
  let l = f.landing;
  if (l && given.has(l.branch)) {
    if (!handed.includes(l.branch)) handed.push(l.branch);
    l = null;
  }
  if (l && l.kind === "docs")
    open.push({
      what: "Markdown past its last landing",
      detail: `${count(l.commits, "commit")} on ${l.branch}`,
      clear: `from the main checkout: ${toolCmd.prd} start ${f.topic} && ${toolCmd.prd} rm ${f.topic} (rm lands a docs tail)`,
    });
  else if (l && (l.kind === "code" || l.kind === "unlanded"))
    open.push({
      what: "a branch not merged into the trunk",
      detail: `${l.branch} (${count(l.commits, "commit")} ${l.kind === "code" ? "past its last landing, not Markdown only" : "never landed"})`,
      clear: `land it (${toolCmd.prd} land ${f.topic}), or hand it off`,
    });
  else if (l && l.row === "open")
    open.push({
      what: "a landed PRD whose row isn't done",
      detail: `${f.topic} in the PRD registry`,
      clear: `mark it done (${toolCmd.backlog} prd set ${f.topic} flags=done) once nothing is left, or hand it off`,
    });
  const release = [];
  for (const l of f.leases) {
    if (l.alive && l.pid !== f.sessionPid)
      open.push({
        what: `a ${l.kind} lease held`,
        detail: `${l.worktree}: ${l.check || "?"} (pid ${l.pid})`,
        clear: `let it finish (${toolCmd.prd} wait ${l.kind}) or stop it`,
      });
    else release.push(l);
  }
  for (const j of f.jobs)
    open.push({
      what: "a background job running",
      detail: `pid ${j.pid}: ${short(j.args)}`,
      clear: "wait for it, or stop it",
    });
  for (const a of f.asks)
    open.push({
      what: "an open question it filed",
      detail: `${a.id}: ${short(a.text)}`,
      clear: `wait for the answer, or dismiss it (${toolCmd.prd} asks --done ${a.id})`,
    });
  const read = f.notices.map((n) => `${n.id}${n.session ? ` (${n.session})` : ""}: ${short(n.text)}`);
  return { clean: open.length === 0, open, release, read, handed };
}

/** Pure: the lines bye prints for a verdict. */
export function byeLines(f: Facts, v: ReturnType<typeof byeVerdict>, { dryRun = false } = {}) {
  const who = `${f.name} (${f.role})`;
  const lines = [];
  if (v.read.length) {
    lines.push(`Notices for ${f.topic || "this session"} to read first (none blocks):`);
    for (const r of v.read) lines.push(`  ${r}`);
  }
  if (!v.clean) {
    lines.push(`bye: ${who} has ${count(v.open.length, "open thing")}; nothing was closed:`);
    v.open.forEach((o, i) => lines.push(`  ${i + 1}. ${o.what}: ${o.detail} (${o.clear})`));
    lines.push(
      `Ask the user about each, one at a time: finish it, hand it off or drop it (only on their word); a worktree or branch handed off: ${toolCmd.prd} bye --handed <path-or-branch>. Then run ${toolCmd.prd} bye again.`,
    );
    return lines;
  }
  const released = v.release.length ? `; released ${count(v.release.length, "lease")}` : "";
  const handed = v.handed?.length ? `; handed off: ${v.handed.join(", ")}` : "";
  lines.push(
    `bye: ${who} is clean: nothing open${handed}${dryRun ? " (dry run: nothing released or ended)" : released}.`,
  );
  if (f.role === "slice")
    lines.push(
      "A slice has no session of its own to end: send your hand-off message now, and nothing after it.",
    );
  else if (!dryRun) lines.push("Hand-off: the session ends now; say nothing after this.");
  return lines;
}

// ---- gathering the facts -------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const run = (cmd: string, args: string[], cwd = process.cwd()) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return r.status === 0 ? r.stdout.trimEnd() : null; // (status lines start with a space)
};
const git = (cwd: string, ...args: string[]) => run("git", ["-C", cwd, ...args]);

function mainCheckout() {
  // The repo lib.sh found for this command (RISA_MAIN), else the one this file is in.
  if (process.env.RISA_MAIN) return process.env.RISA_MAIN;
  const first = git(here, "worktree", "list", "--porcelain")?.split("\n")[0] ?? "";
  return first.replace(/^worktree /, "");
}

/** key=value lines of a file, or {}. */
function envFile(file: string) {
  const out: Record<string, string> = {};
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
      if (m) out[m[1]] = m[2];
    }
  } catch (e) {
    // No file: nothing set.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`bye: reading ${file}: ${(e as Error).message}`);
  }
  return out;
}

/**
 * Whether pid runs as the lease's holder (lease.sh's lease_alive): with the start time it
 * recorded (pstart) and its command line string (cmd), a reused pid isn't it (RISA-1558).
 */
function holderAlive(pid: number, cmd: string, pstart: string) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  if (!cmd && !pstart) return true;
  const r = spawnSync("ps", ["-p", String(pid), "-o", "lstart=", "-o", "command="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status !== 0) return false;
  // read -r a b c d e rest: five words of lstart, then the command line as it is.
  const m = /^\s*(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/s.exec(r.stdout.trimEnd()) ?? [];
  if (pstart && m.slice(1, 6).join(" ") !== pstart) return false;
  return !cmd || (m[6] ?? "").includes(cmd);
}

/** Every lease under the root, live or not. */
function readLeases(root: string) {
  const out: Lease[] = [];
  if (!existsSync(root)) return out;
  for (const kind of readdirSync(root)) {
    if (!/^[a-z][a-z0-9-]*$/.test(kind)) continue;
    const dir = join(root, kind);
    let ns;
    try {
      ns = readdirSync(dir).filter((n: string) => /^\d+$/.test(n));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`bye: reading the ${kind} leases: ${(e as Error).message}`);
      continue;
    }
    for (const n of ns) {
      const path = join(dir, n);
      const e = envFile(join(path, "name"));
      const pid = Number(e.pid) || 0;
      out.push({
        kind,
        n,
        path,
        worktree: e.worktree ?? "",
        check: e.check ?? "",
        pid,
        alive: holderAlive(pid, e.cmd ?? "", e.pstart ?? ""),
      });
    }
  }
  return out;
}

/** The pids under root in the table (not root itself). */
function descendants(root: number, table: Map<number, { ppid: number; args: string }>) {
  const kids = new Map();
  for (const [pid, row] of table) {
    if (!kids.has(row.ppid)) kids.set(row.ppid, []);
    kids.get(row.ppid).push(pid);
  }
  const out = new Set();
  const todo = [...(kids.get(root) ?? [])];
  while (todo.length) {
    const p = todo.pop();
    if (out.has(p)) continue;
    out.add(p);
    todo.push(...(kids.get(p) ?? []));
  }
  return out;
}

const SHELL = /^(?:\S*\/)?(?:bash|zsh|sh)$/;

/**
 * Background jobs: shells directly under the session's claude SESSIONPID, not in MINE (this
 * command's own chain), not running the session's context hook (RISA-1507, RISA-1514) and
 * not the harness's own git wrapper (RISA-3283, RISA-3245), nor the session's own watcher
 * (RISA-1768).
 */
export function jobsOf(
  table: Map<number, { ppid: number; args: string }>,
  sessionPid: number,
  mine: Set<number> = new Set(),
) {
  return [...table]
    .filter(
      ([pid, row]) =>
        row.ppid === sessionPid &&
        !mine.has(pid) &&
        SHELL.test(row.args.split(/\s+/)[0]) &&
        !CONTEXT_HOOK.test(row.args) &&
        !HARNESS_GIT.test(row.args) &&
        !SESSION_WATCHER.test(row.args) &&
        !ONE_WAIT.test(row.args),
    )
    .map(([pid, row]) => ({ pid, args: row.args }));
}

/**
 * Whether a prd session's plan is unsaved: `backlog plans status TOPIC --dir DIR` (STATUS runs
 * it) exits 1 with `unsaved:`. Never asked for another role, nor without a topic and worktree.
 */
export function planUnsavedOf(
  role: string,
  topic: string,
  dir: string | null,
  status: (topic: string, dir: string) => { status: number | null; stdout: string },
) {
  if (role !== "prd" || !topic || !dir) return false;
  const r = status(topic, dir);
  return r.status === 1 && /^unsaved:/m.test(r.stdout);
}

/** The files a backlog session may leave uncommitted in the main checkout. */
export const BACKLOG_FILES = ["plans/backlog.md", "plans/backlog-archive.md", "plans/inbox.md"];

/** The backlog files uncommitted in MAIN (never the user's other edits there). The dispatcher's idle close reads it too. */
export function backlogDirty(main: string) {
  return (git(main, "status", "--porcelain", "--", ...BACKLOG_FILES) ?? "")
    .split("\n")
    .filter(Boolean)
    .map((l: string) => l.slice(3));
}

/**
 * The questions session NAME filed on MACHINE (fromHere: another machine's session of the same
 * name is not this one, RISA-1798) that still await an answer. The dispatcher's idle close reads it too.
 */
export function openAsksOf(asksDir: string, name: string, machine = thisMachine()) {
  return listAsks(asksDir)
    .filter((a) => a.session === name && awaitsAnswer(a) && fromHere(a, machine))
    .map((a) => ({ id: a.id, text: a.text }));
}

/**
 * The branch a worktree folder NAME under .loops stood for, by commands/new.sh's names: for a
 * shell whose worktree is gone. A <topic>-<n> name is a slice only when that slice
 * branch is there.
 */
export function goneBranch(name: string, has: (b: string) => boolean) {
  const k = branchKinds();
  const slice = /^(.+)-(\d+)$/.exec(name);
  if (slice && has(k.branch("slice", slice[1], slice[2]))) return k.branch("slice", slice[1], slice[2]);
  if (name.startsWith("plan-")) return k.branch("plan", name.slice(5));
  if (name.startsWith("hotfix-")) return k.branch("hotfix", name.slice(7));
  return k.branch("prd", name);
}

/**
 * TOPIC's prd/ branch past its last landing and its registry row, for a prd
 * session whose worktree is gone; null with no such branch. The modules load
 * lazily: the registry's exits on a broken config, and a throwaway repo may lack them.
 */
async function landingOf(main: string, topic: string, trunk: string): Promise<Facts["landing"]> {
  const branch = branchKinds().branch("prd", topic);
  if (!git(main, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) return null;
  let kind: string;
  let commits: number;
  try {
    const { tailOf } = await import("../landing/landed.ts");
    ({ kind, commits } = tailOf(main, branch, trunk, topic));
  } catch {
    commits = Number(git(main, "rev-list", "--count", `${trunk}..${branch}`) ?? 0);
    kind = commits ? "unlanded" : "merged";
  }
  let row: "done" | "open" | "none" = "none";
  try {
    const { parseRegistry } = await import("../../backlog/registry.ts");
    const { archivedRowsOf } = await import("../../backlog/registry-checks.ts");
    const { backlogText, archiveText } = await import("../../backlog/backlog-home.ts");
    const config = loadConfig().config;
    const text = backlogText(config, main, { fetch: false });
    const reg = text === null ? null : parseRegistry(text);
    const rows = [
      ...(reg?.format === "new" ? reg.rows : []),
      ...archivedRowsOf(archiveText(config, main, { fetch: false }) ?? ""),
    ];
    const r = rows.find((x) => x.topic === topic);
    if (r) row = r.flags.includes("done") || r.flags.includes("standing") ? "done" : "open";
  } catch (e) {
    console.error(`bye: reading the registry or its archive: ${(e as Error).message}`);
  }
  return { branch, kind, commits, row };
}

export async function gather({
  cwd = process.cwd(),
  env = process.env,
  handed = [] as string[],
}: { cwd?: string; env?: NodeJS.ProcessEnv; handed?: string[] } = {}): Promise<Facts> {
  const main = mainCheckout();
  const loops = join(main, ".loops");
  const trunk = env.TRUNK || "dev";
  // A shell in a removed worktree: lib.sh ran this from the nearest folder still
  // there (in the main checkout), so the gone folder's name stands in for its branch.
  const gone = env.RISA_GONE_CWD && dirname(env.RISA_GONE_CWD) === loops ? env.RISA_GONE_CWD : "";
  const top = gone ? null : git(cwd, "rev-parse", "--show-toplevel");
  const branch = gone
    ? goneBranch(basename(gone), (b) =>
        Boolean(git(main, "rev-parse", "--verify", "--quiet", `refs/heads/${b}`)),
      )
    : top
      ? (git(top, "branch", "--show-current") ?? "")
      : "";
  const table = processTable();
  const sessionPid = ancestorClaude(process.pid, table, claudeName(), { background: true });
  const sessionsDir = env.RISA_SESSIONS_DIR || join(loops, ".sessions");
  const rec = sessionPid
    ? recordOfClaude(sessionPid, readRecords(sessionsDir), { args: table.get(sessionPid)?.args ?? "", env })
    : undefined;

  let role = "session",
    name = "this shell's claude",
    topic = "";
  const slice = /^(.+)\/(\d+)$/.exec(branchKinds().nameOf(branch, "slice") ?? "");
  if (slice) [role, name, topic] = ["slice", `${slice[1]}-${slice[2]}`, slice[1]];
  else if (rec) [role, name, topic] = [rec.record.kind || "session", rec.name, rec.record.topic || ""];
  else {
    const kind = branchKinds().kindOf(branch);
    const rest = kind && kind !== "slice" ? branchKinds().nameOf(branch, kind) : "";
    if (kind && rest) [role, name, topic] = [kind, `${kind}-${rest}`, rest];
  }

  // The role's worktree: its own for slice, prd, plan and hotfix (when still there).
  const own = {
    slice: top,
    prd: join(loops, topic),
    plan: join(loops, `plan-${topic}`),
    hotfix: join(loops, `hotfix-${topic}`),
  }[role];
  // Every worktree: its path and branch.
  const listed = (git(main, "worktree", "list", "--porcelain") ?? "").split("\n\n").map((block: string) => ({
    path: /^worktree (.+)$/m.exec(block)?.[1] ?? "",
    branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? "",
  }));
  const worktrees = listed.map((w: { path: string }) => w.path).filter(Boolean);
  let worktree: Facts["worktree"] = null;
  if (own && topic && worktrees.includes(own)) {
    const wbranch = git(own, "branch", "--show-current") ?? "";
    const dirty = (git(own, "status", "--porcelain") ?? "")
      .split("\n")
      .filter(Boolean)
      .map((l: string) => l.slice(3));
    const unpushed =
      role === "slice"
        ? 0
        : Number(git(own, "rev-list", "--count", "HEAD", "--not", "--remotes", trunk) ?? 0);
    const portEnv = loadConfig().config.stack?.portEnv;
    const port = portEnv ? envFile(join(own, portEnv)).WEB_PORT : undefined;
    const server = Boolean(port && run("lsof", ["-nP", `-tiTCP:${port}`, "-sTCP:LISTEN"]));
    const stack =
      (role === "slice" || role === "hotfix") && /^\d+$/.test(envFile(join(own, ".env.loop")).SLOT ?? "");
    worktree = { path: own, branch: wbranch, dirty, unpushed, stack, server };
  } else if (role === "backlog") {
    worktree = {
      path: main,
      branch: trunk,
      dirty: backlogDirty(main),
      unpushed: 0,
      stack: false,
      server: false,
    };
  }

  // Worktrees and unmerged branches still out, beyond the role's own worktree (counted above).
  const left = { worktrees: [] as string[], branches: [] as string[] };
  const patterns = {
    prd: [
      new RegExp(`^${escape(topic)}(?:-\\d+)?$`),
      [branchKinds().branch("prd", topic), branchKinds().branch("slice", topic, "*")],
    ],
    plan: [new RegExp(`^plan-${escape(topic)}$`), [branchKinds().branch("plan", topic)]],
    hotfix: [new RegExp(`^hotfix-${escape(topic)}$`), [branchKinds().branch("hotfix", topic)]],
  }[role];
  if (patterns && topic) {
    const [re, refs] = patterns as [RegExp, string[]];
    left.worktrees = worktrees.filter((p: string) => dirname(p) === loops && re.test(basename(p)));
    // A branch checked out in one of them is counted with its worktree.
    const out = new Set(
      listed
        .filter((w: { path: string; branch: string }) => left.worktrees.includes(w.path))
        .map((w: { branch: string }) => w.branch),
    );
    left.branches = (
      git(main, "branch", "--format=%(refname:short)", "--no-merged", trunk, "--list", ...refs) ?? ""
    )
      .split("\n")
      .filter((b: string) => b && !out.has(b));
  }
  // A store topic's plan unsaved in the prd session's own worktree (best effort: no store, no answer).
  const planUnsaved = planUnsavedOf(role, topic, worktree ? (own ?? null) : null, (t, dir) =>
    spawnSync(
      process.execPath,
      [join(here, "../../backlog/backlog.mjs"), "plans", "status", t, "--dir", dir],
      {
        cwd: main,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ),
  );
  // A prd session's own worktree gone: its branch is read past its last landing, with its row.
  let landing: Facts["landing"] = null;
  if (role === "prd" && topic && own && !worktrees.includes(own)) {
    landing = await landingOf(main, topic, trunk);
    if (landing) left.branches = left.branches.filter((b) => b !== landing?.branch);
  }

  // Leases: the worktree's (by name), and any held under the session's claude.
  const under = sessionPid && role !== "slice" ? descendants(sessionPid, table) : new Set();
  const wtName = own && topic ? basename(own) : null;
  const leases = readLeases(env.RISA_LEASE_ROOT || join(loops, ".lease")).filter(
    (l) =>
      (wtName && l.worktree === wtName) ||
      (role !== "slice" && l.pid && (l.pid === sessionPid || under.has(l.pid))),
  );

  // Background jobs: shells directly under the session's claude, not this command's own chain.
  const mine = new Set<number>();
  for (let p = process.pid; p && p > 1 && !mine.has(p); p = table.get(p)?.ppid ?? 0) mine.add(p);
  const jobs = sessionPid && role !== "slice" ? jobsOf(table, sessionPid, mine) : [];

  // Handed off: the record's (a slice's record is its orchestrator's: not its own), and this run's.
  const recorded = role !== "slice" && Array.isArray(rec?.record?.handedOff) ? rec.record.handedOff : [];
  const handedOff = [...new Set([...recorded.map(String), ...handed])];

  const asksDir = env.RISA_ASKS_DIR || join(loops, ".asks");
  const asks = role === "slice" || !rec ? [] : openAsksOf(asksDir, name, thisMachine(env));
  const notices =
    topic && role !== "slice"
      ? listNotices(env.RISA_NOTICES_DIR || join(loops, ".notices"))
          .filter((n) => n.topic === topic && n.session !== name)
          .map((n) => ({ id: n.id, session: n.session, text: n.text }))
      : [];

  return {
    role,
    name,
    topic,
    sessionPid,
    recorded: Boolean(rec),
    stale: rec?.stale ?? false,
    worktree,
    left,
    handed: handedOff,
    landing,
    planUnsaved,
    leases,
    jobs,
    asks,
    notices,
  };
}

/**
 * Stops the waits and `asks --watch` processes whose session process is SESSIONPID (wait-stop.ts
 * --owner), so a closed session leaves none running (RISA-4347). A failure is said, never fatal.
 */
export function stopOwnWaits(sessionPid: number, run = spawnSync): void {
  const script = join(here, "..", "asks", "wait-stop.ts");
  const r = run(process.execPath, [script, "--owner", String(sessionPid)], { stdio: "inherit" });
  if (r.status !== 0)
    console.error(`bye: stopping ${sessionPid}'s waits failed (exit ${r.status ?? r.signal}); carrying on`);
}

/** The one role bye hands off (--hand-off): the rest rotate with `rotate --self`. */
export const HANDS_OFF = "coordinator";

/**
 * Opens FACTS' successor once its session's pid has gone (bye --hand-off, RISA-4340): one
 * detached `open-session.sh coordinator` in MAIN, after up to 30 s for the pid (signal 0 only,
 * never a signal that ends it), its output in LOG. Never for another role or with no pid. SPAWN
 * stands in for node's (tests). Whether it started the opener.
 */
export function startSuccessor(
  facts: Pick<Facts, "role" | "sessionPid">,
  { main, log, spawnFn = spawn }: { main: string; log: string; spawnFn?: typeof spawn },
): boolean {
  if (facts.role !== HANDS_OFF || !facts.sessionPid) return false;
  const script =
    'for _ in $(seq 1 150); do kill -0 "$1" 2>/dev/null || break; sleep 0.2; done; exec bash "$2" coordinator';
  let fd: number | "ignore" = "ignore";
  try {
    fd = openSync(log, "a");
  } catch {
    // fallback: no log, the opener still runs
  }
  try {
    const child = spawnFn(
      "bash",
      ["-c", script, "bye-hand-off", String(facts.sessionPid), join(here, "open-session.sh")],
      { cwd: main, detached: true, stdio: ["ignore", fd, fd] },
    );
    child.unref();
    return true;
  } finally {
    if (typeof fd === "number") closeSync(fd);
  }
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const args: string[] = [];
  const handed: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const m = /^--handed(?:=(.*))?$/.exec(a);
    if (!m) args.push(a);
    else if (m[1] || (i + 1 < argv.length && !argv[i + 1].startsWith("--"))) {
      const v = m[1] || argv[++i];
      // A path that is there counts by its full path (as git lists worktrees); else as given.
      handed.push(existsSync(v) ? realpathSync(v) : v.replace(/\/+$/, ""));
    } else {
      console.error("bye: --handed takes a worktree path or a branch");
      process.exit(1);
    }
  }
  const dryRun = args.includes("--dry-run");
  const handOff = args.includes("--hand-off");
  const json = args.includes("--json");
  if (args.some((a) => a === "-h" || a === "--help")) {
    console.log(
      readFileSync(fileURLToPath(import.meta.url), "utf8")
        .split("\nimport ")[0]
        .replace(/^\/\/ ?/gm, ""),
    );
    process.exit(0);
  }
  const unknown = args.find((a) => !["--dry-run", "--json", "--hand-off"].includes(a));
  if (unknown) {
    console.error(
      `bye: unknown option ${unknown} (--dry-run, --json, --handed <path-or-branch>, --hand-off)`,
    );
    process.exit(1);
  }
  let facts!: Facts;
  try {
    facts = await gather({ handed });
  } catch (e) {
    console.error(`bye: couldn't gather the facts: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
  // The hand-off is kept in the session's record, so a later run leaves it out too.
  if (handed.length && facts.recorded && facts.role !== "slice" && !dryRun)
    try {
      writeRecord(defaultDir(), facts.name, { handedOff: facts.handed });
    } catch (e) {
      console.error(
        `bye: couldn't record the hand-off in ${facts.name}'s record: ${e instanceof Error ? e.message : e}`,
      );
    }
  if (handOff && facts.role !== HANDS_OFF) {
    console.error(
      `bye: --hand-off is the coordinator's; ${facts.name} (${facts.role}) hands off with ${toolCmd.prd} rotate --self`,
    );
    process.exit(1);
  }
  const verdict = byeVerdict(facts);
  if (json) console.log(JSON.stringify({ facts, verdict }, null, 2));
  else for (const line of byeLines(facts, verdict, { dryRun })) console.log(line);
  if (!verdict.clean) process.exit(OPEN);
  if (dryRun || json || facts.role === "slice") process.exit(0);
  for (const l of verdict.release) rmSync(l.path, { recursive: true, force: true });
  if (!facts.sessionPid && !facts.recorded) {
    console.error("bye: no session to end: this shell isn't under a claude process.");
    process.exit(1);
  }
  // The record keeps the sign-off, so the keep-alive reads this end as clean, not a quick death (RISA-1494).
  if (facts.recorded)
    try {
      writeRecord(defaultDir(), facts.name, {
        ...(facts.stale && facts.sessionPid ? takenBy(facts.sessionPid) : {}),
        bye: new Date().toISOString(),
      });
    } catch (e) {
      console.error(
        `bye: couldn't mark ${facts.name}'s record signed off: ${e instanceof Error ? e.message : e}`,
      );
    }
  // Its successor's opener first, detached: the end below takes this command with it.
  if (handOff) {
    const sessionsDir = process.env.RISA_SESSIONS_DIR || defaultDir();
    if (startSuccessor(facts, { main: mainCheckout(), log: join(sessionsDir, `${facts.name}.hand-off.log`) }))
      console.log(`A fresh ${facts.name} opens once this one has ended.`);
    else
      console.error(
        `bye: no pid to wait on, so no fresh ${facts.name} was opened: ${toolCmd.prd} open ${facts.name}`,
      );
  }
  // Its own mail waits and `asks --watch` go with it, by its exact pid (RISA-4347).
  if (facts.sessionPid) stopOwnWaits(facts.sessionPid);
  // end-session.sh prints its own line, then ends the session (and with it, this command).
  const r = spawnSync("bash", [join(here, "end-session.sh"), ...(facts.recorded ? [facts.name] : [])], {
    stdio: "inherit",
  });
  process.exit(r.status ?? 1);
}
