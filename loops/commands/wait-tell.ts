// The follow-up of every `risa job watch` (./job-watch.ts), which tells the wait's role (messaging's tell).
//
//   wait-tell.ts tell <id>
//       exits 0 when it is told, 1 when it couldn't be: the tick then runs it again, and in the end
//       tells it from its own copy (asks/job-lost.ts).
//   wait-tell.ts told <session>
//       the live waits that will tell SESSION, one line each: id, condition, note (tabs)
import "../config/config-or-exit.ts";
import { JobRefusal, readRecords, runToExit } from "../jobs/door.ts";
import { tell, told, toldOf } from "../messaging/door.ts";
import { nameOf } from "../roles/door.ts";
import { backlogLiveIn } from "../sessions/coordinator-live.ts";
import { sessionsDirOf } from "../sessions/sessions.ts";
import { isMain } from "../shared/is-main.mjs";

/** Whether MAIN's own records hold a live backlog session. */
const backlogLive = (main: string) => backlogLiveIn(sessionsDirOf(main));

function main([sub, value]: string[]): number {
  if (!value || (sub !== "tell" && sub !== "told"))
    throw new JobRefusal("usage: wait-tell.ts tell <id> | told <session>");
  const jobs = { env: process.env, cwd: process.cwd() };
  if (sub === "tell") {
    const m = tell(value, { jobs, backlogLive, nameOf });
    console.log(m ? `told ${m.to}: ${m.id}` : `wait ${value}: nothing to tell`);
    return 0;
  }
  for (const r of told(readRecords(jobs), value, nameOf))
    console.log([r.id, r.watch?.condition, toldOf(r).note ?? ""].join("\t"));
  return 0;
}

if (isMain(import.meta.url)) runToExit(() => main(process.argv.slice(2)));
