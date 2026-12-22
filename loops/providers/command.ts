// The door's answers for shell callers:
//
//   node command.ts own-job [<pid>]
//       "<id> <program>" of the background session this shell runs in: its process is above this
//       one (and is PID, when given). Exit 1: none.
//   node command.ts stop-job <program> <id>
//       ends it by its program's own stop, never a signal: a signalled one is resumed by the
//       program's service (RISA-4382, RISA-4340). Exit 1, saying why, when the stop fails.
//   node command.ts answers <folder>
//       asks the default program one word, on the account a session of the repo at FOLDER gets: its
//       exit, 0 once it answers (127: it can't start; 2: the account can't be told, never the program's
//       own 2, which reads 1).
import { spawnSync } from "node:child_process";
import { isMain } from "../shared/is-main.mjs";
import { processTable } from "../shared/processes.ts";
import type { ProcTable } from "../shared/processes.ts";
import { claudeChoiceFor } from "./accounts.ts";
import { claudeBin, claudeEnv } from "./claude/home.ts";
import { ownJob } from "./processes.ts";
import { adapterFor } from "./registry.ts";

/** Whether PID is above FROM in TABLE. */
function above(pid: number, from: number, table: ProcTable): boolean {
  const seen = new Set<number>();
  for (let p = table.get(from)?.ppid; p && p > 1 && !seen.has(p); p = table.get(p)?.ppid) {
    if (p === pid) return true;
    seen.add(p);
  }
  return false;
}

/** `answers`' exit. MAIN: the repo's main checkout. */
function answers(main: string): number {
  let env: NodeJS.ProcessEnv;
  try {
    env = claudeEnv(process.env, claudeChoiceFor({ main })) as NodeJS.ProcessEnv;
  } catch (e) {
    console.error(`providers: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  const r = spawnSync(claudeBin(), ["-p", "ok"], { stdio: "inherit", env });
  if (r.error) console.error(`providers: ${r.error.message}`);
  if (r.error) return 127;
  return r.status === 2 ? 1 : (r.status ?? 1);
}

if (isMain(import.meta.url)) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === "own-job") {
      const job = ownJob(process.env);
      const pid = job?.pid ?? 0;
      if (job && pid > 0 && (a === undefined || Number(a) === pid) && above(pid, process.pid, processTable()))
        console.log(`${job.id} ${job.cli}`);
      else process.exitCode = 1;
    } else if (cmd === "stop-job" && a && b) {
      const r = adapterFor(a).stopJob(b, process.env);
      if (!r.ok) throw new Error(r.said);
    } else if (cmd === "answers" && a) {
      process.exitCode = answers(a);
    } else {
      console.error("usage: command.ts own-job [<pid>] | stop-job <program> <id> | answers <main checkout>");
      process.exitCode = 2;
    }
  } catch (e) {
    console.error(`providers: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
