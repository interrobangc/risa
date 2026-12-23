#!/usr/bin/env node
// The slice launcher (RISA-912): a slice run as its own headless session
// (session.sh --headless, kind slice, record slice-<topic>-<n>) in its worktree,
// in place of a subagent inside the orchestrator's session. commands/new.sh slice runs it
// when the machine config's `headless` lists `slice` (machine.ts headlessKinds).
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
//       stamped with its orchestrator's account (account-choice.ts sliceAccount: the prd-<topic>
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
//   node slice-session.ts start <topic> <n> [--continue] [--brief <file>] [--rotation]
//       the prompt from `prompt.sh slice <topic> <n>` (with --continue), the model
//       from the worktree's plan (slice-fields.ts; opus with no plan), then
//       `session.sh slice-<topic>-<n> --kind slice --topic <topic> --headless --
//       --model <m> "<prompt>"` in the worktree, CLAUDE_CONFIG_DIR set to
//       configDirFor's folder, or the stamped account's (stampAccount). A fresh start (no --continue) first removes the
//       slice's old hand-off file; its brief in the private store goes after the line below. A rerun's
//       brief (slice-redo.ts redoBriefPath), fresh or --continue, leads the prompt and is
//       removed once the session started (RISA-3092, RISA-2851). With
//       --continue and no --brief, the brief is the local draft
//       (<main>/.loops/.briefs/slice-<topic>-<n>.md, `rotate --self --brief-path`'s)
//       when there, else with an inbox store the store's pending brief (under 24
//       hours, store/brief-home.ts get), and the store's copy is dropped once the line
//       below is out (RISA-4485). Each store call is capped at 20 s (store/brief-home.ts --timeout); one
//       that fails warns once on stderr and the slice starts anyway. A start that
//       fails puts a brief it read from the local draft back there (session.sh
//       removes the draft before its launch), so a --restart still has it. Prints `started headless: <name> (<the name
//       SendMessage reaches>); spawn no agent for this slice`, or `headless launch
//       failed: <why>; spawn its agent as usual` and exits 1. While another session holds the
//       slice (live, starting, or a rotation under way within the grace; sessions.ts
//       startHolder) it starts nothing, prints `nothing started: <which>; spawn no agent for
//       this slice` and exits 3 (RISA-3511): asked as it begins, again after the prompt (which
//       waits for a slice slot, minutes), and under the start claim (session.sh --alone).
//       --rotation is the rotation's own start (rotate-into.sh), which its marking never
//       refuses. Each line ends `(after waiting
//       <RISA_SLICE_WAITED>)` when commands/new.sh says what it waited on before the worktree
//       (the slice budget, the load gate), so a caller keeping only the last line
//       reads it (RISA-2275). prompt.sh's stderr is this command's as it is written: a
//       --continue prompt's slot wait shows while it waits (RISA-3527).
//   node slice-session.ts restart <topic> <n> [--was <id>]
//       `headless.ts stop <name>` (a stop that fails on a live session exits 1),
//       then `start --continue`. A rotation under way, or a live session other than ID (what
//       `holder` printed as the command began, empty: none), is left alone as start does, exit 3
//   node slice-session.ts holder <topic> <n>
//       the id of the slice's live session (sessions.ts sessionIdOf), or an empty line
//   node slice-session.ts live <topic> <n>
//       exit 0 when the slice's record is live and headless, else 1; prints nothing
//   node slice-session.ts enabled
//       exit 0 when the machine config's `headless` lists `slice`, or its `agents.slice` is
//       codex (codex-adapter-later), else 1. A codex slice starts through session.sh
//       --headless --cli codex with the role's model, the same prompt, brief and continue
//       prompt, and no RISA_SLICE_HEADLESS (a `codex exec` run ends with its turn: the
//       prompt's foreground-wait branch); modelOf and the redo escalation stay Claude's
//   node slice-session.ts redo <topic> <n> <why> [--plan <file>]
//       readies a slice whose plan model is sonnet for its Opus rerun (RISA-2117,
//       RISA-2851; WHY: a slice-redo.ts REDO_WHYS reason): stops its headless session if
//       live, commits the worktree's uncommitted work to the slice branch, tags its tip
//       sonnet-attempt/<topic>/<n> (nothing removes it: it marks where Sonnet stopped),
//       removes the slice's hand-off file (the attempt's last hand-off never reads as the
//       rerun's), then records the rerun; modelOf answers opus from then on. The worktree,
//       the branch and the slice's merges on the prd branch are kept: the Opus rerun
//       continues on them (commands/new.sh starts it with --continue on the kept
//       worktree), and a code-blocker rerun's fix merges on top. An Opus slice, or one
//       already rerun: prints that there is nothing to rerun, exits 3 and changes nothing.
//       A failure exits 1. --plan <file> reads the planned model from FILE: a side's
//       slice, whose plan is the home's (RISA-2877).
//       A code-blocker rerun first reads the review's blockers for the slice
//       (slice-redo.ts codeBlockerBrief; none recorded: it refuses, exit 1, before any
//       change) and writes them to its brief file (redoBriefPath), which its line names;
//       the start leads its prompt with that brief and removes it once started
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
import { describe } from "../roles/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { sliceFields } from "../build/slice-fields.ts";
import { isHeadless } from "./headless.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { accountEnv, accountKey, adapterFor } from "../providers/door.ts";
import { sliceAccount } from "../scheduling/account-choice.ts";
import { branchKinds, configPath, loadConfig, toolCommands } from "../config/config.ts";
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import { agentFor, headlessHere } from "./agent-cli.ts";
import {
  readRecord,
  readRecords,
  recordLive,
  rotatingNow,
  sessionIdOf,
  startHolder,
  writeRecord,
} from "./sessions.ts";
import { handoffPath } from "./slice-handoff.ts";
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
  const addendum = fragmentText("headless", wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map([["marker", handoffMarker(n)]]),
    on: new Set(),
  });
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
  // As it is named: the default folder named outright is an account of its own, none named is not.
  return env.CLAUDE_CONFIG_DIR || undefined;
}

