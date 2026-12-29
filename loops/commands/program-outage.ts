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
import { existsSync } from "node:fs";
import { asksDirOf } from "../attention/door.ts";
import { loadConfig, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { DONE_KEEP_MS, MAX_TEXT, deliverLocal, ownMailbox } from "../messaging/door.ts";
import { clearOutage, noteOutage, outageKey, outageTold } from "../providers/door.ts";
import { headOf, isMain } from "../shared/is-main.mjs";
import { projectEnv, reportOnce, runCommand } from "./report-once.ts";
import type { Told } from "./report-once.ts";

/** The topic its report is filed under, and the sender its message names. */
const TOPIC = "skeptics";
/** This file, run as a command: `program-outage.ts <main checkout> <text> <key> [<since>]` sends the coordinator's message. */
const SELF = "program-outage.ts";
const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * How long after an outage began its message may still be sent: an hour less than a done message is kept, so one sent
 * before is still there with its key, whoever prunes the mailbox meanwhile.
 */
const SEND_WITHIN_MS = DONE_KEEP_MS - 60 * 60_000;

/**
 * Puts TEXT, once under KEY, in the own mailbox of this process's project, whose main checkout is MAIN: the one its
 * coordinator reads. Not for an outage SINCE too long ago: it may have been sent, done and forgotten.
 */
function deliver(main: string, text: string, key: string, since?: string) {
  const now = Date.now();
  if (since && now - Date.parse(since) >= SEND_WITHIN_MS)
    return console.error(
      `skeptic: the coordinator isn't told of the outage of ${since}: it may have been, days ago`,
    );
  const project = storeNameOf(loadConfig().config);
  deliverLocal(ownMailbox(main), {
    from: { project, machine: machineName(), session: TOPIC },
    to: project,
    text: text.length > MAX_TEXT ? headOf(text, MAX_TEXT) : text,
    storeId: key,
    now,
  });
}

/** Where the outage first noted by the project BY is told: there while it is on this machine, else in MAIN, under ENV. */
function toldIn(by: string | undefined, main: string, env: NodeJS.ProcessEnv): Omit<Told, "stop"> {
  if (!by || by === main || !existsSync(by))
    return { main, env: { ...env, RISA_ASKS_DIR: env.RISA_ASKS_DIR || asksDirOf(main, env) } };
  return { main: by, env: projectEnv(by, env) };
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
      await reportOnce(told, { topic: TOPIC, text, key });
      step = "the user is told, but the coordinator's message";
      await runCommand(SELF, [told.main, text, key, ...(news ? [news.since] : [])], told);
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
  const [main, text, key, since] = process.argv.slice(2);
  if (!main || !text || !key) throw new Error(`${SELF} <main checkout> <text> <key> [<since>]`);
  deliver(main, text, key, since);
}
