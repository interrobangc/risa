#!/usr/bin/env node
// The program that files Codex's findings below P1 on a branch's PR inside a landing (codex-late.ts, RISA-6054):
// pr-ready-acts.ts starts it where Codex's review, asked again after land's own sync, found some. The checks of
// check-and-land have passed by then, so what it files is what that call would have. Each is kept in the run log,
// for the report of a later call where this landing stops all the same.
//
//   node landing/codex-late-acts.ts --branch <b> --topic <t> --main <checkout>
//       a line each for what was filed and what holds; exit 0 when nothing is left that holds the landing, else 1
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { isMain } from "../shared/is-main.mjs";
import { failed } from "./check-answer.ts";
import { type RunCli, fileLate, findingsOf, lateOf } from "./codex-late.ts";
import { LANDING_TREE } from "./landing-ref.ts";
import { appendEvent, runLogPath } from "./run-log.ts";

const HERE = import.meta.dirname;
/** The longest one command may take: a landing holds the queue meanwhile. */
const LIMIT_MS = 120_000;

/** COMMAND with ARGS, ended at the limit. */
const run = (command: string, args: string[], env = process.env) => {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: LIMIT_MS, env });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr || r.error?.message || "" };
};

async function main(): Promise<number> {
  const text = { type: "string", default: "" } as const;
  const { values: v } = parseArgs({ options: { branch: text, topic: text, main: text } });
  const reviewed = (args: string[]) => run("bash", [join(HERE, "review.sh"), ...args]);
  const verdict = reviewed([v.branch, "--json"]);
  if (verdict.status !== 1) {
    console.error(
      `codex-late: ${v.branch}'s findings can't be read (exit ${verdict.status}): ${verdict.stderr.trim()}`,
    );
    return 1;
  }
  const said = JSON.parse(verdict.stdout);
  const findings = findingsOf(said);
  const risa = join(HERE, "..", "..", "bin", "risa");
  // The landing's worktree is no business of the backlog's.
  const { [LANDING_TREE]: _, ...plain } = process.env;
  const backlog: RunCli = async (args) => run(risa, ["--no-pin", "backlog", ...args], plain);
  const answer = await fileLate(
    failed(`${findings.length} finding(s)`, { findings, codexPasses: Number(said.passes) || 0 }),
    {
      ...{ branch: v.branch, name: v.branch, backlog, review: async (args) => reviewed(args) },
      say: (line) => console.error(line),
    },
  );
  const log = runLogPath(process.env, v.main);
  for (const filed of lateOf([answer])) {
    console.log(`Codex's finding below P1, not fixed here: ${filed.item}: ${filed.where}: ${filed.what}`);
    if (!appendEvent(log, "land-late", { topic: v.topic, branch: v.branch, ...filed }))
      console.error(`${log} can't be written: name ${filed.item} in the landing report yourself`);
  }
  for (const f of answer.findings) console.log(`holds the landing: ${f.where}: ${f.what}`);
  return answer.result === "passed" ? 0 : 1;
}

if (isMain(import.meta.url))
  try {
    process.exitCode = await main();
  } catch (e) {
    console.error(`codex-late: ${(e as Error).message}`);
    process.exitCode = 1;
  }
