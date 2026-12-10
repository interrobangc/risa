#!/usr/bin/env node
// The slice launcher (RISA-912): a slice run as its own headless session
// (session.sh --headless, kind slice, record slice-<topic>-<n>) in its worktree,
// in place of a subagent inside the orchestrator's session. commands/new.sh slice runs it
// when the machine config's `headless` lists `slice` (machine.mjs headlessKinds).
//
// Pure parts:
//   headlessPrompt({ prompt, brief, n })  the session's first prompt: BRIEF first
//       (when given), then the slice PROMPT (prompt.sh slice), then the addendum:
//       it runs headless, opens its final hand-off with `Hand-off: slice <n>`, its
//       orchestrator reads that from a file and messages it by name, and past its
//       hard context limit it rotates itself (`risa rotate --self --brief <file>`)
//   recordName(topic, n)      slice-<topic>-<n>
//   configDirFor(records, topic, env)  the Claude config folder it runs under: the
//       prd-<topic> record's configDir (one folder keeps SendMessage working
//       between the orchestrator and the slice), else CLAUDE_CONFIG_DIR (or
//       undefined: Claude Code's default)
//   stampAccount(sessions, topic, n, { continuing, configDir, env })  the slice's record
//       stamped with its orchestrator's account (account.mjs sliceAccount: the prd-<topic>
//       record's account, else the one whose folder is configDirFor's; RISA-2733), so session.sh's
//       claude-session opens it, and each --continue and --restart of it, on that folder
//   handoffPath(main, topic, n)  <main>/.loops/.handoffs/<topic>/<n>.json
//   isHeadless(record)         a record session.sh --headless wrote
//   withWaits(line, waited)    LINE, then ` (after waiting <waited>)` when WAITED
//       says what the start waited on (RISA-2275)
//
// CLI (the main checkout: RISA_MAIN, else the current repo's first worktree; the
// records: RISA_SESSIONS_DIR, else <main>/.loops/.sessions; the worktree is
// <main>/.loops/<topic>-<n>):
//   node slice-session.ts start <topic> <n> [--continue] [--brief <file>]
//       the prompt from `prompt.sh slice <topic> <n>` (with --continue), the model
//       from the worktree's plan (slice-fields.mjs; opus with no plan), then
//       `session.sh slice-<topic>-<n> --kind slice --topic <topic> --headless --
//       --model <m> "<prompt>"` in the worktree, CLAUDE_CONFIG_DIR set to
//       configDirFor's folder, or the stamped account's (stampAccount). A fresh start (no --continue) first removes the
//       slice's old hand-off file and drops its brief in the private store. With
//       --continue and no --brief, the brief is the local draft
//       (<main>/.loops/.briefs/slice-<topic>-<n>.md, `rotate --self --brief-path`'s)
//       when there, else with an inbox store the store's pending brief (under 24
//       hours, store/brief-home.ts get), and the store's copy is dropped once the session
//       started. Each store call is capped at 20 s (store/brief-home.ts --timeout); one
//       that fails warns once on stderr and the slice starts anyway. A start that
//       fails puts a brief it read from the local draft back there (session.sh
//       removes the draft before its launch), so a --restart still has it. Prints `started headless: <name> (<the name
//       SendMessage reaches>); spawn no agent for this slice`, or `headless launch
//       failed: <why>; spawn its agent as usual` and exits 1 (also for a record
//       that is already live: restart it). Either line ends `(after waiting
//       <RISA_SLICE_WAITED>)` when commands/new.sh says what it waited on before the worktree
//       (the slice budget, the load gate), so a caller keeping only the last line
//       reads it (RISA-2275).
//   node slice-session.ts restart <topic> <n>
//       `headless.mjs stop <name>` (a stop that fails on a live session exits 1),
//       then `start --continue`
//   node slice-session.ts live <topic> <n>
//       exit 0 when the slice's record is live and headless, else 1; prints nothing
//   node slice-session.ts enabled
//       exit 0 when the machine config's `headless` lists `slice`, else 1
//   node slice-session.ts redo <topic> <n> <why> [--plan <file>]
//       clears the way for a fresh Opus start of a slice whose plan model is sonnet
//       (RISA-2117; WHY: check-failed-twice or code-blocker, slice-redo.ts): stops its
//       headless session if live, commits the worktree's uncommitted work to the slice
//       branch, tags its tip sonnet-attempt/<topic>/<n> (nothing removes it), reverts the
//       slice's merges on the prd branch (found by their subjects, skeptics.mjs
//       mergedSlices) in one commit `revert(<topic>): slice <n> reruns on opus`, removes
//       the worktree and deletes the branch, then records the rerun; modelOf answers opus
//       from then on. An Opus slice, or one already rerun: prints that there is nothing
//       to rerun, exits 3 and changes nothing. A failure exits 1. --plan <file> reads the
//       planned model from FILE: a side's slice, whose plan is the home's (RISA-2877).
//       A code-blocker rerun first reads the review's blockers for the slice
//       (slice-redo.ts codeBlockerBrief; none recorded: it refuses, exit 1, before any
//       change) and writes them to its brief file (redoBriefPath), which its line names;
//       the fresh start leads its prompt with that brief and removes it once started
//       (RISA-3092).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { isHeadless } from "./headless.mjs";
import { sliceAccount } from "../account.mjs";
import { accountKey } from "../host.mjs";
import { branchKinds, toolCommands } from "../config.mjs";
import { accountsOf, headlessKinds, loadMachineConfig } from "../machine.mjs";
import { isLive, processOf, readRecord, readRecords, writeRecord } from "./sessions.mjs";
import { handoffPath } from "./slice-handoff.mjs";
import { mergedSlices, rerunRevertSubject } from "../skeptics.mjs";
import {
  codeBlockerBrief,
  REDO_WHYS,
  recordRedo,
  redoBriefPath,
  RedoRefusal,
  redoModel,
} from "./slice-redo.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The first line of a headless slice's final hand-off. */
export const handoffMarker = (n: number | string) => `Hand-off: slice ${n}`;

