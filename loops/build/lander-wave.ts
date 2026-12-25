// The lander's wave record (fix-lander, PRD _The wave record_): its kinds of step, the record a start
// writes, and the plan's _Status_ rows written from it. Pure: nothing here reads a file, a clock or the hub.
import { writeRows } from "../planning/door.ts";

export const KINDS = [
  "check",
  "restart",
  "review",
  "merge",
  "done",
  "raise",
  "wake",
  "pr",
  "codex",
  "recheck",
  "land",
  "after-land",
  "stop",
  "hand-back",
  "force-back",
];
export const JOB_KINDS = ["check", "pr", "codex", "land", "after-land", "hand-back"];
/** The step lines a record keeps. */
export const LINES_KEPT = 200;
export const FINAL = ["landed", "back"];

export type Step = { kind: string; slice?: number | null; key?: string; record?: boolean; [k: string]: any };
export type Wave = Record<string, any>;
export type Facts = Record<string, any>;

export const ms = (t: any) => (t == null ? null : typeof t === "number" ? t : Date.parse(t));
export const iso = (t: number) => new Date(t).toISOString();
/** Whether time A is later than B (no B: yes). */
export const later = (a: any, b: any) => b == null || (ms(a) ?? -Infinity) > (ms(b) ?? -Infinity);

/** The record a start writes. SLICES: numbers, or `{ n, id, title }`. */
export function newWave({
  project,
  topic,
  wave,
  slices,
  subject,
  machine,
  now,
}: {
  project: string;
  topic: string;
  wave: number;
  slices: (number | { n: number; id?: string; title?: string })[];
  subject?: string;
  machine: string;
  now: number;
}): Wave {
  const list = slices.map((s) => (typeof s === "number" ? { n: s } : s)).sort((a, b) => a.n - b.n);
  const ids = list.map((s) => s.id).filter(Boolean);
  return {
    v: 1,
    project,
    topic,
    wave,
    startedAt: iso(now),
    machine,
    subject: subject || `fix(${topic}): wave ${wave}${ids.length ? ` (${ids.join(", ")})` : ""}`,
    state: "running",
    slices: list.map((s) => ({
      n: s.n,
      id: s.id ?? null,
      title: s.title ?? null,
      state: "working",
      head: null,
      mergeSha: null,
      restartAt: null,
      deadRestartAt: null,
      limited: false,
      limitedRestarted: false,
      passed: {},
      reviewAgent: null,
      reviewEnds: 0,
      reviewSince: null,
      reason: null,
    })),
    exceptions: [],
    nextException: 1,
    landing: {
      pr: null,
      codex: null,
      codexRuns: 0,
      noReview: false,
      codexRecheck: null,
      refusals: 0,
      busyRuns: 0,
      landed: null,
      pushCheck: false,
    },
    jobs: {},
    wakes: 0,
    backAsked: null,
    stopped: [],
    lines: [],
    lastStepAt: iso(now),
  };
}

/** The files at or below one of PREFIXES (a path equal to a prefix, or under it). */
export function judgmentHits(files: string[], prefixes: string[]) {
  const ps = (prefixes ?? []).map((p) => p.replace(/\/+$/, "")).filter(Boolean);
  return (files ?? []).filter((f) => ps.some((p) => f === p || f.startsWith(`${p}/`)));
}

// ---- the plan's Status --------------------------------------------------------------

/** A slice's state as the plan's _Status_ table says it. */
export function statusWord(wave: Wave, s: any) {
  if (s.state === "done" || s.state === "merged") return wave.state === "landed" ? "landed" : "merged";
  if (s.state === "dropped") return "dropped";
  return wave.state === "back" ? "handed back" : s.state;
}

/**
 * PLANTEXT with the wave's rows in its _Status_ table given their state and merge SHA; every
 * other row and paragraph untouched.
 */
export function writeStatusRows(planText: string, wave: Wave): string {
  const rows = wave.slices.map((s: any) => ({
    n: s.n as number,
    state: statusWord(wave, s),
    merge: s.mergeSha ? `\`${String(s.mergeSha).slice(0, 7)}\`` : "—",
  }));
  return writeRows(planText, rows);
}
