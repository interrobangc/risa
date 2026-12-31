// The run log: one append-only JSON-lines file, .loops/.run-log.jsonl in the
// main checkout (RISA_RUN_LOG moves it; tests always do). Each line is an
// event: { time, kind, topic, …its own fields }. readRunLog and metrics.ts read it.
//
// Kinds and who writes them:
//   slice-start  commands/new.sh, creating a slice worktree: name, branch, slice, base
//   slice-end    commands/rm.sh, removing one: name, branch, merged
//   land-start   land.sh, once its arguments are read: branch, path
//   land-end     land.sh, on every exit: branch, path, exit, landed, seconds;
//                a refusal (not landed, exit non-zero) adds cause (drift, ci,
//                brake, time-gate, fence, usage, other) and why (its first line)
//                and step (the landing journal's step at exit; empty before it)
//   land-check   landing/check-and-land.ts, each check of an attempt, and the prepare step
//                one returned on: branch, tip, attempt (counted from the topic's last landed
//                land-end), check, result (passed, failed, not-run, out), unreviewed ("not asked" or "no
//                review", on a passed Codex that read nothing), round (the code review's), start, seconds;
//                and landing/land-check-acts.ts, the project's landCheck run by a plain land
//   land-review  landing/check-and-land.ts, a code review run ahead of the landing (--review-only), which is
//                no attempt: branch, tip, check, result, round, start, seconds
//   land-static  landing/check-and-land.ts, a tip that passed the project's static check, which
//                the next call on it then skips: branch, tip, base (the merge base), cmd, and held,
//                the seconds it ran under its lease, when it did (what the next is expected to take)
//   land-fixed   landing/check-and-land.ts, the small review findings its --fixed named as
//                fixed, which the landing then doesn't file: branch, ids (`s12.2`, …)
//   land-local   landing/tip-gate-acts.ts, a recorded full check that stood in for a CI run GitHub refused for
//                billing (local-check.ts): branch, tip, tier, run (the refused one), order
//   land-local-run  landing/land-after-acts.ts, the trunk's CI run asked for once GitHub ran jobs again:
//                branch (the landing that asked), tier
//   rescue       landing/land-retry.ts, each land --resume and acting finish: command
//                (land-resume, finish), evidence
//   browser      commands/browser.sh, each check's result: check, result (pass, ended,
//                flaky, fail, timeout; none, check "(none)", for a run that ran no check),
//                seconds, retried, worktree, mode
//   codex        landing/review.sh, Codex's verdict once per PR and head: pr, head,
//                state (clean, findings, out-of-credits), findings, carried
//   rotate       sessions/rotate.sh, once per run when it knows the topic (or, with
//                --self, the session): name, outcome (rotateOutcomes: opened,
//                once the hand-off is confirmed; failed: the opener failed or
//                --self saw no start; closed: the standing close, replan: the
//                replan close; refused), midWave, reason (when given), line
//                (a refusal's or failure's)
//   ci-verdict   ci-runs.mjs (through the CI Io's record), each verdict a
//                waited CI run is acted on: branch (a narrowed run's source),
//                sha, tier, verdict (its kind), reran (an infra rerun was made)
//
// Watching never hurts the work: a write that fails returns false (the CLI
// exits 0 and prints nothing), so no command fails or waits on it.
//
//   node run-log.ts append (--loops <folder> | --log <file>) [--once <field,…>] <kind> [key=value | key:=<json>]…
//
// The shell side is run_log in lib.sh: --loops is the main checkout's .loops, whose log it is unless
// RISA_RUN_LOG names one; its output and failures are dropped. --log names the file itself, over
// RISA_RUN_LOG: a landing begun by an older lib.sh still passes it.
//
// key=value is a string; key:=<json> a number, boolean or null (exit:=1).
// --once skips the event when the log already holds one of its kind with the
// same values for those fields (a verdict polled again on the same head).
// A branch gives the topic when none is passed (slice/<t>/<n>, prd/<t>, …).
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { branchKinds } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { runLogIn } from "../shared/run-log-path.ts";

export { runLogPath } from "../shared/run-log-path.ts";

/** A rotate event's outcomes; the ones that leave the session as it was are not a rotation (RISA-1168). */
export const rotateOutcomes = ["opened", "failed", "closed", "replan", "refused"];
export const noRotation: ReadonlySet<string> = new Set(["failed", "refused"]);

/** The topic of a branch: slice/<t>/<n>, prd/<t>, plan/<t> and hotfix/<t> give <t>; others none. */
export function topicOfBranch(branch: string | undefined): string | null {
  return branchKinds().topicOf(branch);
}

