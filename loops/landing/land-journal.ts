// The landing journal: one small record per landing in the main checkout's
// .loops/.landing/ (RISA_LANDING_DIR moves it; tests always do), written by
// land.sh before each step and removed at the end, so a landing cut off midway
// (a crash, a restart, a usage limit) says how far it got. Git wins: the record
// says where to look, git and GitHub say what happened.
//
// Steps, in order (the record names the one about to run):
//   the PR path     push, merge (gh pr merge), mark, to-test, notice, dev-sync, flakes, splits, end
//   the local path  merge (git merge --no-ff), mark, to-test, notice, flakes, splits, end
// mark is the skeptic store's "landed" mark; flakes files the gate's flakes; splits
// files the split items for files the merge pushed past the line limit.
//
// decide(record, facts) → finish (run the steps from `from` on), undo (nothing
// merged: drop the record, abort the recorded local merge when `abort`, and the
// branch goes through `land` and its gates again), done (nothing left) or ask.
// It never reruns a merge, and it aborts a merge only when MERGE_HEAD is the
// recorded tip.
//
// The command, for land.sh: the record of BRANCH, through the journal store
// (journal-store.ts journalOf: the hub or the folder; ROOT the main checkout's .loops,
// the folder's parent when RISA_LANDING_DIR is unset):
//   node land-journal.ts step --branch B [--root R] <step> [key=value…]   record the step
//   node land-journal.ts note --branch B [--root R] key=value…            add fields, the step kept
//   node land-journal.ts fields --branch B [--root R]    the record, key\0value\0…; none: exit 1
//   node land-journal.ts decide --branch B [--root R] [--merge-head SHA] [--dev-has 0|1]
//       [--origin-has 0|1] [--pr open|merged|closed|unknown] [--running 0|1]
//       → four lines: the action, the step to finish from, 1 to abort the merge, why
//   node land-journal.ts drop --branch B [--root R]      remove the record
//   node land-journal.ts has --branch B [--root R]       exit 0 a record, 1 none
//   node land-journal.ts list [--root R]                 the records, as JSON
// A journal that can't be read or written (the hub down, a record unreadable): its
// error on stderr, exit 3, never read as "no record". A usage error or a config that
// doesn't load: exit 2.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ConfigError, loadConfig } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { journalOf } from "./journal-store.ts";

export const PR_STEPS = ["push", "merge", "mark", "to-test", "notice", "dev-sync", "flakes", "splits", "end"];
export const LOCAL_STEPS = ["merge", "mark", "to-test", "notice", "flakes", "splits", "end"];

/** The steps of a landing's path. */
export const stepsOf = (path: string): string[] | null =>
  path === "pr" ? PR_STEPS : path === "local" ? LOCAL_STEPS : null;

export type JournalRecord = {
  branch?: string;
  path?: string;
  tip?: string;
  step?: string;
  [key: string]: unknown;
};
export type Facts = {
  /** the main checkout's MERGE_HEAD, or null */
  mergeHead?: string | null;
  /** the local dev holds the recorded tip */
  devHas?: boolean;
  /** origin/dev holds it (null: unknown) */
  originHas?: boolean | null;
  /** the PR's state (the PR path) */
  pr?: "open" | "merged" | "closed" | "unknown" | null;
  /** the landing (or a resume) that wrote it is still alive */
  running?: boolean;
};
export type Decision = {
  action: "finish" | "undo" | "done" | "ask";
  why: string;
  from?: string;
  abort?: boolean;
};

