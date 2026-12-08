#!/usr/bin/env node
// The slice launcher (RISA-912): a slice run as its own headless session
// (session.sh --headless, kind slice, record slice-<topic>-<n>) in its worktree,
// in place of a subagent inside the orchestrator's session. new.sh slice runs it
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
//   node slice-session.mjs start <topic> <n> [--continue] [--brief <file>]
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
//       <RISA_SLICE_WAITED>)` when new.sh says what it waited on before the worktree
//       (the slice budget, the load gate), so a caller keeping only the last line
//       reads it (RISA-2275).
//   node slice-session.mjs restart <topic> <n>
//       `headless.mjs stop <name>` (a stop that fails on a live session exits 1),
//       then `start --continue`
//   node slice-session.mjs live <topic> <n>
//       exit 0 when the slice's record is live and headless, else 1; prints nothing
//   node slice-session.mjs enabled
//       exit 0 when the machine config's `headless` lists `slice`, else 1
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
import { isMain } from "./is-main.mjs";
import { sliceAccount } from "./account.mjs";
import { accountKey } from "./host.mjs";
import { accountsOf, headlessKinds, loadMachineConfig } from "./machine.mjs";
import { isLive, processOf, readRecord, readRecords, writeRecord } from "./sessions.mjs";
import { handoffPath } from "./slice-handoff.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The first line of a headless slice's final hand-off. */
export const handoffMarker = (/** @type {number | string} */ n) => `Hand-off: slice ${n}`;

/**
 * The headless slice's first prompt: the brief (when given), the slice prompt, the addendum. Pure.
 * @param {{ prompt: string, brief?: string | null, n: number | string }} parts
 */
export function headlessPrompt({ prompt, brief, n }) {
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
export const recordName = (/** @type {string} */ topic, /** @type {number | string} */ n) =>
  `slice-${topic}-${n}`;

/**
 * The Claude config folder the slice runs under: the orchestrator record's, else ENV's. Pure.
 * @param {{ name: string, record: Record<string, any> | null }[]} records
 * @param {string} topic
 * @param {Record<string, string | undefined>} env
 * @returns {string | undefined}
 */
export function configDirFor(records, topic, env) {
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
 * @param {string} sessions @param {string} topic @param {number | string} n
 * @param {{ continuing: boolean, configDir?: string, env?: Record<string, string | undefined> }} opts
 * @returns {{ dir: string | null | undefined, made: boolean }}
 */
export function stampAccount(
  sessions,
  topic,
  n,
  { continuing, env = process.env, configDir = configDirFor(readRecords(sessions), topic, env) },
) {
  let accounts = [];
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

/** Whether RECORD is a headless session's (session.sh writes the string "true"). Pure. */
export const isHeadless = (/** @type {Record<string, any> | null | undefined} */ record) =>
  record?.headless === true || record?.headless === "true";

/**
 * LINE, naming what the start waited on before it (WAITED, as new.sh says it), when it waited. Pure.
 * @param {string} line
 * @param {string | undefined} waited
 */
export const withWaits = (line, waited) =>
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
function where(/** @type {string} */ topic, /** @type {string} */ n) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(topic ?? "")) throw new Failure(`topic "${topic ?? ""}": not a topic`);
  if (!/^[0-9]+$/.test(n ?? "")) throw new Failure(`slice number "${n ?? ""}": digits`);
  const main = mainCheckout();
  const sessions = process.env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions");
  return { main, sessions, worktree: join(main, ".loops", `${topic}-${n}`), name: recordName(topic, n) };
}

/** Whether NAME's record in SESSIONS is live and headless. */
function liveHeadless(/** @type {string} */ sessions, /** @type {string} */ name) {
  const record = /** @type {Record<string, any> | null} */ (readRecord(sessions, name));
  return !!record && isHeadless(record) && isLive(record, processOf(record.pid ?? 0));
}

/** The last line of OUT that says something, without a `headless: ` or `session.sh: ` lead. */
const lastLine = (/** @type {string} */ out) =>
  (
    out
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1) ?? ""
  ).replace(/^(?:headless|session\.sh):\s*/, "");

