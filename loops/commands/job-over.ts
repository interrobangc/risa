// Whether a job is over, its follow-up with it: the check of a wait declared `--for job:<id>`
// (./job-watch.ts, RISA-4333), so nobody greps `risa job list`, which shows the waiting job's own words too.
//
//   node loops/commands/job-over.ts <id>   prints how it ended and exits 0 once it is over, or its record
//                                          is gone (pruned after its end); else exits 1
import { jobOver, jobState, readRecord } from "../jobs/door.ts";
import { isMain } from "../shared/is-main.mjs";

if (isMain(import.meta.url)) {
  const id = process.argv[2] ?? "";
  const unread: unknown[] = [];
  const record = readRecord({ env: process.env, cwd: process.cwd() }, id, (why) => unread.push(why));
  if (unread.length) {
    console.error(`job-over: ${id}'s record can't be read: ${String(unread[0])}`);
    process.exitCode = 1;
  } else if (record && !jobOver(record)) process.exitCode = 1;
  else console.log(`job ${id} ${record ? jobState(record) : "is gone from the list"}`);
}