/** What a resume does with a landing's record, given what git and GitHub say. */
export function decide(record: JournalRecord | null, facts: Facts): Decision {
  if (!record) return { action: "done", why: "no landing journal: nothing was cut off" };
  const steps = stepsOf(String(record.path ?? ""));
  if (!steps) return { action: "ask", why: `the journal names an unknown path (${String(record.path)})` };
  const step = String(record.step ?? "");
  const at = steps.indexOf(step);
  if (at < 0) return { action: "ask", why: `the journal names an unknown step (${step || "none"})` };
  if (!record.tip) return { action: "ask", why: "the journal names no tip" };
  if (facts.running)
    return { action: "ask", why: "the landing (or a resume) that wrote the journal is still running" };
  if (step === "end") return { action: "done", why: "every step ran; only the journal was left" };
  const tip = String(record.tip);
  const pr = record.path === "pr";
  const merged = pr ? facts.originHas === true || facts.pr === "merged" : facts.devHas === true;

  if (facts.mergeHead) {
    if (!pr && step === "merge" && facts.mergeHead === tip && !facts.devHas)
      return {
        action: "undo",
        abort: true,
        why: `the local merge of ${tip.slice(0, 7)} was cut off: aborting it`,
      };
    return {
      action: "ask",
      why: `the main checkout is mid-merge of ${facts.mergeHead.slice(0, 7)}, which isn't this landing's merge: never aborted`,
    };
  }

  const mergeAt = steps.indexOf("merge");
  if (at <= mergeAt) {
    if (merged)
      return {
        action: "finish",
        from: steps[mergeAt + 1],
        why: "the merge went in: finishing the steps after it",
      };
    if (!pr) return { action: "undo", why: "dev doesn't have the branch: nothing merged" };
    if (facts.pr === "open")
      return { action: "undo", why: "the PR is still open and unmerged: nothing landed" };
    if (facts.pr === "closed") return { action: "ask", why: "the PR is closed without a merge" };
    return {
      action: "ask",
      why: "GitHub's state of the PR is unknown, and origin/dev doesn't have the branch",
    };
  }

  if (!merged)
    return {
      action: "ask",
      why: pr
        ? `the journal is past the merge (at ${step}), but neither GitHub nor origin/dev shows it`
        : `the journal is past the merge (at ${step}), but dev doesn't have the branch`,
    };
  if (pr && !facts.devHas && at > steps.indexOf("dev-sync"))
    return {
      action: "finish",
      from: "dev-sync",
      why: "merged on GitHub, but dev lacks it: syncing dev again",
    };
  return {
    action: "finish",
    from: step,
    why: pr && !facts.devHas ? "merged on GitHub with no dev sync yet" : `merged: finishing from ${step}`,
  };
}

/** The record in FILE, or null when there is none or it can't be read. */
export function readRecord(file: string): JournalRecord | null {
  try {
    const r = JSON.parse(readFileSync(file, "utf8"));
    return r && typeof r === "object" && !Array.isArray(r) ? r : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`land-journal: reading ${file} failed: ${(e as Error).message}`);
    return null;
  }
}

/**
 * The record in FILE, or null when there is none; a record there that can't be read
 * throws (the journal store's get: never "no landing").
 */
export function loadRecord(file: string): JournalRecord | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`the landing journal ${file} can't be read (${(e as Error).message})`, { cause: e });
  }
  let r: unknown;
  try {
    r = JSON.parse(text);
  } catch (e) {
    throw new Error(`the landing journal ${file} isn't JSON (${(e as Error).message})`, { cause: e });
  }
  if (!r || typeof r !== "object" || Array.isArray(r))
    throw new Error(`the landing journal ${file} holds no record`);
  return r as JournalRecord;
}

/** NEXT written to FILE atomically (a temp file renamed in). */
function writeRecord(file: string, next: JournalRecord): JournalRecord {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
  renameSync(tmp, file);
  return next;
}

/**
 * Record STEP in FILE, with extra fields, atomically (a temp file renamed in).
 */
export function recordStep(
  file: string,
  step: string,
  fields: { [key: string]: unknown } = {},
  now: Date = new Date(),
): JournalRecord {
  const before = readRecord(file) ?? { started: now.toISOString() };
  return writeRecord(file, { ...before, ...fields, step, at: now.toISOString() });
}

/** Add FIELDS to the record in FILE, its step left as it is, atomically. */
export function noteRecord(
  file: string,
  fields: { [key: string]: unknown },
  now: Date = new Date(),
): JournalRecord {
  return writeRecord(file, { ...(readRecord(file) ?? { started: now.toISOString() }), ...fields });
}

