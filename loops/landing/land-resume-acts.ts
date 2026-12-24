#!/usr/bin/env node
// The program of `land --resume`: what a landing cut off midway left (its journal's record) against what
// git and GitHub say now, and then done, undone, or the step to finish from (land-journal.ts decide).
// land.sh starts it by run_phase, and runs what is left itself:
//
//   node landing/land-resume-acts.ts --out <file> --branch <b> --main <checkout> --loops <its .loops>
//       --trunk <t> --path pr|local --land-pid <land.sh's>
//
// Its values: `found` once there was a record; `ended`, the exit of a resume with nothing more to run (0,
// or 3 to ask the user, the record kept); else `step`, the record's, `from`, `path` and `closing`.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../config/config.ts";
import { ghRun } from "../config/host.ts";
import { isMain } from "../shared/is-main.mjs";
import type { JournalRecord } from "./journal-files.ts";
import { type Facts, decide } from "./land-journal.ts";
import { type Journal, journalOf } from "./journal-store.ts";
import { type PhaseResult, type Values, writePhase } from "./phase-result.ts";
import { gitIn } from "./phase-run.ts";

type Options = { branch: string; main: string; loops: string; trunk: string; path: string; landPid: string };

const say = (line: string) => console.log(line);
const warn = (line: string) => console.error(line);
const ended = (exit: 0 | 3, values: Values = {}): PhaseResult => ({
  outcome: "go",
  values: { ...values, ended: String(exit) },
});

/** Whether PID, a landing's or a resume's, is alive. */
function alive(pid: string): boolean {
  try {
    return process.kill(Number(pid), 0);
  } catch {
    // fallback: gone, no process id, or not this user's: not a landing that runs
    return false;
  }
}

/** The state of PR NUMBER as GitHub says it, or unknown. */
function prState(number: string, main: string): NonNullable<Facts["pr"]> {
  if (!number) return "unknown";
  const repo = ghRun(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { cwd: main });
  if (repo.code !== 0) return "unknown";
  const read = ghRun(["pr", "view", number, "-R", repo.out, "--json", "state", "-q", ".state"]);
  const state = read.code === 0 ? read.out.toLowerCase() : "";
  return state === "open" || state === "merged" || state === "closed" ? state : "unknown";
}

/** What git and GitHub say of RECORD's landing, on PATH; null when the checkout's git folder can't be read. */
function factsOf(record: JournalRecord, path: string, o: Options): Facts | null {
  const gitDir = gitIn(o.main)("rev-parse", "--absolute-git-dir");
  if (!gitDir) return null;
  const ask = gitIn(o.main, "ignore");
  const tip = String(record.tip ?? "");
  const holds = (ref: string) => tip !== "" && ask("merge-base", "--is-ancestor", tip, ref) !== null;
  const mergeHead = join(gitDir, "MERGE_HEAD");
  const pid = String(record.pid ?? "");
  const facts: Facts = {
    mergeHead: existsSync(mergeHead) ? readFileSync(mergeHead, "utf8").split("\n")[0] || null : null,
    devHas: holds(`refs/heads/${o.trunk}`),
    running: pid !== "" && pid !== o.landPid && alive(pid),
  };
  if (path !== "pr") return facts;
  const fetched = tip !== "" && ask("fetch", "--quiet", "origin", o.trunk) !== null;
  facts.originHas = fetched ? holds(`refs/remotes/origin/${o.trunk}`) : null;
  facts.pr = prState(String(record.number ?? ""), o.main);
  return facts;
}

export function resume(o: Options): PhaseResult {
  let prd: string;
  let journal: Journal;
  let record: JournalRecord | null;
  try {
    const { config } = loadConfig();
    prd = config.tool.prd;
    journal = journalOf({ config, env: process.env, root: o.loops });
    record = journal.get(o.branch);
  } catch (e) {
    const why = `land-journal: ${e instanceof Error ? e.message : String(e)}`;
    warn(`land: the landing journal of ${o.branch} can't be read (${why}): nothing changed`);
    warn("ask: nothing changed: ask the user");
    return ended(3);
  }
  if (!record) {
    say(`no cut-off landing of ${o.branch}: there's no landing journal, so nothing to finish or undo`);
    return ended(0);
  }
  const path = String(record.path ?? o.path);
  const found = { found: "1", path };
  const step = String(record.step ?? "");
  if (!step) {
    warn(`ask: the landing journal of ${o.branch} can't be read; nothing changed: ask the user`);
    return ended(3, found);
  }
  const tip = String(record.tip ?? "").slice(0, 7);
  say(
    `the landing of ${o.branch} was cut off at its ${step} step (the ${path || "unknown"} path, tip ${tip})`,
  );
  const facts = factsOf(record, path, o);
  if (!facts) {
    warn(
      `ask: git can't read ${o.main}; nothing changed and the landing journal of ${o.branch} stays: ask the user`,
    );
    return ended(3, found);
  }
  const { action, why, from = "", abort } = decide(record, facts);
  say(`${action}: ${why}`);
  if (action === "finish")
    return { outcome: "go", values: { ...found, step, from, closing: String(record.closing ?? "") } };
  if (action === "ask") {
    warn(`nothing changed and the landing journal of ${o.branch} stays: ask the user`);
    return ended(3, found);
  }
  if (abort) {
    if (gitIn(o.main)("merge", "--abort") === null) {
      warn(`couldn't abort the merge in ${o.main}; the journal stays: ask the user`);
      return ended(3, found);
    }
    say(`aborted the cut-off merge of ${tip} in ${o.main}`);
  }
  try {
    if (record.toTestBody) rmSync(String(record.toTestBody), { force: true });
  } catch (e) {
    warn(`warning: the report's draft stays (ignored): ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    journal.drop(o.branch);
  } catch (e) {
    const said = `land-journal: ${e instanceof Error ? e.message : String(e)}`;
    warn(`land: the landing journal of ${o.branch} couldn't be dropped (${said})`);
    return ended(3, found);
  }
  say(
    action === "done"
      ? "nothing left to do: the journal is gone"
      : `undone: nothing of ${o.branch} landed. Land it again with \`${prd} land\`: every refusal and gate runs again.`,
  );
  return ended(0, found);
}

if (isMain(import.meta.url)) {
  const text = { type: "string", default: "" } as const;
  const { values: v } = parseArgs({
    options: {
      ...{ out: text, branch: text, main: text, loops: text, trunk: text, path: text },
      "land-pid": text,
    },
  });
  writePhase(v.out, resume({ ...v, landPid: v["land-pid"] }));
}
