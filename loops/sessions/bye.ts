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
// A lead (RISA-1427) that is clean is closed first, its row on the hub removed, or it would be opened again; a hub
// that is down ends nothing.
// Clean: it prints the hand-off line, releases the leases the session itself
// holds (its claude's pid, or a holder that is gone), marks its record `bye`
// (the keep-alive reads that end as clean) and ends the session through
// end-session.sh. A loop is never ended: it sends its hand-off message.
// Not clean: it lists each open thing with how to clear it, closes nothing and
// --hand-off (the coordinator only, RISA-4340) opens its fresh successor as rotate does: clean, a
// detached opener (startSuccessor: open-session.sh coordinator in the main checkout, its output in
// <sessions>/coordinator.hand-off.log) waits for the session's pid to go, then opens the
// coordinator fresh; a turn that holds a phone message is let end first (end-session.sh --after-turn);
// another role is refused (it rotates with `rotate --self`).
// exits 3; the session asks the user about each (finish, hand off with
// --handed, drop) and runs it again. It never discards work: it removes no file, worktree, branch
// or ask. --dry-run only reports; --json prints the facts and the verdict.
//
// Env: TRUNK (dev), RISA_SESSIONS_DIR, RISA_ASKS_DIR,
// RISA_NOTICES_DIR, RISA_LEASE_ROOT (the machine's, shared/lease-root.ts;
// the others default to the main checkout's .loops/…), RISA_CLAUDE_BIN (tests).
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchKinds, loadConfig, toolCmd } from "../config/config.ts";
import { oursAbove } from "../providers/door.ts";
import { nameOf, topicOfName } from "../roles/door.ts";
import { processTable } from "../shared/processes.ts";
import { OPEN, byeLines, byeVerdict, jobsOf, planUnsavedOf } from "./bye-verdict.ts";
import type { Facts, Lease } from "./bye-verdict.ts";
import { isLead } from "./lead-name.ts";
import { recordOfClaude } from "./record-target.ts";
import { defaultDir, readRecords, takenBy, writeRecord } from "./record.ts";

type Env = NodeJS.ProcessEnv;
/** What a sign-off is handed of the other areas (commands/bye-front.ts), each asked only where its role needs it. */
export type ByeGiven<L extends Lease = Lease> = {
  /** The backlog's files uncommitted in MAIN, never the user's other edits there. */
  backlogDirty: (main: string) => string[];
  /** Whether TOPIC's pulled plan in its worktree DIR has edits its store lacks. */
  planUnsaved: (topic: string, dir: string, main: string) => boolean;
  /** BRANCH, TOPIC's in MAIN, past its last landing in TRUNK, and how the topic's row stands. */
  landing: (
    main: string,
    topic: string,
    branch: string,
    trunk: string,
  ) => Promise<Pick<NonNullable<Facts["landing"]>, "kind" | "commits" | "row">>;
  /** The leases held on this machine. */
  leases: (main: string, env: Env) => (L & { role: string; pid: number | null })[];
  /** Lets go of LEASE, this session's or a holder's that is gone: `handed` to a live taker, `kept`, or gone. */
  release: (lease: L) => string;
  /** The questions session NAME filed from this machine that still await an answer. */
  asks: (main: string, name: string, env: Env) => Facts["asks"];
  /**
   * Closes the lead of the session NAME for good, the one REQUEST opened (null: not known); whether it was still open.
   * Throws when that can't be told.
   */
  closeLead: (name: string, request: string | null, env: Env) => boolean;
  /** TOPIC's notices from other sessions than NAME. */
  notices: (main: string, topic: string, name: string, env: Env) => Facts["notices"];
};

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

/**
 * The branch a worktree folder NAME under .loops stood for, by commands/new.sh's names: for a
 * shell whose worktree is gone. A <topic>-<n> name is a slice only when that slice
 * branch is there.
 */
export function goneBranch(name: string, has: (b: string) => boolean) {
  const k = branchKinds();
  const slice = /^(.+)-(\d+)$/.exec(name);
  if (slice && has(k.branch("slice", slice[1], slice[2]))) return k.branch("slice", slice[1], slice[2]);
  for (const kind of ["plan", "hotfix"] as const) {
    const topic = topicOfName(name, kind);
    if (topic) return k.branch(kind, topic);
  }
  return k.branch("prd", name);
}

