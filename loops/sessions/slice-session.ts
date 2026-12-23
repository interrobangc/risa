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
//   configDirFor(records, topic, env)  the Claude config folder it runs under: the
//       prd-<topic> record's configDir (one folder keeps SendMessage working
//       between the orchestrator and the slice), else CLAUDE_CONFIG_DIR (or
//       undefined: Claude Code's default)
//   stampAccount(sessions, topic, n, { continuing, configDir, env })  the slice's record
//       stamped with its orchestrator's account (account-choice.ts sliceAccount: the prd-<topic>
//       record's account, else the one whose folder is configDirFor's; RISA-2733), so session.sh's
//       claude-session opens it, and each --continue and --restart of it, on that folder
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
//       brief (redo-log.ts redoBriefPath), fresh or --continue, leads the prompt and is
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
//       the id of the slice's live session (record.ts sessionIdOf), or an empty line
//   node slice-session.ts live <topic> <n>
//       exit 0 when the slice's record is live and headless, else 1; prints nothing
//   node slice-session.ts enabled
//       exit 0 when the machine config's `headless` lists `slice`, or its `agents.slice` is
//       codex (codex-adapter-later), else 1. A codex slice starts through session.sh
//       --headless --cli codex with the role's model, the same prompt, brief and continue
//       prompt, and no RISA_SLICE_HEADLESS (a `codex exec` run ends with its turn: the
//       prompt's foreground-wait branch); modelOf and the redo escalation stay Claude's
//   node slice-session.ts redo <topic> <n> <why> [--plan <file>]
//       readies the slice for its rerun (build/redo.ts) and prints its line. Nothing to rerun: says
//       so, exits 3 and changes nothing. A failure exits 1.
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
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import {
  agentFor,
  dropRecord,
  headlessHere,
  readRecord,
  readRecords,
  rotatingNow,
  startHolder,
  writeRecord,
} from "./door.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { accountEnv, accountKey, adapterFor } from "../providers/door.ts";
import { sliceAccount } from "../scheduling/account-choice.ts";
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import { handoffPath } from "../build/handoff.ts";
import { NothingToRerun, redo } from "../build/redo.ts";
import { redoBriefPath } from "../build/redo-log.ts";
import { Failure, lastLine } from "../build/slice-git.ts";
import { liveHeadless, liveId, stopHeadless, where } from "../build/slice-live.ts";
import { modelOf } from "../build/slice-model.ts";
import { handoffMarker, recordName } from "../build/slice-name.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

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

/**
 * LINE, naming what the start waited on before it (WAITED, as commands/new.sh says it), when it waited. Pure.
 */
export const withWaits = (line: string, waited: string | undefined) =>
  waited?.trim() ? `${line} (after waiting ${waited.trim()})` : line;

/** Another session holds the slice (exit 3): nothing started, and no agent to spawn. */
class Held extends Error {}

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
  // A rerun's brief (redo-log.ts redoBriefPath): a fresh or a continuing start leads with it.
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
    if (stamp.made) dropRecord(w.sessions, w.name);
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