/** Every record in DIR (each *.json), with its file. */
export function listRecords(dir: string): (JournalRecord & { file: string })[] {
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((f: string) => f.endsWith(".json"))
      .sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`land-journal: listing ${dir} failed: ${(e as Error).message}`);
    return [];
  }
  return names.flatMap((f) => {
    const r = readRecord(join(dir, f));
    return r ? [{ ...r, file: join(dir, f) }] : [];
  });
}

const USAGE =
  "usage: land-journal.ts step|note|fields|decide|drop|has --branch B [--root R] … | list [--root R]";

/** key=value words as fields. */
const pairsOf = (words: string[]) => {
  const fields: { [key: string]: string } = {};
  for (const p of words) {
    const i = p.indexOf("=");
    if (i > 0) fields[p.slice(0, i)] = p.slice(i + 1);
  }
  return fields;
};

/** The command; returns the exit code. */
export function main(
  argv: string[],
  io: {
    env?: NodeJS.ProcessEnv;
    out?: (s: string) => void;
    err?: (s: string) => void;
    config?: Record<string, any>;
    store?: any;
  } = {},
): number {
  const { env = process.env } = io;
  const out = io.out ?? ((s: string) => void process.stdout.write(s));
  const err = io.err ?? ((s: string) => void process.stderr.write(`${s}\n`));
  const [cmd, ...rest] = argv;
  const opts: Record<string, string> = {};
  const words: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--branch" || a === "--root") opts[a.slice(2)] = rest[++i] ?? "";
    else if (cmd === "decide" && a.startsWith("--")) opts[a.slice(2)] = rest[++i] ?? "";
    else words.push(a);
  }
  const usage = (why = "") => {
    err(why ? `land-journal: ${why}\n${USAGE}` : USAGE);
    return 2;
  };
  if (!["step", "note", "fields", "decide", "drop", "has", "list"].includes(cmd)) return usage();
  const branch = opts.branch ?? "";
  if (cmd !== "list" && !branch) return usage(`${cmd} needs --branch`);
  let config = io.config;
  if (!config)
    try {
      config = loadConfig({ env }).config;
    } catch (e) {
      if (e instanceof ConfigError) {
        err(`land-journal: ${e.problems.join("; ")}`);
        return 2;
      }
      err(`land-journal: ${e instanceof Error ? e.message : String(e)}`);
      return 3;
    }
  // Every error from here is 3, never 1 (`has`'s "no record"): a crash isn't "no landing" (RISA-4185).
  try {
    const journal = journalOf({ config, store: io.store, env, root: opts.root || undefined });
    if (cmd === "step") {
      const [step, ...pairs] = words;
      if (!step) return usage("step needs the step");
      journal.step(branch, step, pairsOf(pairs));
    } else if (cmd === "note") {
      if (!words.length) return usage("note needs key=value fields");
      journal.note(branch, pairsOf(words));
    } else if (cmd === "fields") {
      const r = journal.get(branch);
      if (!r) return 1;
      out(
        Object.entries(r)
          .map(([k, v]) => `${k}\0${String(v ?? "")}\0`)
          .join(""),
      );
    } else if (cmd === "decide") {
      const facts: Facts = {};
      if ("merge-head" in opts) facts.mergeHead = opts["merge-head"] || null;
      if ("dev-has" in opts) facts.devHas = opts["dev-has"] === "1";
      if ("origin-has" in opts)
        facts.originHas = opts["origin-has"] === "" ? null : opts["origin-has"] === "1";
      if ("pr" in opts) facts.pr = (opts.pr || "unknown") as Facts["pr"];
      if ("running" in opts) facts.running = opts.running === "1";
      const d = decide(journal.get(branch), facts);
      out([d.action, d.from ?? "", d.abort ? "1" : "", d.why].join("\n") + "\n");
    } else if (cmd === "drop") journal.drop(branch);
    else if (cmd === "has") return journal.get(branch) ? 0 : 1;
    else out(JSON.stringify(journal.list()) + "\n");
    return 0;
  } catch (e) {
    err(`land-journal: ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
