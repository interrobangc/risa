// What a sign-off finds open, judged from facts (bye.ts gathers them, commands/bye-front.ts hands in the
// other areas'): the verdict, the lines it prints, and which of a session's processes is a job of its own.
import { basename } from "node:path";
import { toolCmd } from "../config/config.ts";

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
 * (sessions/tend.ts, commands/ask-front.ts; either word order), the session's long-running listener and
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

/** A lease as a sign-off judges it. */
export type Lease = {
  kind: string;
  path: string;
  worktree: string;
  label: string;
  pid: number | null;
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
        detail: `${l.worktree}: ${l.label || "?"} (pid ${l.pid})`,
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

/**
 * Whether a prd session's plan is unsaved, by ASK (its topic, its worktree). Never asked for another role,
 * nor without a topic and worktree.
 */
export const planUnsavedOf = (
  role: string,
  topic: string,
  dir: string | null,
  ask: (topic: string, dir: string) => boolean,
): boolean => role === "prd" && topic !== "" && dir !== null && ask(topic, dir);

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