/**
 * Stamps slice N of TOPIC's record in SESSIONS with its orchestrator's account (RISA-2733:
 * sliceAccount over the machine config's `accounts`, the prd-<topic> record and CONFIGDIR,
 * the folder configDirFor chose, by default over SESSIONS' records and ENV), so session.sh's claude-session (accountChoice, the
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
    // fallback: a machine config that doesn't load lists none: claude-session says so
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

/** Whether RECORD is a headless session's: headless.ts's, the one copy (RISA-3103). Pure. */
export { isHeadless };

/**
 * LINE, naming what the start waited on before it (WAITED, as commands/new.sh says it), when it waited. Pure.
 */
export const withWaits = (line: string, waited: string | undefined) =>
  waited?.trim() ? `${line} (after waiting ${waited.trim()})` : line;

/** The main checkout: RISA_MAIN, else the repo's first worktree from CWD. */
function mainCheckout(env: NodeJS.ProcessEnv, cwd = process.cwd()) {
  if (env.RISA_MAIN) return env.RISA_MAIN;
  const r = spawnSync("git", ["-C", cwd, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const first = r.status === 0 ? r.stdout.split("\n")[0]?.replace(/^worktree /, "") : "";
  if (!first) throw new Failure("not in a git repository");
  return first;
}

class Failure extends Error {}

/** Another session holds the slice (exit 3): nothing started, and no agent to spawn. */
class Held extends Error {}

/** The facts every verb uses. */
function where(topic: string, n: string, env: NodeJS.ProcessEnv = process.env) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(topic ?? "")) throw new Failure(`topic "${topic ?? ""}": not a topic`);
  if (!/^[0-9]+$/.test(n ?? "")) throw new Failure(`slice number "${n ?? ""}": digits`);
  const main = mainCheckout(env);
  const sessions = env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions");
  return { main, sessions, worktree: join(main, ".loops", `${topic}-${n}`), name: recordName(topic, n) };
}

/** Whether NAME's record in SESSIONS is live and headless. */
function liveHeadless(sessions: string, name: string) {
  const record = readRecord(sessions, name) as Record<string, any> | null;
  return !!record && isHeadless(record) && recordLive(record);
}

