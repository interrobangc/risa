// What a skeptic's run tells of a program that is out (review's ReviewerLaunch: onOutage, onAnswer): one
// report to the user and one message to the coordinator an outage, on this machine, and none until that
// program has answered again (providers' noteOutage). Each run still tries the program first, so the checks
// go back to it by themselves. The report is filed under a key of the outage's own (its start), once in the
// asks' store or its queue, so two tellers in one project, or one that died on the way, still make one; another
// project's run that takes over from a dead teller can make a second. The message goes with the note that the
// user is told, so it is sent once at most. One that can't be filed is said, and a later run tells instead.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { asksDirOf } from "../attention/door.ts";
import { loadConfig, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { MAX_TEXT, deliverLocal, ownMailbox } from "../messaging/door.ts";
import { clearOutage, noteOutage, outageKey, outageTold } from "../providers/door.ts";
import { headOf } from "../shared/is-main.mjs";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

/** The topic its report is filed under, and the sender its message names. */
const TOPIC = "skeptics";
/** How long the report may take. */
const LIMIT_MS = 40_000;

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Files TEXT as a report to the user, once under KEY; throws saying why it couldn't. It runs beside its caller, whose own work it doesn't hold up. */
async function report(main: string, text: string, env: NodeJS.ProcessEnv, key: string) {
  const child = spawn(
    process.execPath,
    [
      ...TS_HOOK_ARGS,
      join(import.meta.dirname, "ask-front.ts"),
      "ask",
      "--topic",
      TOPIC,
      "--report",
      text,
      "--once",
      key,
    ],
    {
      cwd: main,
      env: { ...env, RISA_ASKS_DIR: env.RISA_ASKS_DIR || asksDirOf(main, env) },
      stdio: ["ignore", "ignore", "pipe"],
      timeout: LIMIT_MS,
      killSignal: "SIGKILL",
    },
  );
  let said = "";
  child.stderr.setEncoding("utf8").on("data", (d: string) => void (said += d));
  const [status, signal] = await new Promise<[number | null, string | null]>((done, failed) => {
    child.once("error", failed);
    child.once("close", (code: number | null, sig: string | null) => done([code, sig]));
  });
  if (status !== 0)
    throw new Error(said.trim().split("\n").pop() || (signal ? `killed (${signal})` : `exit ${status}`));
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
  async onOutage(program: string, why: string, model: string) {
    let since: string | null = null;
    try {
      const news = noteOutage(env, program, why);
      if (!news) return;
      since = news.since;
    } catch (e) {
      console.error(`skeptic: ${why}, and that couldn't be noted: ${wordsOf(e)}`);
    }
    // With no note nothing says when it began: one report a day, then.
    const from = since ?? new Date().toISOString().slice(0, 10);
    const text = `${why}, on ${machineName()}. The checks (plans, questions, stalls, landings, code reviews) run on ${model} until it is back, and go back to it by themselves. This is told once an outage.`;
    try {
      await report(main, text, env, `outage ${machineName()} ${outageKey(env, program)} ${from}`);
    } catch (e) {
      console.error(
        `skeptic: telling the user of it failed (${wordsOf(e)}): a run some minutes from now tells`,
      );
      return;
    }
    // Unnoted, each run comes here: the user's report is enough.
    if (!since) return;
    try {
      if (!outageTold(env, program, since)) return;
    } catch (e) {
      // The run that can note it sends the message.
      console.error(`skeptic: the user is told, but that couldn't be noted: ${wordsOf(e)}`);
      return;
    }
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
