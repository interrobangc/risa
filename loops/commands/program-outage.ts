// What a skeptic's run tells of a program that is out (review's ReviewerLaunch: onOutage, onAnswer): one
// report to the user and one message to the coordinator an outage, on this machine, and none until that
// program has answered again (providers' noteOutage). Each run still tries the program first, so the checks
// go back to it by themselves. The report is filed under a key of the outage's own (its start), once in the
// asks' store or its queue, and the message carries the same key, once in its mailbox; both in the project that
// noted the outage first, whoever tells. The note is marked last, so what a run that died, failed or was stopped
// left out is told by a later one, and what it did isn't told again. Both are commands of their own, so a hub that
// hangs holds up nobody's review.
// Its limits, kept on purpose (RISA-5713): where no note can be made nothing says when the outage began, so it is
// once a day in each project, a second outage that day untold; and one whose first project's checkout has gone from
// the machine is told in the project that finds it, again if the first had filed it. One not marked as told within
// the days a done message is kept goes to the user alone, as nothing says any more whether the coordinator had it.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { asksDirOf } from "../attention/door.ts";
import { CONFIG_NAME, configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { DONE_KEEP_MS, MAX_TEXT, deliverLocal, ownMailbox } from "../messaging/door.ts";
import { clearOutage, noteOutage, outageKey, outageTold } from "../providers/door.ts";
import { headOf, isMain } from "../shared/is-main.mjs";
import { terminateTree } from "../shared/processes.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

/** The topic its report is filed under, and the sender its message names. */
const TOPIC = "skeptics";
/** This file, run as a command: `program-outage.ts <main checkout> <text> <key>` sends the coordinator's message. */
const SELF = "program-outage.ts";
/** How long each command may take. */
const LIMIT_MS = 40_000;

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The project told, by its main checkout, the environment its commands get, and what ends them. */
type Told = { main: string; env: NodeJS.ProcessEnv; stop: AbortSignal };

/**
 * Runs SCRIPT, a command of this folder, with ARGS in TOLD's project; throws saying why it failed. It runs
 * beside its caller, whose own work it doesn't hold up: at its limit, or once told to stop, it and all it started
 * get a TERM, and nothing of it holds this process any more.
 */
async function run(script: string, args: string[], { main, env, stop }: Told): Promise<void> {
  stop.throwIfAborted();
  const child = spawn(process.execPath, [...TS_HOOK_ARGS, join(import.meta.dirname, script), ...args], {
    cwd: main,
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let said = "";
  child.stderr.setEncoding("utf8").on("data", (d: string) => void (said += d));
  const ends = AbortSignal.any([stop, AbortSignal.timeout(LIMIT_MS)]);
  const [status, signal] = await new Promise<[number | null, string | null]>((done, failed) => {
    ends.addEventListener("abort", () => {
      // A hub call of its own waits in a process of its own, whose limit is its caller's to keep: both end.
      const unsent = child.pid === undefined ? null : terminateTree(child.pid);
      if (unsent) {
        child.kill("SIGTERM");
        console.error(`skeptic: what ${script} started may go on: ${unsent}`);
      }
      // What it had warned of by then is said too.
      if (said.trim()) console.error(said.trimEnd());
      child.stderr.destroy();
      child.unref();
      failed(new Error(stop.aborted ? "stopped with the review" : `no end in ${LIMIT_MS / 1000} s`));
    });
    child.once("error", failed);
    child.once("close", (code: number | null, sig: string | null) => done([code, sig]));
  });
  if (status !== 0) {
    const lines = said.trim().split("\n");
    // A crash ends with its stack and node's version: its own line says more.
    const line = lines.find((l) => /^\w*Error: /.test(l)) || lines.at(-1);
    throw new Error(line || (signal ? `killed (${signal})` : `exit ${status}`));
  }
  // What it warned of is said here, as it would be by itself.
  if (said.trim()) console.error(said.trimEnd());
}

/** Files TEXT as a report to the user, once under KEY. */
const report = (told: Told, text: string, key: string) =>
  run("ask-front.ts", ["ask", "--topic", TOPIC, "--report", text, "--once", key], told);

/** Puts TEXT, once under KEY, in the own mailbox of this process's project, whose main checkout is MAIN: the one its coordinator reads. */
function deliver(main: string, text: string, key: string) {
  const project = storeNameOf(loadConfig().config);
  deliverLocal(ownMailbox(main), {
    from: { project, machine: machineName(), session: TOPIC },
    to: project,
    text: text.length > MAX_TEXT ? headOf(text, MAX_TEXT) : text,
    storeId: key,
    now: Date.now(),
  });
}

/** Where the outage first noted by the project BY is told: there while it is on this machine, else in MAIN, under ENV. */
function toldIn(by: string | undefined, main: string, env: NodeJS.ProcessEnv): Omit<Told, "stop"> {
  if (!by || by === main || !existsSync(by))
    return { main, env: { ...env, RISA_ASKS_DIR: env.RISA_ASKS_DIR || asksDirOf(main, env) } };
  // This project's own places are not that one's.
  const its: NodeJS.ProcessEnv = { ...env, RISA_CONFIG: configIn(by) ?? join(by, CONFIG_NAME) };
  for (const name of ["RISA_ASKS_DIR", "RISA_MESSAGES_DIR", "RISA_SESSIONS_DIR"]) delete its[name];
  return { main: by, env: { ...its, RISA_ASKS_DIR: asksDirOf(by, its) } };
}

/** What the runs in MAIN's project tell, under ENV. */
export const outageTeller = (main: string, env: NodeJS.ProcessEnv) => ({
  async onOutage(program: string, why: string, model: string, stop: AbortSignal) {
    let news: ReturnType<typeof noteOutage> = null;
    try {
      news = noteOutage(env, program, why, { by: main });
      if (!news) return;
    } catch (e) {
      console.error(`skeptic: ${why}, and that couldn't be noted: ${wordsOf(e)}`);
    }
    const from = news?.since ?? new Date().toISOString().slice(0, 10);
    const often = news ? "once an outage" : "once a day, as the outage can't be noted";
    const text = `${why}, on ${machineName()}. The checks (plans, questions, stalls, landings, code reviews) run on ${model} until it is back, and go back to it by themselves. This is told ${often}.`;
    let step = "telling the user of it";
    try {
      const key = `outage ${machineName()} ${outageKey(env, program)} ${from}`;
      const told = { ...toldIn(news?.by, main, env), stop };
      await report(told, text, key);
      step = "the user is told, but the coordinator's message";
      // One sent when it began may be done and gone from the mailbox by now, its key with it: never a second one.
      if (news && Date.now() - Date.parse(news.since) >= DONE_KEEP_MS)
        console.error(
          `skeptic: the coordinator isn't told of the outage of ${news.since}: it may have been, days ago`,
        );
      else await run(SELF, [told.main, text, key], told);
      step = "both are told, but noting that";
      if (news) outageTold(env, program, news.since);
    } catch (e) {
      console.error(`skeptic: ${step} failed (${wordsOf(e)}): a run some minutes from now tries again`);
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

if (isMain(import.meta.url)) {
  const [main, text, key] = process.argv.slice(2);
  if (!main || !text || !key) throw new Error(`${SELF} <main checkout> <text> <key>`);
  deliver(main, text, key);
}
