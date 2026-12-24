#!/usr/bin/env node
// Helpers for down.sh and recover.sh that are worth testing on their own. Pure
// functions, plus a small CLI the shell scripts call:
//
//   node recover-lib.ts record <path> [--at ISO]   stdin: the inventory (JSON).
//       Writes the down record to <path> (merged with one already there, so a
//       second `down` never forgets what the first stopped), then prints what is
//       up now, one "<kind>\t<name>" line each: server, stack, test-db,
//       dispatcher (its pid).
//   node recover-lib.ts stay <path> <why>
//       Writes the stay-down mark to <path>.
//   node recover-lib.ts actions                     stdin: the inventory (JSON).
//       Prints its actions, one "<step>\t<target>" line each.
//   node recover-lib.ts until HH:MM <now-epoch-secs>
//       Prints the epoch second of the next HH:MM local time after now (today's,
//       or tomorrow's when it has passed).
//   node recover-lib.ts lock <path> <pid>
//       Takes recover's single-instance lock for <pid> (the dispatcher's
//       takeLock: atomic, a dead holder's taken over). Exit 0 when <pid> holds
//       it; else prints the live holder's pid and exits 75.
import { readFileSync } from "node:fs";
import { writeDownRecord, writeStayDown } from "../build/door.ts";
import { isMain } from "../shared/is-main.mjs";

/**
 * What a `down` stops now: stacks with a running container, dev servers that
 * answer, the shared test Postgres, and the dispatcher.
 */
export function upNow(inv: ReturnType<typeof import("../build/door.ts").inventory>) {
  return {
    stacks: inv.worktrees.filter((w) => w.stack && w.containersUp > 0).map((w) => w.name),
    servers: inv.worktrees.filter((w) => w.webPort && w.serverRunning).map((w) => w.name),
    testDb: !!inv.testDb?.running,
    dispatcher: !!inv.dispatcher?.running,
  };
}

/**
 * The down record: what is up now, merged with a record already there (a
 * second `down`, or one cut off halfway, sees things already stopped).
 * @param at ISO time
 */
export function mergeRecord(
  now: { stacks: string[]; servers: string[]; testDb: boolean; dispatcher?: boolean },
  previous: { stacks?: string[]; servers?: string[]; testDb?: boolean; dispatcher?: boolean } | null,
  at: string,
) {
  const union = (a: string[], b: string[] | undefined) => [...new Set([...(b ?? []), ...a])];
  return {
    at,
    stacks: union(now.stacks, previous?.stacks),
    servers: union(now.servers, previous?.servers),
    testDb: now.testDb || previous?.testDb === true,
    dispatcher: now.dispatcher === true || previous?.dispatcher === true,
  };
}

/**
 * The epoch second of the next HH:MM local time after `nowSecs`.
 */
export function nextTime(hhmm: string, nowSecs: number) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!m) throw new Error(`not a time: ${hhmm} (HH:MM, 24-hour)`);
  const now = new Date(nowSecs * 1000);
  const t = new Date(now);
  t.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (t.getTime() <= now.getTime()) t.setDate(t.getDate() + 1);
  return Math.round(t.getTime() / 1000);
}

const readJson = (p: string) => {
  try {
    const v = JSON.parse(readFileSync(p, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "until") {
    console.log(nextTime(args[0] ?? "", Number(args[1])));
    return;
  }
  if (cmd === "lock") {
    const [path, pid] = args;
    if (!path || !(Number(pid) > 0)) throw new Error("lock: give the lock's path and the holder's pid");
    const { takeLock } = await import("../dispatch/door.ts");
    const r = takeLock(path, { pid: Number(pid) });
    if (!r.ok) {
      console.log(r.pid ?? 0);
      process.exit(75);
    }
    return;
  }
  if (cmd === "stay") {
    const [path, why] = args;
    if (!path || !why) throw new Error("stay: give the mark's path and why");
    writeStayDown(path, why);
    return;
  }
  const inv = JSON.parse(readFileSync(0, "utf8"));
  if (cmd === "actions") {
    for (const a of inv.actions) console.log(`${a.step}\t${a.target ?? ""}`);
  } else if (cmd === "record") {
    const path = args[0];
    if (!path) throw new Error("record: give the record's path");
    const i = args.indexOf("--at");
    const at = i >= 0 ? args[i + 1] : new Date().toISOString();
    const now = upNow(inv);
    const record = mergeRecord(now, readJson(path), at);
    writeDownRecord(path, record);
    for (const n of now.servers) console.log(`server\t${n}`);
    for (const n of now.stacks) console.log(`stack\t${n}`);
    if (now.testDb) console.log("test-db\t");
    if (now.dispatcher) console.log(`dispatcher\t${inv.dispatcher.pid ?? ""}`);
  } else {
    console.error(`recover-lib: unknown command ${cmd} (record, stay, actions, until, lock)`);
    process.exit(2);
  }
}

if (isMain(import.meta.url)) await main();