/**
 * The headless slice's first prompt: the brief (when given), the slice prompt, the addendum. Pure.
 */
export function headlessPrompt({
  prompt,
  brief,
  n,
}: {
  prompt: string;
  brief?: string | null;
  n: number | string;
}) {
  const addendum = [
    "## Running headless",
    "",
    "- You run as your own headless Claude Code session, not as a subagent: no one sees your turns as they happen.",
    `- Open your final hand-off with the line \`${handoffMarker(n)}\`, alone on the first line, then the hand-off as your handbook says.`,
    '- Your orchestrator reads that hand-off from a file and messages you with `risa message <project> --to <your session>` (SendMessage only as the faster path within one account). Keep one `risa messages --wait` running in the background (`run_in_background`) and start it again after each message; answer one with `risa message --reply <id> "<text>"`, as you would a subagent\'s.',
    "- Past your hard context limit, commit, write a brief of what is left to a file, and run `risa rotate --self --brief <file>`: a fresh session picks the slice up.",
  ].join("\n");
  const parts = [];
  if (brief && brief.trim()) parts.push(brief.trim());
  parts.push(prompt.trim());
  parts.push(addendum);
  return `${parts.join("\n\n")}\n`;
}

/** The slice's session record name. Pure. */
export const recordName = (topic: string, n: number | string) => `slice-${topic}-${n}`;

/**
 * The Claude config folder the slice runs under: the orchestrator record's, else ENV's. Pure.
 */
export function configDirFor(
  records: { name: string; record: Record<string, any> | null }[],
  topic: string,
  env: Record<string, string | undefined>,
): string | undefined {
  const prd = records.find((r) => r.name === `prd-${topic}`)?.record;
  if (prd && typeof prd.configDir === "string" && prd.configDir) return prd.configDir;
  return env.CLAUDE_CONFIG_DIR || undefined;
}

/**
 * Stamps slice N of TOPIC's record in SESSIONS with its orchestrator's account (RISA-2733:
 * sliceAccount over the machine config's `accounts`, the prd-<topic> record and CONFIGDIR,
 * the folder configDirFor chose, by default over SESSIONS' records and ENV), so session.sh's claude-session (host.mjs claudeChoiceFor, the
 * record's `account`) opens it, and every --continue and --restart of it, on that account,
 * not the current one. A fresh start (not CONTINUING) whose orchestrator names none drops
 * an old stamp; a --continue keeps it. A machine config that doesn't load stamps nothing.
 * Returns the stamped account's folder for the launch's CLAUDE_CONFIG_DIR (null: Claude
 * Code's default; undefined: none stamped) and whether it made the record (a failed start
 * removes it).
 */