/** The slice's model from the worktree's plan: opus with no plan; a bad Model fails. */
function modelOf(/** @type {string} */ worktree, /** @type {string} */ topic, /** @type {string} */ n) {
  const got = spawnSync("node", [join(HERE, "config.mjs"), "get", "paths.plans"], {
    cwd: worktree,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const plans = (got.status === 0 && got.stdout.trim()) || "plans";
  const plan = join(worktree, plans, `${topic}-plan.md`);
  if (!existsSync(plan)) return "opus";
  const r = spawnSync("node", [join(HERE, "slice-fields.mjs"), n, plan, "--get", "model"], {
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Failure(`the plan's Model field: ${lastLine(r.stderr) || "unreadable"}`);
  return r.stdout.trim() || "opus";
}

/** The brief home's cap on each store call, in seconds (the whole call: clone, fetch, push). */
const STORE_TIMEOUT_S = 20;

/** Where `rotate --self --brief-path` drafts NAME's brief. */
const draftPath = (/** @type {string} */ main, /** @type {string} */ name) =>
  join(main, ".loops", ".briefs", `${name}.md`);

/**
 * The brief home's CLI (store/brief-home.ts) from the main checkout, capped at
 * STORE_TIMEOUT_S: its exit code and its last line.
 * @param {string} main
 * @param {string[]} args
 */
function briefHome(main, args) {
  const r = spawnSync(
    "node",
    [join(HERE, "store", "brief-home.ts"), ...args, "--timeout", String(STORE_TIMEOUT_S)],
    {
      cwd: main,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return { code: r.status ?? 1, why: lastLine(`${r.stdout ?? ""}\n${r.stderr ?? ""}`) || `exit ${r.status}` };
}

/** One warning line about the private store; the launch goes on. */
const warn = (/** @type {string} */ line) => process.stderr.write(`slice-session: ${line}\n`);

/** Drops NAME's brief in the private store; a failure warns (no store: nothing). */
function dropStored(/** @type {string} */ main, /** @type {string} */ name, /** @type {string} */ why) {
  const d = briefHome(main, ["drop", name]);
  if (d.code !== 0 && d.code !== 2)
    warn(`couldn't drop ${name}'s brief in the private store (${d.why}); ${why}`);
}

/**
 * NAME's pending brief in the private store (under 24 hours), or null: none, no
 * store, or a store that failed (which warns).
 * @param {string} main
 * @param {string} name
 * @returns {string | null}
 */
function storedBrief(main, name) {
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
function start(
  /** @type {string} */ topic,
  /** @type {string} */ n,
  /** @type {{ continuing: boolean, brief: string | null }} */ opts,
) {
  const w = where(topic, n);
  if (!existsSync(w.worktree)) throw new Failure(`no worktree ${w.worktree}`);
  if (liveHeadless(w.sessions, w.name)) throw new Failure(`${w.name} is already live: restart it`);
  const draft = draftPath(w.main, w.name);
  let brief = null;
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
  if (!opts.continuing) {
    rmSync(handoffPath(w.main, topic, n), { force: true });
    // A brief left from an earlier attempt never leads a later prompt.
    dropStored(w.main, w.name, "left there, a fresh start never reads it");
  }
  const p = spawnSync(
    "bash",
    [join(HERE, "prompt.sh"), "slice", topic, n, ...(opts.continuing ? ["--continue"] : [])],
    { cwd: w.worktree, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (p.status !== 0 || !p.stdout.trim())
    throw new Failure(`prompt.sh slice ${topic} ${n}: ${lastLine(p.stderr) || `exit ${p.status}`}`);
  const model = modelOf(w.worktree, topic, n);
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
  // The fresh session has its brief: the store's copy goes (rotate-into.sh drops its own --brief's).
  if (opts.continuing && !opts.brief && (fromStore || fromDraft))
    dropStored(w.main, w.name, "left there, only a --continue start under 24 hours reads it");
  // session.sh gives a slice with no Remote Control name its record name as --name:
  // the name SendMessage reaches it by.
  return `started headless: ${w.name} (${w.name}); spawn no agent for this slice`;
}

/** `restart`: the headless stop, then `start --continue`. */
function restart(/** @type {string} */ topic, /** @type {string} */ n) {
  const w = where(topic, n);
  const record = /** @type {Record<string, any> | null} */ (readRecord(w.sessions, w.name));
  if (isHeadless(record)) {
    const s = spawnSync("node", [join(HERE, "headless.mjs"), "stop", w.name], {
      env: { ...process.env, RISA_SESSIONS_DIR: w.sessions },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (s.status !== 0 && liveHeadless(w.sessions, w.name))
      throw new Failure(lastLine(s.stderr) || `headless stop exited ${s.status}`);
  }
  return start(topic, n, { continuing: true, brief: null });
}

if (isMain(import.meta.url)) {
  const [cmd, topic, n, ...rest] = process.argv.slice(2);
  const usage =
    "usage: slice-session.mjs start <topic> <n> [--continue] [--brief <file>] | restart <topic> <n> | live <topic> <n> | enabled";
  if (cmd === "enabled") {
    let kinds = [];
    try {
      kinds = headlessKinds(loadMachineConfig());
    } catch {
      /* a machine config that doesn't load lists nothing */
    }
    process.exitCode = /** @type {string[]} */ (kinds).includes("slice") ? 0 : 1;
  } else if (cmd === "live") {
    try {
      const w = where(/** @type {string} */ (topic), /** @type {string} */ (n));
      process.exitCode = liveHeadless(w.sessions, w.name) ? 0 : 1;
    } catch {
      process.exitCode = 1;
    }
  } else if (cmd === "start" || cmd === "restart") {
    try {
      let line;
      if (cmd === "restart") {
        if (rest.length) throw new Failure(usage);
        line = restart(/** @type {string} */ (topic), /** @type {string} */ (n));
      } else {
        const opts = { continuing: false, brief: /** @type {string | null} */ (null) };
        for (let i = 0; i < rest.length; i++) {
          if (rest[i] === "--continue") opts.continuing = true;
          else if (rest[i] === "--brief" && rest[i + 1]) opts.brief = /** @type {string} */ (rest[++i]);
          else throw new Failure(usage);
        }
        line = start(/** @type {string} */ (topic), /** @type {string} */ (n), opts);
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