/** The event as it's written: time and kind first, a topic from its branch when it has none. */
export function makeEvent(
  kind: string,
  fields: Record<string, unknown> = {},
  now: Date = new Date(),
): Record<string, unknown> {
  const { time, topic, ...rest } = fields;
  return {
    time: time ?? now.toISOString(),
    kind,
    topic: topic ?? topicOfBranch(rest.branch as string | undefined),
    ...rest,
  };
}

const sameOn = (a: Record<string, unknown>, b: Record<string, unknown>, keys: string[]) =>
  keys.every((k) => String(a[k] ?? "") === String(b[k] ?? ""));

/** Whether the log text already holds an event of this kind with the same values for keys. */
export function holds(text: string, event: Record<string, unknown>, keys: string[]): boolean {
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e: Record<string, unknown> | null;
    try {
      e = JSON.parse(line);
    } catch {
      // fallback: a torn line is skipped
      continue;
    }
    if (e && e.kind === event.kind && sameOn(e, event, keys)) return true;
  }
  return false;
}

/**
 * Append one event. Never throws: false when the write failed or --once found it already.
 */
export function appendEvent(
  file: string | undefined,
  kind: string | undefined,
  fields: Record<string, unknown> = {},
  { once = [], now }: { once?: string[]; now?: Date } = {},
): boolean {
  try {
    if (!file || !kind) return false;
    const event = makeEvent(kind, fields, now);
    if (once.length) {
      let text = "";
      try {
        text = readFileSync(file, "utf8");
      } catch {
        // fallback: no log yet
      }
      if (holds(text, event, once)) return false;
    }
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(event)}\n`);
    return true;
  } catch {
    // fallback: a signal never fails its caller
    return false;
  }
}

/** The events in the run log FILE (none when it's missing; bad lines skipped). */
export function readRunLog(file: string): Record<string, any>[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // fallback: no log yet
    return [];
  }
  return text.split("\n").flatMap((line: string) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      // fallback: a torn line is skipped
      return [];
    }
  });
}

/** What a landing's last attempt came to: landed or not, and of a refusal its step, cause and why. */
export type Attempt = { landed: boolean; step: string | null; cause: string | null; why: string | null };

/**
 * BRANCH's newest attempt in EVENTS (oldest first), or null: none, or its newest ended before SINCE
 * (an ISO time; null: any).
 */
export function lastAttempt(
  events: Record<string, any>[],
  branch: string,
  since: string | null = null,
): Attempt | null {
  const e = events.findLast((x) => x?.kind === "land-end" && x.branch === branch);
  if (!e || (since && String(e.time ?? "") < since)) return null;
  return { landed: e.landed === true, step: e.step || null, cause: e.cause ?? null, why: e.why ?? null };
}

/**
 * In the run log FILE, each `session-claude` event's transcript renamed by MOVED (a checkout that
 * moved: loops/fleet/workspace-steps.ts, handed this by workspace.ts); 1 when it changed, else 0.
 */
export function renameTranscripts(file: string, moved: (log: string) => string): number {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`workspace-steps: can't read ${file}: ${e instanceof Error ? e.message : e}`);
    return 0;
  }
  let any = false;
  const lines = text.split("\n").map((line: string) => {
    if (!line.includes('"session-claude"')) return line;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      // fallback: a torn line stays as it is
      return line;
    }
    if (event?.kind !== "session-claude" || typeof event.transcript !== "string") return line;
    const now = moved(event.transcript);
    if (now === event.transcript) return line;
    any = true;
    return JSON.stringify({ ...event, transcript: now });
  });
  if (!any) return 0;
  const mode = statSync(file).mode & 0o7777;
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.join("\n"), { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, file);
  return 1;
}

/** key=value and key:=<json> arguments as fields; anything else is ignored. */
export function parseFields(args: string[]): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const a of args) {
    const m = /^([A-Za-z][\w-]*)(:?=)([\s\S]*)$/.exec(a);
    if (!m) continue;
    if (m[2] === "=") fields[m[1]] = m[3];
    else
      try {
        fields[m[1]] = JSON.parse(m[3]);
      } catch {
        // fallback: not JSON: kept as the string
        fields[m[1]] = m[3];
      }
  }
  return fields;
}

if (isMain(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.shift() === "append") {
      let file = process.env.RISA_RUN_LOG;
      let once: string[] = [];
      while (args[0]?.startsWith("--")) {
        const flag = args.shift();
        if (flag === "--log") file = args.shift() ?? file;
        else if (flag === "--loops") file = runLogIn(process.env, args.shift() ?? "");
        else if (flag === "--once") once = (args.shift() ?? "").split(",").filter(Boolean);
      }
      const kind = args.shift();
      appendEvent(file, kind, parseFields(args), { once });
    }
  } catch {
    // fallback: never fail the caller
  }
  process.exit(0);
}