export function stampAccount(
  sessions: string,
  topic: string,
  n: number | string,
  {
    continuing,
    env = process.env,
    configDir = configDirFor(readRecords(sessions), topic, env),
  }: { continuing: boolean; configDir?: string; env?: Record<string, string | undefined> },
): { dir: string | null | undefined; made: boolean } {
  let accounts: ReturnType<typeof accountsOf> = [];
  try {
    accounts = accountsOf(loadMachineConfig({ env }));
  } catch {
    /* a machine config that doesn't load lists none: claude-session says so */
  }
  const name = recordName(topic, n);
  const made = !readRecord(sessions, name);
  const account = sliceAccount({ accounts, prd: readRecord(sessions, `prd-${topic}`), dir: configDir, env });
  if (account) {
    writeRecord(sessions, name, {
      kind: "slice",
      topic,
      account: account.name,
      accountAt: new Date().toISOString(),
    });
    return { dir: accountKey(account.dir, env), made };
  }
  if (!continuing && !made) writeRecord(sessions, name, { account: undefined, accountAt: undefined });
  return { dir: undefined, made: false };
}

/** Where the slice's hand-off file is (the hand-off writer's). Pure. */
export { handoffPath };

/** Whether RECORD is a headless session's: headless.mjs's, the one copy (RISA-3103). Pure. */
export { isHeadless };

/**
 * LINE, naming what the start waited on before it (WAITED, as commands/new.sh says it), when it waited. Pure.
 */
export const withWaits = (line: string, waited: string | undefined) =>
  waited?.trim() ? `${line} (after waiting ${waited.trim()})` : line;

/** The main checkout: RISA_MAIN, else the repo's first worktree from CWD. */
function mainCheckout(cwd = process.cwd()) {
  if (process.env.RISA_MAIN) return process.env.RISA_MAIN;
  const r = spawnSync("git", ["-C", cwd, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const first = r.status === 0 ? r.stdout.split("\n")[0]?.replace(/^worktree /, "") : "";
  if (!first) throw new Failure("not in a git repository");
  return first;
}

class Failure extends Error {}

/** The facts every verb uses. */
function where(topic: string, n: string) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(topic ?? "")) throw new Failure(`topic "${topic ?? ""}": not a topic`);
  if (!/^[0-9]+$/.test(n ?? "")) throw new Failure(`slice number "${n ?? ""}": digits`);
  const main = mainCheckout();
  const sessions = process.env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions");
  return { main, sessions, worktree: join(main, ".loops", `${topic}-${n}`), name: recordName(topic, n) };
}

/** Whether NAME's record in SESSIONS is live and headless. */
function liveHeadless(sessions: string, name: string) {
  const record = readRecord(sessions, name) as Record<string, any> | null;
  return !!record && isHeadless(record) && isLive(record, processOf(record.pid ?? 0));
}

/** The last line of OUT that says something, without a `headless: ` or `session.sh: ` lead. */
const lastLine = (out: string) =>
  (
    out
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1) ?? ""
  ).replace(/^(?:headless|session\.sh):\s*/, "");

