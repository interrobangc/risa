// The settings the dispatcher reads each tick, changed from any shell (cut from main.ts, RISA-5075): the PRD cap,
// the wave minimum, a wave's go and the drain's allowance. Each is stored, logged and said in a line.
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createNotice } from "../attention/door.ts";
import { branchKinds } from "../config/config.ts";
import {
  URGENT_TOPIC,
  goText,
  readAllowance,
  spendGo,
  storeWaveMin,
  waveMinOf,
  writeGo,
} from "../scheduling/door.ts";
import { nowOf } from "./cadence.ts";
import { stamp } from "./log.ts";
import { readBy } from "./start-lines.ts";
import { lockHolder, prdCapOf } from "./state.ts";
import type { pathsOf } from "./state.ts";
import { worktreesOf } from "./worktrees.ts";

type Paths = ReturnType<typeof pathsOf>;
/** Adds an entry to the dispatcher's log. */
export type Log = (lines: string[], now: number) => void;

/** Writes VALUE to FILE in one step; null: no file, the default holds. */
function store(p: Paths, file: string, value: string | null) {
  mkdirSync(p.loops, { recursive: true });
  if (value === null) {
    if (existsSync(file)) unlinkSync(file);
    return;
  }
  const tmp = `${file}.${process.pid}`;
  writeFileSync(tmp, `${value}\n`);
  renameSync(tmp, file);
}

/** --cap <n>|default. */
export function setCap(p: Paths, value: string, log: Log) {
  const now = nowOf();
  const before = prdCapOf(p.cap);
  store(p, p.cap, value === "default" ? null : value);
  const after = prdCapOf(p.cap);
  const line = `PRD cap ${after.cap} (${after.from}; was ${before.cap})`;
  log([line], now);
  try {
    createNotice(p.notices, { text: `${line}: running PRDs finish; new starts wait under it`, now });
  } catch (e) {
    // the cap is stored; a notice that can't post changes nothing
    log([`main: the cap notice couldn't post: ${e instanceof Error ? e.message : String(e)}`], now);
  }
  const holder = lockHolder(p.lock);
  const running = worktreesOf(p.main).filter((w) => branchKinds().is(w.branch, "prd")).length;
  console.log(
    `${line}. ${running} PRD worktrees now: ${
      running >= after.cap
        ? `none start until fewer than ${after.cap} remain (running ones finish)`
        : `${after.cap - running} more may start`
    }; ${readBy(holder)}.`,
  );
}

/** --wave-min <n>|default. */
export function setWaveMin(p: Paths, value: string, log: Log) {
  const now = nowOf();
  const before = waveMinOf(p.waveMin);
  mkdirSync(p.loops, { recursive: true });
  storeWaveMin(p.waveMin, value);
  const after = waveMinOf(p.waveMin);
  const line = `wave minimum ${after.min} (${after.from}; was ${before.min})`;
  log([line], now);
  const holder = lockHolder(p.lock);
  console.log(
    `${line}: a non-urgent fixes topic starts, or cuts its next wave, with ${after.min} waiting; ${readBy(holder)}.`,
  );
}

/**
 * --wave-go <topic>. It gathers no facts, so it names no running topic holding hot files: the dry run
 * before it does (scheduling/pick-holds.ts hotKeepers, RISA-2150), and the go's start logs them.
 */
export function setWaveGo(p: Paths, topic: string, { by, why }: { by: string; why: string }, log: Log) {
  const now = nowOf();
  let line;
  if (why === "none")
    line = `${topic}: ${spendGo(p.waveGo, topic) ? "its wave go is taken back" : "had no wave go"}`;
  else {
    const go = { by, why, at: stamp(now) };
    writeGo(p.waveGo, topic, go);
    line =
      topic === URGENT_TOPIC
        ? `${topic}: starts with one item waiting and needs no go; this one, ${goText(go)}, only starts it again where it is parked or was ended idle`
        : `${topic}: one wave below the wave minimum (${waveMinOf(p.waveMin).min}) on ${goText(go)}`;
  }
  log([line], now);
  console.log(`${line}.`);
}

/** --allow <topic>|none. */
export function setAllowance(p: Paths, value: string, log: Log) {
  const now = nowOf();
  const before = readAllowance(p.allow);
  store(p, p.allow, value === "none" ? null : value);
  const after = readAllowance(p.allow);
  const line = after
    ? `drain allowance: ${after} starts, plans, reopens and resumes past the drain line, until the stop (was ${before ?? "none"})`
    : `drain allowance: none (was ${before ?? "none"})`;
  log([line], now);
  const holder = lockHolder(p.lock);
  console.log(`${line}; ${readBy(holder)}.`);
}
