// What a skeptic's run tells of a program that is out (review's ReviewerLaunch: onOutage, onAnswer): one
// report to the user and one message to the coordinator an outage, on this machine, and none until that
// program has answered again (providers' noteOutage). Each run still tries the program first, so the checks
// go back to it by themselves. A report that can't be filed is said, and the next run tells instead.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { asksDirOf } from "../attention/door.ts";
import { loadConfig, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { MAX_TEXT, deliverLocal, ownMailbox } from "../messaging/door.ts";
import { clearOutage, noteOutage, outageTold } from "../providers/door.ts";
import { headOf } from "../shared/is-main.mjs";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

/** The topic its report is filed under, and the sender its message names. */
const TOPIC = "skeptics";
/** How long the report may take. */
const LIMIT_MS = 40_000;

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Files TEXT as a report to the user; throws saying why it couldn't. */
function report(main: string, text: string, env: NodeJS.ProcessEnv, more: string[]) {
  const r = spawnSync(
    process.execPath,
    [
      ...TS_HOOK_ARGS,
      join(import.meta.dirname, "ask-front.ts"),
      "ask",
      "--topic",
      TOPIC,
      "--report",
      text,
      ...more,
    ],
    {
      cwd: main,
      env: { ...env, RISA_ASKS_DIR: env.RISA_ASKS_DIR || asksDirOf(main, env) },
      encoding: "utf8",
      timeout: LIMIT_MS,
    },
  );
  if (r.status !== 0)
    throw new Error(
      r.error?.message ?? ((r.stderr || r.stdout || "").trim().split("\n").pop() || "no output"),
    );
}

/** Puts TEXT in the project's own mailbox, the one its coordinator reads. */
function message(main: string, text: string, env: NodeJS.ProcessEnv) {
  const project = storeNameOf(loadConfig().config);
  deliverLocal(
    ownMailbox(main),
    {
      from: { project, machine: machineName(), session: TOPIC },
      to: project,
      text: text.length > MAX_TEXT ? headOf(text, MAX_TEXT) : text,
      now: Date.now(),
    },
    { env },
  );
}

/** What the runs in MAIN's project tell, under ENV. */
export const outageTeller = (main: string, env: NodeJS.ProcessEnv) => ({
  onOutage(program: string, why: string, model: string) {
    let noted = true;
    try {
      if (!noteOutage(env, program, why)) return;
    } catch (e) {
      // With no note, a report still standing with the same words is what keeps it to one.
      noted = false;
      console.error(`skeptic: ${why}, and that couldn't be noted: ${wordsOf(e)}`);
    }
    const text = `${why}, on ${machineName()}. The checks (plans, questions, stalls, landings, code reviews) run on ${model} until it is back, and go back to it by themselves. This is told once an outage.`;
    try {
      report(main, text, env, noted ? [] : ["--unless-same"]);
      if (noted) outageTold(env, program);
    } catch (e) {
      if (noted) clearOutage(env, program);
      console.error(`skeptic: telling the user of it failed (${wordsOf(e)}): the next run tells`);
      return;
    }
    // Unnoted, each run comes here: the user's report is enough.
    if (!noted) return;
    try {
      message(main, text, env);
    } catch (e) {
      console.error(`skeptic: the user is told, but the coordinator's message failed: ${wordsOf(e)}`);
    }
  },
  onAnswer(program: string) {
    try {
      clearOutage(env, program);
    } catch (e) {
      console.error(`skeptic: the note of an outage that is over is still there: ${wordsOf(e)}`);
    }
  },
});