/** Whether slice N of TOPIC runs now as a session of its own; a topic or a number that is none never does. */
export function sliceRunsAlone(topic: string, n: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const { sessions, name } = where(topic, n, env);
    return liveHeadless(sessions, name);
  } catch (e) {
    if (e instanceof Failure) return false;
    throw e;
  }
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

/** The plans folder, relative to a checkout (`paths.plans`, of the config DIR reads). */
function plansFolder(dir: string): string {
  try {
    return loadConfig({ path: configPath(process.env, dir) }).config.paths?.plans || "plans";
  } catch {
    // fallback: a config that doesn't load names no plans folder: the default
    return "plans";
  }
}

/** The model a slice runs on with no plan to name one. */
const sliceModel = () => describe("slice", { when: "open" }).model.claude ?? "";

/** The slice's model from DIR's plan: opus with no plan; a bad Model fails. */
function planModel(worktree: string, topic: string, n: string) {
  return planFileModel(join(worktree, plansFolder(worktree), `${topic}-plan.md`), n);
}

/** Slice N's model from the plan file PLAN: opus with no file; a bad Model fails. */
function planFileModel(plan: string, n: string) {
  if (!existsSync(plan)) return sliceModel();
  let fields: ReturnType<typeof sliceFields>;
  try {
    fields = sliceFields(readFileSync(plan, "utf8"), n);
  } catch (e) {
    throw new Failure(`the plan's Model field: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (fields.errors.length) throw new Failure(`the plan's Model field: slice ${n}: ${fields.errors.at(-1)}`);
  return fields.model;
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

/** The CLI and model the machine config's `agents.slice` names; Claude with none, or a config that doesn't load. */
function sliceAgent() {
  try {
    return agentFor("slice", loadMachineConfig());
  } catch {
    // fallback: a machine config that doesn't load names no agent: the slice runs on Claude
    return agentFor("slice", null);
  }
}

type StartOpts = { continuing: boolean; brief: string | null; rotation?: boolean };

/**
 * `start`: the headless session, SAY printing its line once it is live. The private store's copy
 * of the brief goes after that line (a network call of seconds, at most STORE_TIMEOUT_S), so a
 * caller reads the start as soon as it happened (RISA-4485). A fresh start that failed drops it
 * too, so a later --continue never leads with an earlier attempt's; one that found the slice
 * held leaves it: it may be the holder's.
 */
function start(topic: string, n: string, opts: StartOpts, say: (line: string) => void) {
  const w = where(topic, n);
  const left: { drop: string | null } = { drop: null };
  try {
    say(launch(w, topic, n, opts, left));
  } catch (e) {
    if (e instanceof Held) left.drop = null;
    throw e;
  } finally {
    if (left.drop !== null) dropStored(w.main, w.name, left.drop);
  }
}

/** The start itself; returns its line. LEFT.drop: why the store's brief is to go after it, or null. */
function launch(
  w: ReturnType<typeof where>,
  topic: string,
  n: string,
  opts: StartOpts,
  left: { drop: string | null },
) {
  if (!existsSync(w.worktree)) throw new Failure(`no worktree ${w.worktree}`);
  const agent = sliceAgent();
  const refuseHeld = () => {
    const holder = startHolder(w.sessions, w.name, { rotation: opts.rotation });
    if (holder) throw new Held(holder);
  };
  refuseHeld();
  const draft = draftPath(w.main, w.name);
  let brief: string | null = null;
  // A rerun's brief (slice-redo.ts redoBriefPath): a fresh or a continuing start leads with it.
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
      } catch (e) {
        warn(`can't read the draft brief ${draft}: ${e instanceof Error ? e.message : String(e)}`);
        brief = null;
      }
    }
    if (brief === null) {
      brief = storedBrief(w.main, w.name);
      fromStore = brief !== null;
    }
  }
  if (existsSync(redoBrief)) {
    const text = readFileSync(redoBrief, "utf8");
    brief = brief ? `${text.trim()}\n\n${brief.trim()}\n` : text;
    fromRedo = true;
  }
  if (!opts.continuing) {
    rmSync(handoffPath(w.main, topic, n), { force: true });
    // A brief left from an earlier attempt never leads a later prompt.
    left.drop = "left there, a fresh start never reads it";
  }
  // A brief this start leads with isn't named again: it goes once the session starts.
  // prompt.sh's stderr is this command's as it is written (RISA-3527): a --continue prompt's
  // slot wait says so while it waits, and a failure's reason is above the line naming it.
  // A program that nothing left in the background wakes takes the foreground-wait branch.
  const promptEnv: Record<string, string | undefined> = {
    ...process.env,
    RISA_SLICE_HEADLESS: "1",
    ...(fromRedo ? { RISA_REDO_BRIEF_LED: "1" } : {}),
  };
  if (!adapterFor(agent.cli).can.background) delete promptEnv.RISA_SLICE_HEADLESS;
  const p = spawnSync(
    "bash",
    [join(HERE, "..", "prompt.sh"), "slice", topic, n, ...(opts.continuing ? ["--continue"] : [])],
    {
      cwd: w.worktree,
      // RISA_SLICE_HEADLESS: the prompt's check waits in the background on 75, as a headless
      // session is woken by the notification; a subagent's turn ending would end it (RISA-3695).
      env: promptEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  if (p.status !== 0 || !p.stdout.trim())
    throw new Failure(`prompt.sh slice ${topic} ${n} exited ${p.status ?? p.signal} (its stderr above)`);
  // The --continue prompt waits for a slice slot: a rotation's successor may be up by now.
  refuseHeld();
  const model = agent.cli !== DEFAULT_PROGRAM ? (agent.model ?? "") : modelOf(w.main, w.worktree, topic, n);
  const prompt = headlessPrompt({ prompt: p.stdout, brief, n });
  const configDir = configDirFor(readRecords(w.sessions), topic, process.env);
  let env: NodeJS.ProcessEnv = { ...process.env, RISA_SESSIONS_DIR: w.sessions };
  delete env.RISA_SLICE_WAITED;
  delete env.RISA_SLICE_SLOT_HELD;
  delete env.RISA_SLICE_ITEMS; // the prompt's, read above; new.sh removes the file
  const stamp = stampAccount(w.sessions, topic, n, { continuing: opts.continuing, configDir });
  env = accountEnv(env, stamp.dir === undefined ? configDir : stamp.dir);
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
      ...(agent.cli === DEFAULT_PROGRAM ? [] : ["--cli", agent.cli]),
      "--alone",
      opts.rotation ? "rotation" : "start",
      "--",
      "--model",
      model,
      prompt,
    ],
    { cwd: w.worktree, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (r.status === 3) throw new Held(lastLine(r.stderr));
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
    left.drop = "left there, only a --continue start under 24 hours reads it";
  // session.sh gives a slice with no Remote Control name its record name as --name:
  // the name SendMessage reaches it by.
  return `started headless: ${w.name} (${w.name}); spawn no agent for this slice`;
}

/** The headless stop of W's session, when its record is headless; a stop that fails on a live one throws. */
function stopHeadless(w: ReturnType<typeof where>) {
  const record = readRecord(w.sessions, w.name) as Record<string, any> | null;
  if (!isHeadless(record)) return;
  const s = spawnSync("node", [join(HERE, "headless.ts"), "stop", w.name], {
    env: { ...process.env, RISA_SESSIONS_DIR: w.sessions },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (s.status !== 0 && liveHeadless(w.sessions, w.name))
    throw new Failure(lastLine(s.stderr) || `headless stop exited ${s.status}`);
}

/** The id of W's live session, or "". */
function liveId(w: ReturnType<typeof where>) {
  const record = readRecord(w.sessions, w.name);
  return recordLive(record) ? sessionIdOf(record) : "";
}

/**
 * `restart`: the headless stop, then `start --continue`. WAS is the session live as the command
 * began: a rotation under way, or a live session that isn't WAS, holds the slice.
 */
function restart(topic: string, n: string, was: string | undefined, say: (line: string) => void) {
  const w = where(topic, n);
  const now = liveId(w);
  if (rotatingNow(w.sessions, w.name, readRecord(w.sessions, w.name)) || (now && now !== (was ?? now)))
    throw new Held(startHolder(w.sessions, w.name) ?? `${w.name} was just held by session ${now}`);
  stopHeadless(w);
  start(topic, n, { continuing: true, brief: null }, say);
}

/**
 * Slice N's plan model as PRD holds it: the slice worktree's plan, else PRD's checkout's,
 * else the plan file on the branch itself (the main checkout, on the trunk, has none).
 */
function prdPlanModel(w: ReturnType<typeof where>, prd: string, topic: string, n: string) {
  const dir = existsSync(w.worktree) ? w.worktree : checkedOutAt(w.main, prd);
  if (dir) return planModel(dir, topic, n);
  const text = gitOr(w.main, "show", `${prd}:${plansFolder(w.main)}/${topic}-plan.md`);
  if (text === null) return sliceModel();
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
    // fallback: its callers ask for a ref that may not exist (rev-parse --verify -q)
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
 * `redo`: readies slice N's Opus rerun on its kept worktree and branch (see the header);
 * returns its line. Throws NothingToRerun for an Opus slice or one already rerun, before any change.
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
  // The attempt's last hand-off (a rerun line, a step-up's, a reviewed one) isn't the rerun's;
  // a continuing start keeps the file, so it goes here.
  rmSync(handoffPath(w.main, topic, n), { force: true });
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
    ...(blockers
      ? [
          `its brief, ${blockers.id}'s blockers, is ${briefFile} (a headless start leads with it, the slice prompt names it)`,
        ]
      : []),
    `start it on opus: ${toolCommands().prd} slice ${topic} ${n}`,
  ].join("; ");
}

if (isMain(import.meta.url)) {
  const [cmd, topic, n, ...rest] = process.argv.slice(2);
  const usage =
    "usage: slice-session.ts start <topic> <n> [--continue] [--brief <file>] [--rotation] | restart <topic> <n> [--was <id>] | holder <topic> <n> | live <topic> <n> | redo <topic> <n> <why> [--plan <file>] | enabled";
  if (cmd === "enabled") {
    let kinds: string[] = [];
    try {
      const machine = loadMachineConfig();
      kinds = headlessHere(machine);
    } catch (e) {
      // A machine config that doesn't load lists nothing.
      warn(`can't load the machine config: ${e instanceof Error ? e.message : String(e)}`);
    }
    process.exitCode = (kinds as string[]).includes("slice") ? 0 : 1;
  } else if (cmd === "live") {
    try {
      const w = where(topic as string, n as string);
      process.exitCode = liveHeadless(w.sessions, w.name) ? 0 : 1;
    } catch (e) {
      warn(`live ${topic} ${n}: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    }
  } else if (cmd === "holder") {
    try {
      console.log(liveId(where(topic as string, n as string)));
    } catch (e) {
      console.error(`slice-session: ${e instanceof Error ? e.message : String(e)}`);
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
      const say = (line: string) => console.log(withWaits(line, process.env.RISA_SLICE_WAITED));
      if (cmd === "restart") {
        if (rest.length && !(rest.length === 2 && rest[0] === "--was")) throw new Failure(usage);
        restart(topic as string, n as string, rest[1], say);
      } else {
        const opts = { continuing: false, brief: null as string | null, rotation: false };
        for (let i = 0; i < rest.length; i++) {
          if (rest[i] === "--continue") opts.continuing = true;
          else if (rest[i] === "--rotation") opts.rotation = true;
          else if (rest[i] === "--brief" && rest[i + 1]) opts.brief = rest[++i] as string;
          else throw new Failure(usage);
        }
        start(topic as string, n as string, opts, say);
      }
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      const held = e instanceof Held;
      console.log(
        withWaits(
          held
            ? `nothing started: ${why}; spawn no agent for this slice`
            : `headless launch failed: ${why}; spawn its agent as usual`,
          process.env.RISA_SLICE_WAITED,
        ),
      );
      process.exitCode = held ? 3 : 1;
    }
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
}
