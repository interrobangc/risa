// new-front.ts: what commands/new.sh asks before and while it makes a worktree, a word a call. The rules are
// build's (build/new-rules.ts, new-start.ts, slot-wait.ts); new-first.ts and new-wait.ts read their facts and
// carry out; the script sequences.
//
// The lines for the user go to stdout and stderr as they come; what the script goes on with are `key=value`
// lines on fd 3, `checked=1` last: it makes nothing on an answer without it. Exit 1: refused (said on
// stderr), or anything that went wrong here; a read that ended the script under `set -e` ends this with the
// command's own words and exit.
//
// CLI (commands/new.sh's; never through bin/risa):
//   node new-front.ts first <flags> -- <the words after the topic>
//       every kind's refusals before its worktree, in order (build's newFirst). A slice stops at what it does
//       about a worktree that is there. fd 3: do=restart|continue|slice with n=, restart=1, continuing=1,
//       redo=, queue=<the waiting starts' folder>; or do=make with name=, branch=, base=, stack=0|1,
//       detached=1|ask; or say=n|redo alone: words the shell says itself (a missing slice number, a --redo
//       with no reason).
//   node new-front.ts slice <flags>
//       a slice's start past its first refusals (build's newSlice), the start's read in --sr. fd 3: do=make
//       with the above and model=, from_store=1, headless=, headless_warn=; or do=side with side_main=,
//       side_config=, side_topic=, side_prd=1 (its topic's worktree is still to make), side_opt= and
//       side_redo= (a word a line), side_plan=<the plan's text, in --sr>.
//   node new-front.ts wait --main <main> --loops <.loops> --topic <topic> --n <n> --queue <folder> --pid <the script's>
//       the wait for a slice slot (build's waitAtStart). fd 3: said=1 when it waited, waited=<seconds>,
//       max=<the longest wait, in seconds>.
//   node new-front.ts add <flags>
//       the worktree's adding (build's worktreeAdd): a branch that is there checked out (an old hotfix branch
//       moved first), else cut from its base (a side's slice: its behind base forwarded first), or detached;
//       then a slice's start in the run log. Its exit is git's.
//   node new-front.ts row-flags          `prd show --json` on stdin: the row's flags by commas, - for none
//   node new-front.ts plan-home <topic>  prints 1 when the topic's plans live in the store (a planner's
//                                        checkout is then detached); run on the backlog's config
//
// The flags, each `--key value`: --main --loops --kind --topic --trunk --prefixes "<prd> <slice> <plan> <hotfix>"
// --prd-cmd --project --plans <paths.plans> --self <tool.self> [--planning 1] [--stack-hook 1] [--base B]
// [--stack 0|1] [--plan-file F] [--restart 1] [--continue 1] [--slot N]; a prd's --prd-count --max-prds
// --max-from; a slice's --n --redo --sr <dir> --allow <file> --usage <dir>; add's --name --dir --branch
// --base --base-opt [--detached 1].
import { readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { newRules, newStart } from "../build/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { runLogIn } from "../shared/run-log-path.ts";
import { type Asked, Ended, message } from "./rm-read.ts";

/** A refusal: its lines, nothing made. */
class Refused extends Error {
  lines: string[];
  constructor(lines: string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

/** `--key value` pairs up to a `--` alone, then the words after it; an unknown shape throws. */
export function parseAsked(args: string[]): { asked: Asked; rest: string[] } {
  const asked: Asked = {};
  const end = args.indexOf("--");
  const flags = end < 0 ? args : args.slice(0, end);
  for (let i = 0; i < flags.length; i += 2) {
    const [key = "", value] = [flags[i], flags[i + 1]];
    if (!key.startsWith("--") || value === undefined) throw new Error(`usage: unknown argument ${key}`);
    asked[key.slice(2)] = value;
  }
  return { asked, rest: end < 0 ? [] : args.slice(end + 1) };
}

type Made = { name: string; branch: string; base: string; stack: string; detached: "yes" | "no" | "ask" };

const made = (m: Made) => [
  "do=make",
  `name=${m.name}`,
  `branch=${m.branch}`,
  `base=${m.base}`,
  `stack=${m.stack}`,
  ...(m.detached === "no" ? [] : [`detached=${m.detached === "yes" ? "1" : "ask"}`]),
];

// Each word loads only what it reads: a start is a handful of these, each its own Node.

/** `first`: the answer's lines. */
async function first(a: Asked, rest: string[], env: NodeJS.ProcessEnv): Promise<string[]> {
  const { firstFacts } = await import("./new-first.ts");
  const found = newStart().newFirst(firstFacts(a, rest, env));
  if ("refuse" in found) throw new Refused(found.refuse);
  if ("missing" in found) return [`say=${found.missing}`];
  if (found.does === "make") {
    // A prd/, plan/ or hotfix worktree on the trunk is cut from origin's, fetched now (fleet-reconciler).
    const onTrunk = !a.base && found.base === a.trunk && ["prd", "plan", "hotfix"].includes(a.kind ?? "");
    if (!onTrunk) return [...made(found), "checked=1"];
    const { originBase } = await import("./new-first.ts");
    let base: string;
    try {
      base = originBase(a);
    } catch (e) {
      throw new Refused([(e as Error).message]);
    }
    return [...made({ ...found, base }), "checked=1"];
  }
  const { sliceQueue } = await import("../scheduling/door.ts");
  return [
    `do=${found.does}`,
    `n=${found.n}`,
    ...(found.restart ? ["restart=1"] : []),
    ...(found.continuing ? ["continuing=1"] : []),
    `redo=${found.redo}`,
    `queue=${sliceQueue(env, a.loops ?? "")}`,
    "checked=1",
  ];
}

/** `slice`: the answer's lines. */
async function slice(a: Asked, env: NodeJS.ProcessEnv): Promise<string[]> {
  const { sideOf, sliceFacts } = await import("./new-first.ts");
  const found = newStart().newSlice(sliceFacts(a, env));
  if ("refuse" in found) throw new Refused(found.refuse);
  if (found.does === "side") {
    const lines = sideOf(a, found.repo);
    const plan = join(a.sr ?? "", "side-plan.md");
    writeFileSync(plan, `${found.text}\n`);
    return ["do=side", ...lines, `side_plan=${plan}`, "checked=1"];
  }
  return [
    ...made(found),
    `model=${found.model}`,
    ...(found.fromStore ? ["from_store=1"] : []),
    `headless=${found.headless}`,
    `headless_warn=${found.headlessWarn}`,
    "checked=1",
  ];
}

/** `add`: the worktree added, and a slice's start in the run log (which never fails it). */
async function add(a: Asked, env: NodeJS.ProcessEnv) {
  const { addFacts, addWorktree } = await import("./new-first.ts");
  const how = newRules().worktreeAdd(addFacts(a));
  if ("refuse" in how) throw new Refused([how.refuse]);
  addWorktree(a.main ?? "", how.add);
  if (a.kind !== "slice") return;
  // The number as the run log's own command read `slice:=<n>`: JSON, else the text.
  let n: unknown = a.n;
  try {
    n = JSON.parse(a.n ?? "");
  } catch {
    // fallback: not JSON (a number written with a zero first): kept as the text
  }
  const { appendEvent } = await import("../landing/door.ts");
  appendEvent(runLogIn(env, a.loops ?? ""), "slice-start", {
    name: a.name,
    branch: a.branch,
    slice: n,
    base: a.base,
  });
}

/** `plan-home`: 1 when TOPIC's plans live in the store. */
async function planHomeWord(topic: string) {
  const { loadConfig } = await import("../config/config.ts");
  const { planHome } = await import("../planning/door.ts");
  if (newRules().homeDetaches(planHome(loadConfig().config, topic))) console.log("1");
}

if (isMain(import.meta.url)) {
  const [word = "", ...args] = process.argv.slice(2);
  const answer = (lines: string[]) => writeSync(3, lines.map((l) => `${l}\n`).join(""));
  try {
    if (word === "row-flags") {
      try {
        console.log(newRules().rowFlags(readFileSync(0, "utf8")));
      } catch (e) {
        console.error(`prd show: ${message(e)}`);
        process.exitCode = 1;
      }
    } else if (word === "plan-home") await planHomeWord(args[0] ?? "");
    else {
      const { asked, rest } = parseAsked(args);
      if (word === "first") answer(await first(asked, rest, process.env));
      else if (word === "slice") answer(await slice(asked, process.env));
      else if (word === "add") await add(asked, process.env);
      else if (word === "wait") {
        const { startWait } = await import("./new-wait.ts");
        const { slotWait } = await import("../build/door.ts");
        const { said, waited } = await startWait(asked, process.env);
        answer([
          ...(said ? ["said=1"] : []),
          `waited=${waited}`,
          `max=${slotWait().startLimits(process.env).max}`,
          "checked=1",
        ]);
      } else throw new Error(`usage: unknown word ${word}`);
    }
  } catch (e) {
    if (e instanceof Refused) for (const line of e.lines) writeSync(2, `${line}\n`);
    else if (!(e instanceof Ended))
      writeSync(2, `new: new-front.ts ${word} failed (${message(e)}); nothing was made\n`);
    process.exitCode = e instanceof Ended ? e.status : 1;
  }
}
