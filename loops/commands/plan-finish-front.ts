#!/usr/bin/env node
// The finish of a plan (landing's finishPlan), as land.sh and new.sh start it, with what landing may not
// know handed in: the asks, and the command that waits on one.
//
//   node commands/plan-finish-front.ts <topic> [--branch B] [--trunk T] [--repo R] [--skeptic-dir D] [--check]
//       finish TOPIC's plan; --check judges only, clearing nothing. Exit 1 with the
//       reason on stderr on a refusal, then a line `refusal-code: <code>` (RefusalCode) for
//       callers that branch on which refusal fired (RISA-3015); 3 (CARD_EXIT) on a card
//       refusal, 2 on a usage or read failure. A check whose finish would change nothing
//       (no draft, no card, no plans leak to judge) ends its stdout with IDLE_LINE, so
//       land.sh starts no second process for it (RISA-3465).
//   node commands/plan-finish-front.ts --start <topic> [--skeptic-dir D]   stamp the draft's start
//       (review/door.ts markPlanStart).
// The skeptic dir is --skeptic-dir, else review/door.ts's skepticDir for the main checkout; the backlog is this tool's (`backlog-front.ts`, run in --repo).
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { loadConfig } from "../config/config.ts";
import "../config/config-or-exit.ts";
import { finishPlan, finishSays } from "../landing/door.ts";
import { SkepticError, markPlanStart, skepticDir as defaultSkepticDir } from "../review/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { askPort, askWaitCommand, asksDir } from "./card-facts.ts";

/** The main checkout, from the worktree list of the current directory. */
const mainCheckout = () => {
  const out = execFileSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" });
  return out.split("\n")[0].replace(/^worktree /, "");
};

function main(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      branch: { type: "string" },
      trunk: { type: "string" },
      repo: { type: "string" },
      "skeptic-dir": { type: "string" },
      check: { type: "boolean" },
      start: { type: "string" },
    },
  });
  const skepticDir = values["skeptic-dir"] || defaultSkepticDir(mainCheckout);
  if (values.start) {
    markPlanStart(skepticDir, values.start);
    return 0;
  }
  const [topic] = positionals;
  if (!topic || positionals.length > 1) {
    console.error(
      "usage: plan-finish-front.ts <topic> [--branch B] [--trunk T] [--repo R] [--skeptic-dir D] [--check] | --start <topic>",
    );
    return 2;
  }
  const repo = values.repo ?? process.cwd();
  const result = finishPlan({
    topic,
    branch: values.branch ?? null,
    config: loadConfig().config,
    repo,
    ...(values.trunk ? { trunk: values.trunk } : {}),
    skepticDir,
    check: values.check ?? false,
    asks: () => askPort(asksDir(process.env, repo)),
    waitLine: askWaitCommand,
  });
  const said = finishSays(topic, result);
  for (const line of said.err) console.error(line);
  for (const line of said.out) console.log(line);
  return said.code;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof SkepticError ? e.message : `plan-finish: ${(e as Error).message}`);
    process.exitCode = 2;
  }
}