async function gather<L extends Lease>(
  given: ByeGiven<L>,
  { cwd = process.cwd(), env = process.env, handed = [] as string[] } = {},
): Promise<Omit<Facts, "leases"> & { leases: L[]; lead: { request: string | null } | null }> {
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
  const sessionPid = oursAbove(process.pid, table, { background: true });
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
      dirty: given.backlogDirty(main),
      unpushed: 0,
      stack: false,
      server: false,
    };
  }

  // Worktrees and unmerged branches still out, beyond the role's own worktree (counted above).
  const left = { worktrees: [] as string[], branches: [] as string[] };
  // A session with no topic (backlog, coordinator) has none of these.
  const patterns =
    topic &&
    {
      prd: [
        new RegExp(`^${escape(topic)}(?:-\\d+)?$`),
        [branchKinds().branch("prd", topic), branchKinds().branch("slice", topic, "*")],
      ],
      plan: [new RegExp(`^${escape(nameOf("plan", topic))}$`), [branchKinds().branch("plan", topic)]],
      hotfix: [new RegExp(`^${escape(nameOf("hotfix", topic))}$`), [branchKinds().branch("hotfix", topic)]],
    }[role];
  if (patterns) {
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
  const planUnsaved = planUnsavedOf(role, topic, worktree?.path ?? null, (t, dir) =>
    given.planUnsaved(t, dir, main),
  );
  // A prd session's own worktree gone: its branch is read past its last landing, with its row.
  let landing: Facts["landing"] = null;
  if (role === "prd" && topic && own && !worktrees.includes(own)) {
    const prd = branchKinds().branch("prd", topic);
    if (git(main, "rev-parse", "--verify", "--quiet", `refs/heads/${prd}`)) {
      landing = { branch: prd, ...(await given.landing(main, topic, prd, trunk)) };
      left.branches = left.branches.filter((b) => b !== prd);
    }
  }

  // Leases: the worktree's (by name), and any held under the session's claude.
  const under = sessionPid && role !== "slice" ? descendants(sessionPid, table) : new Set();
  const wtName = own && topic ? basename(own) : null;
  const leases = given
    .leases(main, env)
    .filter(
      (l) =>
        l.role === "holder" &&
        ((wtName && l.worktree === wtName) ||
          (role !== "slice" && l.pid && (l.pid === sessionPid || under.has(l.pid)))),
    );

  // Background jobs: shells directly under the session's claude, not this command's own chain.
  const mine = new Set<number>();
  for (let p = process.pid; p && p > 1 && !mine.has(p); p = table.get(p)?.ppid ?? 0) mine.add(p);
  const jobs = sessionPid && role !== "slice" ? jobsOf(table, sessionPid, mine) : [];

  // Handed off: the record's (a slice's record is its orchestrator's: not its own), and this run's.
  const recorded = role !== "slice" && Array.isArray(rec?.record?.handedOff) ? rec.record.handedOff : [];
  const handedOff = [...new Set([...recorded.map(String), ...handed])];

  const asks = role === "slice" || !rec ? [] : given.asks(main, name, env);
  const notices = topic && role !== "slice" ? given.notices(main, topic, name, env) : [];

  return {
    role,
    lead: role !== "slice" && isLead(rec?.record) ? { request: rec?.record.leadRequest ?? null } : null,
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
 * Stops the waits and `asks --watch` processes whose session process is SESSIONPID (message-wait-stop.ts
 * --owner), so a closed session leaves none running (RISA-4347). A failure is said, never fatal.
 */
export function stopOwnWaits(sessionPid: number, run = spawnSync): void {
  const script = join(here, "..", "commands", "message-wait-stop.ts");
  const r = run(process.execPath, [script, "--owner", String(sessionPid)], { stdio: "inherit" });
  if (r.status !== 0)
    console.error(`bye: stopping ${sessionPid}'s waits failed (exit ${r.status ?? r.signal}); carrying on`);
}

/** The one role bye hands off (--hand-off): the rest rotate with `rotate --self`. */
export const HANDS_OFF = "coordinator";

/**
 * Opens FACTS' successor once its session's pid has gone (bye --hand-off, RISA-4340): one
 * detached `open-session.sh coordinator` in MAIN, after up to 10 minutes for the pid (a loaded machine ends one slowly, RISA-4939) (signal 0 only,
 * never a signal that ends it), its output in LOG. Never for another role or with no pid. SPAWN
 * stands in for node's (tests). Whether it started the opener.
 */
export function startSuccessor(
  facts: Pick<Facts, "role" | "sessionPid">,
  { main, log, spawnFn = spawn }: { main: string; log: string; spawnFn?: typeof spawn },
): boolean {
  if (facts.role !== HANDS_OFF || !facts.sessionPid) return false;
  const script =
    'for _ in $(seq 1 3000); do kill -0 "$1" 2>/dev/null || break; sleep 0.2; done; exec bash "$2" coordinator';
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

/** `risa bye` on ARGV, handed what the other areas know (GIVEN); it ends the process with the header's exits. */
export async function byeCommand<L extends Lease>(argv: string[], given: ByeGiven<L>) {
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
  let facts!: Awaited<ReturnType<typeof gather<L>>>;
  try {
    facts = await gather(given, { handed });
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
  const released = facts.leases.filter((l) => verdict.release.some(({ path }) => path === l.path));
  if (json) console.log(JSON.stringify({ facts, verdict }, null, 2));
  else for (const line of byeLines(facts, verdict, { dryRun })) console.log(line);
  if (!verdict.clean) process.exit(OPEN);
  if (dryRun || json || facts.role === "slice") process.exit(0);
  // Before anything is let go: a lead whose row stays is opened again.
  if (facts.lead)
    try {
      if (given.closeLead(facts.name, facts.lead.request, process.env))
        console.log(`${facts.name} is closed for good.`);
    } catch (e) {
      console.error(
        `bye: ${facts.name} couldn't be closed, and would be opened again, so nothing was ended; run it again once the hub answers: ${e instanceof Error ? e.message : e}`,
      );
      process.exit(1);
    }
  for (const l of released) {
    const went = given.release(l);
    if (went === "handed") console.log(`bye: a live taker that had joined it has the lease ${l.path} now.`);
    if (went === "kept") console.log(`bye: the lease ${l.path} was not released: another process is at it.`);
  }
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
  // A hand-off's end waits for this turn when it holds a phone message (end-session.sh --after-turn).
  const end = facts.recorded ? [facts.name, ...(handOff ? ["--after-turn"] : [])] : [];
  const r = spawnSync("bash", [join(here, "end-session.sh"), ...end], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
