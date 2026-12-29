#!/usr/bin/env node
// What down.sh and recover.sh ask of build's rules (build/recover-rules.ts), one word a question, and the few
// files they write through its door:
//
//   node recover-lib.ts record <path> [--at ISO]   stdin: the inventory (JSON).
//       Writes the down record to <path> (merged with one already there, so a
//       second `down` never forgets what the first stopped), then prints what is
//       up now, one "<kind>\t<name>" line each: server, stack, test-db,
//       dispatcher (its pid).
//   node recover-lib.ts stay <path> <why>
//       Writes the stay-down mark to <path>.
//   node recover-lib.ts actions                     stdin: the inventory (JSON).
//       Prints its actions, one "<step>\t<target>" line each, a left stack's with "\t<why>".
//   node recover-lib.ts until HH:MM <now-epoch-secs>
//       Prints the epoch second of the next HH:MM local time after now (today's,
//       or tomorrow's when it has passed).
//   node recover-lib.ts lock <path> <pid>
//       Takes recover's single-instance lock for <pid> (the dispatcher's
//       takeLock: atomic, a dead holder's taken over). Exit 0 when <pid> holds
//       it; else prints the live holder's pid and exits 75.
//
// These answer in `key=value` lines, and always print one: no line is a failure, never a no.
//
//   live <what> <main>                      refused=<why this checkout isn't WHAT's to act on under a test>, or empty
//   wait <until> <now> <step>               sleep=<seconds, 0 once it is time>
//   clear <main> <path> <intent kept, 0|1>  stays=<why the stale lock at PATH stays>, or empty
//   marker <exit> <marked, 0|1> <migrating> marker=keep|drop, once a stack's start ended with EXIT
//   holds <failed>…                         holds=yes|no, whether what failed keeps the dispatcher shut
//   after <agent, 0|1> <unattended, 0|1> <n> <worktree>… <failed>…
//                                           next=<afterInfrastructure's>, and session=<name>\t<worktree> for each of the N
//   report <mode> <why it stopped> <failed>…   instead=<what is said in place of the report>, or empty
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  afterInfrastructure,
  holdsDispatcher,
  mayClearLock,
  mergeRecord,
  nextTime,
  saysReport,
  stackUpChoice,
  upNow,
  waitUntil,
  writeDownRecord,
  writeStayDown,
} from "../build/door.ts";
import { branchKinds, sharedNames } from "../config/config.ts";
import { liveMainRefusal, pathsOf, takeLock } from "../dispatch/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { readMark } from "../shared/read-mark.ts";

const inventoryIn = () => JSON.parse(readFileSync(0, "utf8"));

/** A session's name by its worktree's branch: prd-<topic> or plan-<topic>, else the folder's own. */
function openedAs(dir: string): string {
  const git = spawnSync("git", ["-C", dir, "branch", "--show-current"], { encoding: "utf8" });
  const branch = String(git.stdout ?? "").trim();
  for (const kind of ["prd", "plan"] as const) {
    const topic = branchKinds().nameOf(branch, kind);
    if (topic) return `${kind}-${topic}`;
  }
  return basename(dir);
}

function record([path, ...rest]: string[]) {
  const inv = inventoryIn();
  if (!path) throw new Error("record: give the record's path");
  const i = rest.indexOf("--at");
  const at = i >= 0 ? rest[i + 1] : new Date().toISOString();
  const now = upNow(inv);
  writeDownRecord(path, mergeRecord(now, readMark(path), at));
  for (const n of now.servers) console.log(`server\t${n}`);
  for (const n of now.stacks) console.log(`stack\t${n}`);
  if (now.testDb) console.log("test-db\t");
  if (now.dispatcher) console.log(`dispatcher\t${inv.dispatcher.pid ?? ""}`);
}

function lock([path, pid]: string[]) {
  if (!path || !(Number(pid) > 0)) throw new Error("lock: give the lock's path and the holder's pid");
  const r = takeLock(path, { pid: Number(pid) });
  if (r.ok) return;
  console.log(r.pid ?? 0);
  process.exit(75);
}

function clear([main, path, kept]: string[]) {
  const [loops, dispatchLock] = [join(main, ".loops"), pathsOf(main).lock];
  const { backlogLock } = sharedNames();
  const stays = mayClearLock({ path, loops, dispatchLock, backlogLock, intentKept: kept === "1" });
  console.log(`stays=${stays}`);
}

function after([agent, unattended, n, ...rest]: string[]) {
  const worktrees = rest.slice(0, Number(n));
  const next = afterInfrastructure({
    sessions: worktrees.length,
    failed: rest.slice(Number(n)),
    agent: agent === "1",
    unattended: unattended === "1",
  });
  console.log(`next=${next}`);
  for (const dir of worktrees) console.log(`session=${openedAs(dir)}\t${dir}`);
}

const WORDS: Record<string, (args: string[]) => void> = {
  record,
  lock,
  clear,
  after,
  actions() {
    for (const a of inventoryIn().actions)
      console.log(`${a.step}\t${a.target ?? ""}${a.step === "leave-stack" ? `\t${a.why}` : ""}`);
  },
  stay([path, why]) {
    if (!path || !why) throw new Error("stay: give the mark's path and why");
    writeStayDown(path, why);
  },
  until: ([time, now]) => console.log(nextTime(time ?? "", Number(now))),
  live: ([what, main]) => console.log(`refused=${liveMainRefusal(what, main) ?? ""}`),
  wait: ([until, now, step]) => console.log(`sleep=${waitUntil(Number(until), Number(now), Number(step))}`),
  marker: ([exit, marked, migrating = ""]) =>
    console.log(`marker=${stackUpChoice({ up: exit === "0", marked: marked === "1", migrating })}`),
  holds: (failed) => console.log(`holds=${holdsDispatcher(failed) ? "yes" : "no"}`),
  report: ([mode, reason, ...failed]) => console.log(`instead=${saysReport({ mode, reason, failed })}`),
};

function main([word = "", ...args]: string[]) {
  if (Object.hasOwn(WORDS, word)) return WORDS[word](args);
  console.error(`recover-lib: unknown command ${word} (${Object.keys(WORDS).join(", ")})`);
  process.exit(2);
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
