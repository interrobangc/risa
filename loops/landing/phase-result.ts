// What a phase of a landing answers land.sh: go on, sync first, or refuse. A phase is a
// module of decisions and one program; the program writes its answer to the file `--out`
// names, one key=value a line, and run-phase.sh reads it back.
//
//   outcome=go | sync | refuse
//   reason=<why>                      sync
//   cause=<Cause> why=<text> exit=<n> refuse
//   <key>=<value>…                    values later phases read
//
// A value is always one line: its backslash is written `\\` and its newline `\n`. The
// file is written under a temporary name and renamed, so one that is there is whole;
// none is a refusal, never a go.
import { renameSync, rmSync, writeFileSync } from "node:fs";

/** Why a landing refuses, as its land-end event names it (land.sh's refuse_cause). */
export const CAUSES = [
  "drift",
  "ci",
  "brake",
  "time-gate",
  "fence",
  "usage",
  "stale-head",
  "codex",
  "code-review",
  "docs-budget",
  "precondition",
  "resume",
  "skeptic",
  "card",
  "tier",
  "tip-moved",
  "queue",
  "gh",
] as const;
export type Cause = (typeof CAUSES)[number];

/** What later phases read, by name; run-phase.sh sets each as phase_<name>. */
export type Values = Record<string, string>;

export type PhaseResult =
  | { outcome: "go"; values?: Values }
  | { outcome: "sync"; reason: string; values?: Values }
  | { outcome: "refuse"; cause: Cause; why: string; exit: number; values?: Values };

// `causes` is run-phase.sh's own list of them.
const RESERVED = new Set(["outcome", "reason", "cause", "why", "exit", "causes"]);
const NAME = /^[a-z][a-z0-9_]*$/;

const line = (key: string, value: string) => {
  if (value.includes("\0")) throw new Error(`a phase's ${key} holds a NUL`);
  return `${key}=${value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n")}\n`;
};

/** RESULT as the file's text. */
export function phaseText(result: PhaseResult): string {
  const own: Values =
    result.outcome === "go"
      ? {}
      : result.outcome === "sync"
        ? { reason: result.reason }
        : { cause: result.cause, why: result.why, exit: String(result.exit) };
  for (const key of Object.keys(result.values ?? {}))
    if (RESERVED.has(key) || !NAME.test(key)) throw new Error(`a phase can't name a value ${key}`);
  return Object.entries({ outcome: result.outcome, ...own, ...result.values })
    .map(([key, value]) => line(key, value))
    .join("");
}

/** RESULT into FILE, whole or not at all. */
export function writePhase(file: string, result: PhaseResult): void {
  const part = `${file}.part`;
  try {
    writeFileSync(part, phaseText(result));
    renameSync(part, file);
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
}