/** The plans folder, relative to a checkout (`paths.plans`, read from DIR). */
function plansFolder(dir: string) {
  const got = spawnSync("node", [join(HERE, "..", "config.mjs"), "get", "paths.plans"], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return (got.status === 0 && got.stdout.trim()) || "plans";
}

/** The slice's model from DIR's plan: opus with no plan; a bad Model fails. */
function planModel(worktree: string, topic: string, n: string) {
  return planFileModel(join(worktree, plansFolder(worktree), `${topic}-plan.md`), n);
}

/** Slice N's model from the plan file PLAN: opus with no file; a bad Model fails. */
function planFileModel(plan: string, n: string) {
  if (!existsSync(plan)) return "opus";
  const r = spawnSync("node", [join(HERE, "..", "slice-fields.mjs"), n, plan, "--get", "model"], {
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Failure(`the plan's Model field: ${lastLine(r.stderr) || "unreadable"}`);
  return r.stdout.trim() || "opus";
}

/**
 * The slice's model: opus once its rerun is recorded (slice-redo.ts redoModel), else the
 * worktree's plan's (opus with no plan; a bad Model fails).
 */
export function modelOf(main: string, worktree: string, topic: string, n: string) {
  return redoModel(main, topic, n) ?? planModel(worktree, topic, n);
}

/** The brief home's cap on each store call, in seconds (the whole call: clone, fetch, push). */
const STORE_TIMEOUT_S = 20;

/** Where `rotate --self --brief-path` drafts NAME's brief. */
const draftPath = (main: string, name: string) => join(main, ".loops", ".briefs", `${name}.md`);

/**
 * The brief home's CLI (store/brief-home.ts) from the main checkout, capped at
 * STORE_TIMEOUT_S: its exit code and its last line.
 */
function briefHome(main: string, args: string[]) {
  const r = spawnSync(
    "node",
    [join(HERE, "..", "store", "brief-home.ts"), ...args, "--timeout", String(STORE_TIMEOUT_S)],
    {
      cwd: main,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return { code: r.status ?? 1, why: lastLine(`${r.stdout ?? ""}\n${r.stderr ?? ""}`) || `exit ${r.status}` };
}

/** One warning line about the private store; the launch goes on. */
const warn = (line: string) => process.stderr.write(`slice-session: ${line}\n`);

/** Drops NAME's brief in the private store; a failure warns (no store: nothing). */
function dropStored(main: string, name: string, why: string) {
  const d = briefHome(main, ["drop", name]);
  if (d.code !== 0 && d.code !== 2)
    warn(`couldn't drop ${name}'s brief in the private store (${d.why}); ${why}`);
}

/**
 * NAME's pending brief in the private store (under 24 hours), or null: none, no
 * store, or a store that failed (which warns).
 */
function storedBrief(main: string, name: string): string | null {
  const tmp = mkdtempSync(join(tmpdir(), "risa-brief-"));
  try {
    const out = join(tmp, "brief.md");
    const g = briefHome(main, ["get", name, "--out", out]);
    if (g.code === 0) return readFileSync(out, "utf8");
    if (g.code !== 2 && g.code !== 3)
      warn(`couldn't read ${name}'s brief from the private store (${g.why}); starting without it`);
    return null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** `start`: the headless session; returns its line. */
function start(topic: string, n: string, opts: { continuing: boolean; brief: string | null }) {
  const w = where(topic, n);
  if (!existsSync(w.worktree)) throw new Failure(`no worktree ${w.worktree}`);
  if (liveHeadless(w.sessions, w.name)) throw new Failure(`${w.name} is already live: restart it`);
  const draft = draftPath(w.main, w.name);
  let brief: string | null = null;
  // A code-blocker rerun's brief (slice-redo.ts redoBriefPath): a fresh start leads with it.
  const redoBrief = redoBriefPath(w.main, topic, n);
  let fromRedo = false;
  // Where the brief came from: the local draft (put back on a failed start) or the store (dropped once started).
  let fromDraft = false;
  let fromStore = false;
  if (opts.brief) {
    try {
      brief = readFileSync(opts.brief, "utf8");
    } catch {
      throw new Failure(`--brief ${opts.brief}: can't read it`);
    }
    fromDraft = existsSync(draft) && realpathSync(resolve(opts.brief)) === realpathSync(draft);
  } else if (opts.continuing) {
    if (existsSync(draft)) {
      try {
        brief = readFileSync(draft, "utf8");
        fromDraft = true;
      } catch {
        brief = null;
      }
    }
    if (brief === null) {
      brief = storedBrief(w.main, w.name);
      fromStore = brief !== null;
    }
  }
  if (!opts.continuing && existsSync(redoBrief)) {
    const text = readFileSync(redoBrief, "utf8");
    brief = brief ? `${text.trim()}\n\n${brief.trim()}\n` : text;
    fromRedo = true;
  }
  if (!opts.continuing) {
    rmSync(handoffPath(w.main, topic, n), { force: true });
    // A brief left from an earlier attempt never leads a later prompt.
    dropStored(w.main, w.name, "left there, a fresh start never reads it");
  }
  // A brief this start leads with isn't named again: it goes once the session starts.
  const p = spawnSync(
    "bash",
    [join(HERE, "..", "prompt.sh"), "slice", topic, n, ...(opts.continuing ? ["--continue"] : [])],
    {
      cwd: w.worktree,
      env: fromRedo ? { ...process.env, RISA_REDO_BRIEF_LED: "1" } : process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (p.status !== 0 || !p.stdout.trim())
    throw new Failure(`prompt.sh slice ${topic} ${n}: ${lastLine(p.stderr) || `exit ${p.status}`}`);
  const model = modelOf(w.main, w.worktree, topic, n);
  const prompt = headlessPrompt({ prompt: p.stdout, brief, n });
  const configDir = configDirFor(readRecords(w.sessions), topic, process.env);
  const env = { ...process.env, RISA_SESSIONS_DIR: w.sessions };
  delete env.RISA_SLICE_WAITED;
  if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
  const stamp = stampAccount(w.sessions, topic, n, { continuing: opts.continuing, configDir });
  if (stamp.dir) env.CLAUDE_CONFIG_DIR = stamp.dir;
  else if (stamp.dir === null) delete env.CLAUDE_CONFIG_DIR;
  const r = spawnSync(
    "bash",
    [
      join(HERE, "session.sh"),
      w.name,
      "--kind",
      "slice",
      "--topic",
      topic,
      "--headless",
      "--",
      "--model",
      model,
      prompt,
    ],
    { cwd: w.worktree, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (r.status !== 0) {
    // A record made only for the account's stamp goes with the start that failed.
    if (stamp.made) rmSync(join(w.sessions, `${w.name}.json`), { force: true });
    // session.sh removed the draft before its launch: a --restart reads it again.
    if (fromDraft && brief !== null && !existsSync(draft)) {
      mkdirSync(dirname(draft), { recursive: true });
      writeFileSync(draft, brief);
    }
    throw new Failure(lastLine(`${r.stdout}\n${r.stderr}`) || `session.sh exited ${r.status}`);
  }
  if (fromRedo) rmSync(redoBrief, { force: true });
  // The fresh session has its brief: the store's copy goes (rotate-into.sh drops its own --brief's).
  if (opts.continuing && !opts.brief && (fromStore || fromDraft))
    dropStored(w.main, w.name, "left there, only a --continue start under 24 hours reads it");
  // session.sh gives a slice with no Remote Control name its record name as --name:
  // the name SendMessage reaches it by.
  return `started headless: ${w.name} (${w.name}); spawn no agent for this slice`;
}

/** The headless stop of W's session, when its record is headless; a stop that fails on a live one throws. */
function stopHeadless(w: ReturnType<typeof where>) {
  const record = readRecord(w.sessions, w.name) as Record<string, any> | null;
  if (!isHeadless(record)) return;
  const s = spawnSync("node", [join(HERE, "headless.mjs"), "stop", w.name], {
    env: { ...process.env, RISA_SESSIONS_DIR: w.sessions },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (s.status !== 0 && liveHeadless(w.sessions, w.name))
    throw new Failure(lastLine(s.stderr) || `headless stop exited ${s.status}`);
}

/** `restart`: the headless stop, then `start --continue`. */
function restart(topic: string, n: string) {
  stopHeadless(where(topic, n));
  return start(topic, n, { continuing: true, brief: null });
}

/**
 * Slice N's plan model as PRD holds it: the slice worktree's plan, else PRD's checkout's,
 * else the plan file on the branch itself (the main checkout, on the trunk, has none).
 */
function prdPlanModel(w: ReturnType<typeof where>, prd: string, topic: string, n: string) {
  const dir = existsSync(w.worktree) ? w.worktree : checkedOutAt(w.main, prd);
  if (dir) return planModel(dir, topic, n);
  const text = gitOr(w.main, "show", `${prd}:${plansFolder(w.main)}/${topic}-plan.md`);
  if (text === null) return "opus";
  const tmp = mkdtempSync(join(tmpdir(), "risa-redo-plan-"));
  try {
    const plan = join(tmp, "plan.md");
    writeFileSync(plan, `${text}\n`);
    return planFileModel(plan, n);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** A rerun with nothing to do: an Opus slice, or one already rerun (exit 3). */
class NothingToRerun extends Error {}

/** git in DIR: its trimmed stdout, or a Failure naming git's error. */
function git(dir: string, ...args: string[]) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.status !== 0)
    throw new Failure(`git ${args.join(" ")}: ${lastLine(`${r.stderr ?? ""}`) || `exit ${r.status}`}`);
  return (r.stdout ?? "").trim();
}

/** git in DIR, or null when it fails. */
function gitOr(dir: string, ...args: string[]) {
  try {
    return git(dir, ...args);
  } catch {
    return null;
  }
}

/** The worktree BRANCH is checked out in, from MAIN's worktree list, else null. */
function checkedOutAt(main: string, branch: string) {
  let dir: string | null = null;
  for (const line of git(main, "worktree", "list", "--porcelain").split("\n")) {
    if (line.startsWith("worktree ")) dir = line.slice("worktree ".length);
    else if (line === `branch refs/heads/${branch}`) return dir;
  }
  return null;
}

/**
 * The merges on PRD's first-parent chain (past the trunk) whose subjects merged slice N of
 * TOPIC (skeptics.mjs mergedSlices), newest first, reverted in one commit
 * `revert(<topic>): slice <n> reruns on opus` where PRD is checked out (else in a
 * throwaway worktree). Returns that commit, or null when none merged it.
 */
function revertMerges(main: string, topic: string, n: string, prd: string, trunk: string) {
  const base = [trunk, `origin/${trunk}`].find((ref) => gitOr(main, "rev-parse", "--verify", "-q", ref));
  const log = git(
    main,
    "log",
    "--first-parent",
    "--merges",
    "--format=%H %s",
    base ? `${base}..${prd}` : prd,
  );
  const shas = log
    .split("\n")
    .filter(Boolean)
    .filter((l: string) => mergedSlices([l.slice(41)], topic).has(Number(n)))
    .map((l: string) => l.slice(0, 40));
  if (!shas.length) return null;
  // A rerun cut short after its revert commit: that commit already covers every merge.
  const subject = rerunRevertSubject(topic, n);
  const done = git(main, "log", "--first-parent", "--format=%H %s", base ? `${base}..${prd}` : prd)
    .split("\n")
    .find((l: string) => l.slice(41) === subject)
    ?.slice(0, 40);
  if (done && shas.every((sha: string) => gitOr(main, "merge-base", "--is-ancestor", sha, done) !== null))
    return done;
  let dir: string = checkedOutAt(main, prd) as string;
  let made: string | null = null;
  if (dir) {
    if (git(dir, "status", "--porcelain", "--untracked-files=no"))
      throw new Failure(`${prd} has uncommitted changes in ${dir}: commit or set them aside, then rerun`);
  } else {
    made = mkdtempSync(join(tmpdir(), "risa-redo-"));
    dir = join(made, "prd");
    git(main, "worktree", "add", "-q", dir, prd);
  }
  try {
    try {
      for (const sha of shas) git(dir, "revert", "--no-edit", "--no-commit", "-m", "1", sha);
    } catch (e) {
      const reset = gitOr(dir, "reset", "-q", "--merge", "HEAD") === null;
      throw new Failure(
        `reverting slice ${n}'s merges on ${prd}: ${(e as Error).message}${reset ? `; the reset after it failed too: ${dir} holds a half-done revert` : ""}`,
      );
    }
    git(dir, "commit", "-q", "--no-verify", "-m", subject);
    return git(dir, "rev-parse", "HEAD");
  } finally {
    if (made) {
      if (gitOr(main, "worktree", "remove", "--force", dir) === null)
        warn(`couldn't remove the throwaway worktree ${dir}: git worktree prune drops it`);
      rmSync(made, { recursive: true, force: true });
    }
  }
}

/**
 * `redo`: clears the way for slice N's fresh start on Opus (see the header); returns its
 * line. Throws NothingToRerun for an Opus slice or one already rerun, before any change.
 */
export async function redo(topic: string, n: string, why: string, { plan }: { plan?: string } = {}) {
  const w = where(topic, n);
  if (!(REDO_WHYS as readonly string[]).includes(why))
    throw new Failure(`rerun reason "${why ?? ""}": one of ${REDO_WHYS.join(", ")}`);
  if (redoModel(w.main, topic, n))
    throw new NothingToRerun(`slice ${n} of ${topic} has already rerun on opus: nothing to rerun`);
  const branches = branchKinds();
  const slice = branches.branch("slice", topic, n);
  const prd = branches.branch("prd", topic);
  const planned = plan ? planFileModel(plan, n) : prdPlanModel(w, prd, topic, n);
  if (!/sonnet/i.test(planned))
    throw new NothingToRerun(`slice ${n} of ${topic} runs on ${planned}: nothing to rerun`);
  // A code-blocker rerun's brief: the review's blockers, read before any change.
  let blockers: Awaited<ReturnType<typeof codeBlockerBrief>> | null = null;
  if (why === "code-blocker") {
    try {
      blockers = await codeBlockerBrief(w.main, topic, n);
    } catch (e) {
      if (e instanceof RedoRefusal) throw new Failure(e.message);
      throw e;
    }
  }
  const tag = `sonnet-attempt/${topic}/${n}`;
  stopHeadless(w);
  // The Sonnet attempt, uncommitted work included, kept under the tag.
  if (existsSync(w.worktree) && git(w.worktree, "status", "--porcelain")) {
    git(w.worktree, "add", "-A");
    git(
      w.worktree,
      "commit",
      "-q",
      "--no-verify",
      "-m",
      `chore(${topic}): the sonnet attempt's uncommitted work (slice ${n})`,
    );
  }
  const tip = gitOr(w.main, "rev-parse", "--verify", "-q", `refs/heads/${slice}`);
  if (tip) {
    const had = gitOr(w.main, "rev-parse", "--verify", "-q", `refs/tags/${tag}^{commit}`);
    if (had && had !== tip) throw new Failure(`tag ${tag} already names another commit (${had.slice(0, 7)})`);
    if (!had) git(w.main, "tag", tag, tip);
  }
  const reverted = revertMerges(w.main, topic, n, prd, branches.trunk);
  if (existsSync(w.worktree)) git(w.main, "worktree", "remove", "--force", w.worktree);
  if (gitOr(w.main, "worktree", "prune") === null) warn("git worktree prune failed: run it by hand");
  if (tip) git(w.main, "branch", "-D", slice);
  const kept = tip ?? gitOr(w.main, "rev-parse", "--verify", "-q", `refs/tags/${tag}^{commit}`);
  await recordRedo(w.main, topic, n, why);
  const briefFile = redoBriefPath(w.main, topic, n);
  if (blockers) {
    mkdirSync(dirname(briefFile), { recursive: true });
    writeFileSync(briefFile, blockers.text);
  }
  return [
    `slice ${n} of ${topic} reruns on opus (${why})`,
    kept ? `its sonnet attempt is tag ${tag}` : "it had no branch to keep",
    ...(reverted ? [`its merges are reverted on ${prd} (${reverted.slice(0, 7)})`] : []),
    ...(blockers
      ? [
          `its brief, ${blockers.id}'s blockers, is ${briefFile} (a headless start leads with it, the slice prompt names it)`,
        ]
      : []),
    `start it fresh: ${toolCommands().prd} slice ${topic} ${n}`,
  ].join("; ");
}

if (isMain(import.meta.url)) {
  const [cmd, topic, n, ...rest] = process.argv.slice(2);
  const usage =
    "usage: slice-session.ts start <topic> <n> [--continue] [--brief <file>] | restart <topic> <n> | live <topic> <n> | redo <topic> <n> <why> [--plan <file>] | enabled";
  if (cmd === "enabled") {
    let kinds: string[] = [];
    try {
      kinds = headlessKinds(loadMachineConfig());
    } catch {
      /* a machine config that doesn't load lists nothing */
    }
    process.exitCode = (kinds as string[]).includes("slice") ? 0 : 1;
  } else if (cmd === "live") {
    try {
      const w = where(topic as string, n as string);
      process.exitCode = liveHeadless(w.sessions, w.name) ? 0 : 1;
    } catch {
      process.exitCode = 1;
    }
  } else if (cmd === "redo") {
    try {
      const plan = rest.length === 3 && rest[1] === "--plan" ? rest[2] : undefined;
      if (rest.length !== 1 && !plan) throw new Failure(usage);
      console.log(await redo(topic as string, n as string, rest[0] as string, { plan }));
    } catch (e) {
      const nothing = e instanceof NothingToRerun;
      (nothing ? console.log : console.error)(
        nothing ? e.message : `redo failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      process.exitCode = nothing ? 3 : 1;
    }
  } else if (cmd === "start" || cmd === "restart") {
    try {
      let line;
      if (cmd === "restart") {
        if (rest.length) throw new Failure(usage);
        line = restart(topic as string, n as string);
      } else {
        const opts = { continuing: false, brief: null as string | null };
        for (let i = 0; i < rest.length; i++) {
          if (rest[i] === "--continue") opts.continuing = true;
          else if (rest[i] === "--brief" && rest[i + 1]) opts.brief = rest[++i] as string;
          else throw new Failure(usage);
        }
        line = start(topic as string, n as string, opts);
      }
      console.log(withWaits(line, process.env.RISA_SLICE_WAITED));
    } catch (e) {
      console.log(
        withWaits(
          `headless launch failed: ${e instanceof Error ? e.message : String(e)}; spawn its agent as usual`,
          process.env.RISA_SLICE_WAITED,
        ),
      );
      process.exitCode = 1;
    }
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
}
