// What the job tick runs for a job someone must hear of (its --on-lost, RISA-4773): jobs says which job
// and why in the environment (jobs/tick.ts), and here it becomes a report, a signal or a role's message.
//
//   node job-lost.ts      (RISA_JOB_ID, RISA_JOB_EVENT, RISA_JOB_WHY, RISA_JOB_REBOOTED)
//       lost         a report under the `jobs` topic with what to do about it, then the signal
//                    `job-lost:<label>`, none when the machine's start explains the loss
//       failed       the signal `job-failed:<label>` alone
//       then-failed  a wait whose follow-up failed for good: its role told from here (RISA-4793: the
//                    follow-up names its declarer's copy of wait-tell.ts, whose folder may be gone);
//                    one that can't be told is reported
//
// Exits 0 once told, which jobs stamps; 1 when it couldn't be, and the next tick runs it again. A
// signal that wasn't sent is only said: the report is what must arrive. RISA_SIGNAL=off sends none.
import "../config/config-or-exit.ts";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readRecord, resultOf, tailLines, waitExitOf } from "../jobs/door.ts";
import type { JobRecord } from "../jobs/door.ts";
import { tell, toldOf } from "../messaging/door.ts";
import { nameOf } from "../roles/door.ts";
import { backlogLiveIn } from "../sessions/coordinator-live.ts";
import { sessionsDirOf } from "../sessions/sessions.ts";
import { mainCheckout } from "../shared/checkout.ts";
import { isMain } from "../shared/is-main.mjs";
import { rerunWords } from "../shared/rerun-words.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { lostNext } from "./lost-next.ts";
import { foldLabel, asksDirOf } from "../attention/door.ts";

type Env = Record<string, string | undefined>;

/** How many of a job's last log lines a signal's evidence carries. */
const EVIDENCE_LINES = 5;
/** How long the report and the signal may each take: both inside what jobs gives this command. */
const LIMIT_MS = 40_000;

/** A job's signal key: `job-<what>:` and its label folded, else its command's first word. */
export function jobKey(what: "lost" | "failed", record: { label?: string; cmd?: string[] }) {
  const label = String(record.label ?? "").trim() || String(record.cmd?.[0] ?? "").trim() || "job";
  return `job-${what}:${foldLabel(label)}`;
}

/** Runs loops/ FILE with ARGS, within the limit. */
const runHere = (file: string, args: string[], env: Env, cwd: string) =>
  spawnSync(process.execPath, [...TS_HOOK_ARGS, join(import.meta.dirname, "..", file), ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: LIMIT_MS,
  });

/** The last line R printed, on stderr first, or why it didn't run. */
const lastLine = (r: ReturnType<typeof runHere>) =>
  (r.stderr || r.stdout || "").trim().split("\n").pop() || (r.error?.message ?? "");

/** Files TEXT as a report under the `jobs` topic; throws saying why it couldn't. */
function report(text: string, env: Env, cwd: string) {
  const main = mainCheckout(cwd);
  const asks = env.RISA_ASKS_DIR || (main ? asksDirOf(main, env) : "");
  if (!asks) throw new Error("no asks folder (RISA_ASKS_DIR unset, not in a git repo)");
  // A tick ended between the report and its stamp comes back with the same text: filed once.
  const words = ["ask", "--topic", "jobs", "--unless-same", "--report", text];
  const r = runHere("commands/ask-front.ts", words, { ...env, RISA_ASKS_DIR: asks }, cwd);
  if (r.status !== 0) throw new Error(lastLine(r) || `ask exited ${r.status}`);
}

/**
 * Sends job RECORD's signal, WHY in its evidence with its log's end, in a process of its own: one
 * that hangs is ended, so a report already filed isn't filed again. Prints what came of it.
 */
function sendSignal(record: JobRecord, what: "lost" | "failed", why: string, env: Env, cwd: string) {
  if (env.RISA_SIGNAL === "off") return;
  const tail = tailLines(record.log, EVIDENCE_LINES)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(" | ")
    .slice(-400);
  const text =
    what === "lost"
      ? "A job was lost: its runner died while it ran"
      : "A job failed: its command couldn't start or died on a signal";
  const evidence = [`job ${record.id} (${record.label}) ${why}`, tail && `log: ${tail}`];
  const words = ["jobs", jobKey(what, record), text, "--evidence", evidence.filter(Boolean).join("; ")];
  console.log(
    `signal: ${lastLine(runHere("commands/signal.ts", words, env, cwd)).replace(/^signal: /, "") || "sent"}`,
  );
}

/** A lost job's report. */
const lostText = (r: JobRecord, why: string) =>
  `Job ${r.id} (${r.label}, owner ${r.owner}) is ${why}; its end can't be told, so ${lostNext(r) ?? rerunWords(r)}; see \`risa job show ${r.id}\`.`;

/** The report on a wait whose follow-up was given up: the wait, its result, the show line. */
function waitText(r: JobRecord, why: string) {
  let result: string | null = null;
  try {
    result = resultOf(readFileSync(r.log, "utf8"));
  } catch {
    // fallback: no log, so no result to give
  }
  const ended =
    r.state === "done" ? `ended (${result ?? "no result line"})` : `failed (exit ${waitExitOf(r, r.state)})`;
  const role = toldOf(r).tell;
  const what = role ? why.replace("its follow-up", `telling ${role}`) : why;
  return `Wait ${r.id} (${r.label}, for ${r.watch?.condition}) ${ended}, but ${what}; see \`risa job show ${r.id}\`.`;
}

/** Wait RECORD's role told from this copy of the telling: null once it was, else why not ("" with no role). */
function untoldFromHere(record: JobRecord, env: Env, cwd: string): string | null {
  if (!toldOf(record).tell) return "";
  try {
    tell(record.id, {
      jobs: { env, cwd },
      env,
      nameOf,
      backlogLive: (main) => backlogLiveIn(sessionsDirOf(main)),
    });
    console.log(`told ${toldOf(record).tell}`);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

function main(env: Env, cwd: string) {
  const { RISA_JOB_ID: id = "", RISA_JOB_EVENT: event, RISA_JOB_WHY: why = "" } = env;
  const record = id && readRecord({ env, cwd }, id);
  if (!record) throw new Error(`no job ${id || "(RISA_JOB_ID unset)"}`);
  if (event === "failed") sendSignal(record, "failed", why, env, cwd);
  else if (event === "then-failed") {
    const untold = untoldFromHere(record, env, cwd);
    if (untold !== null) report(waitText(record, untold ? `${why} (${untold})` : why), env, cwd);
  } else if (event === "lost") {
    report(lostText(record, why), env, cwd);
    if (env.RISA_JOB_REBOOTED !== "1") sendSignal(record, "lost", why, env, cwd);
  } else throw new Error(`unknown RISA_JOB_EVENT ${event}`);
}

if (isMain(import.meta.url)) {
  try {
    main(process.env, process.cwd());
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
