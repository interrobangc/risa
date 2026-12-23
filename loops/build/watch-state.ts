// The watch's files (RISA-5043), per topic in the main checkout's .loops/.watch/<topic>/ (RISA_WATCH_DIR):
//   marks.jsonl  what the orchestrator did, appended by `watch --mark`: { slice, mark, at,
//                until? (left: its recheck time), ask? (asked: its id), note? }
//   state.json   the last reading's time, the clock reset, each slice's pending action and since when
//                (the dispatcher asks for it by lastWatch), raised findings,
//                `handoffs`: { "<slice>": the `at` of its hand-off last raised },
//                `handoffsUnread`: { "<slice>": the `at` a --wait raised, not read since }, and
//                `idle`: { "<slice>": its background commands' baseline (idle-command.ts) }
// Either release reads what the other wrote (last-release.test.mjs). A failed state write never fails
// the watch.
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IdleReading } from "./idle-command.ts";
import type { decide } from "./watch-decision.ts";
import { iso, MARKS } from "./watch-settings.ts";

/** The folder the watch keeps its files in, for the checkout whose .loops folder is LOOPS. */
export const watchDirOf = (loops: string, env: NodeJS.ProcessEnv) =>
  env.RISA_WATCH_DIR || join(loops, ".watch");

const topicDir = (dir: string, topic: string) => join(dir, topic);

/** Every mark of TOPIC, by slice. A bad line is skipped. */
export function readMarks(dir: string, topic: string) {
  const out: Record<string, any[]> = {};
  let text;
  try {
    text = readFileSync(join(topicDir(dir, topic), "marks.jsonl"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`watch: reading the marks: ${(e as Error).message}`);
    return out;
  }
  for (const line of text.split("\n")) {
    try {
      const m = JSON.parse(line);
      if (m && MARKS.includes(m.mark) && /^\d+$/.test(String(m.slice))) (out[String(m.slice)] ??= []).push(m);
    } catch {
      // fallback: a torn or foreign line is not a mark
    }
  }
  return out;
}

/** Append a mark (one line: an append never loses another writer's). */
export function writeMark(
  dir: string,
  topic: string,
  m: {
    slice: string;
    mark: string;
    at: string;
    until?: string | null;
    ask?: string | null;
    note?: string | null;
  },
) {
  mkdirSync(topicDir(dir, topic), { recursive: true });
  const clean = Object.fromEntries(Object.entries(m).filter(([, v]) => v !== null && v !== undefined));
  appendFileSync(join(topicDir(dir, topic), "marks.jsonl"), `${JSON.stringify(clean)}\n`);
}

/** The topic's state file, or null. */
export function readState(dir: string, topic: string) {
  try {
    return JSON.parse(readFileSync(join(topicDir(dir, topic), "state.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`watch: reading the state: ${(e as Error).message}`);
    return null;
  }
}

/** The state after a reading: its time, the reset, each pending action and since when. Pure. */
export function nextState(
  prev: any,
  d: ReturnType<typeof decide>,
  now: number,
  clockFrom: number | null,
  { raise = false, idle = {} }: { raise?: boolean; idle?: Record<string, IdleReading> } = {},
) {
  const actions: Record<string, { action: string; since: string }> = {};
  for (const w of d.workers) {
    if (w.action === "none") continue;
    const before = prev?.actions?.[w.n];
    actions[w.n] = { action: w.action, since: before?.action === w.action ? before.since : iso(now) };
  }
  let findings = Array.isArray(prev?.findings) ? prev.findings : [];
  if (raise && d.finding && !d.finding.raised) findings = [...findings, d.finding.key].slice(-20);
  const handoffs: Record<string, string> = { ...(prev?.handoffs ?? {}) };
  const handoffsUnread: Record<string, string> = { ...(prev?.handoffsUnread ?? {}) };
  if (raise)
    for (const w of d.workers)
      if (
        w.action === "handoff" &&
        "handoffAt" in w &&
        w.handoffAt &&
        !("raisedUnread" in w && w.raisedUnread)
      ) {
        handoffs[w.n] = String(w.handoffAt);
        handoffsUnread[w.n] = String(w.handoffAt);
      }
  return {
    lastReadingAt: iso(now),
    clockFrom: clockFrom === null ? null : iso(clockFrom),
    actions,
    findings,
    handoffs,
    handoffsUnread,
    idle,
  };
}

/** The state after `--handoff <slice>` read slice N's hand-off of AT: raised, and read (RISA-3316). Pure. */
export function stateAfterRead(prev: any, n: string, at: string) {
  const handoffsUnread: Record<string, string> = { ...(prev?.handoffsUnread ?? {}) };
  delete handoffsUnread[n];
  return { ...(prev ?? {}), handoffs: { ...(prev?.handoffs ?? {}), [n]: at }, handoffsUnread };
}

export function writeState(dir: string, topic: string, state: any) {
  try {
    mkdirSync(topicDir(dir, topic), { recursive: true });
    const file = join(topicDir(dir, topic), "state.json");
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    // Watching never hurts the work: reported, not thrown.
    console.error(`watch: writing the state: ${(e as Error).message}`);
  }
}

/**
 * What the watch last said of TOPIC, for one that acts on it: each slice's pending action with its
 * since, and every mark's slice and time, whatever the mark. A bad line is skipped; a file that is there
 * and can't be read is told to UNREADABLE, and reads as none.
 */
export function lastWatch(
  dir: string,
  topic: string,
  unreadable: (file: string, error: unknown) => void,
): { actions: Record<string, { action: string; since: string }>; marks: { slice: string; at: string }[] } {
  const read = <T>(name: string, parse: (text: string) => T, none: T): T => {
    const file = join(topicDir(dir, topic), name);
    try {
      return parse(readFileSync(file, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") unreadable(file, e);
      return none;
    }
  };
  const actions = read("state.json", (text) => JSON.parse(text)?.actions ?? {}, {});
  const marks: { slice: string; at: string }[] = [];
  for (const line of read("marks.jsonl", (text) => text.split("\n"), []))
    try {
      const m = JSON.parse(line);
      if (m && m.slice !== undefined && typeof m.at === "string")
        marks.push({ slice: String(m.slice), at: m.at });
    } catch {
      // fallback: a half-written append is skipped
    }
  return { actions, marks };
}
