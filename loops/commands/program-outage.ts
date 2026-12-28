// What a skeptic's run tells of a program that is out (review's ReviewerLaunch: onOutage, onAnswer): one
// report to the user and one message to the coordinator an outage, on this machine, and none until that
// program has answered again (providers' noteOutage). Each run still tries the program first, so the checks
// go back to it by themselves. The report is filed under a key of the outage's own (its start), once in the
// asks' store or its queue, in the project that noted the outage first, whoever tells: so two tellers, or one
// that died on the way, still make one. The message goes where the report was filed now, or the note is marked by
// this run: again only where a run filed the report and couldn't mark the note. One that can't be filed is said,
// and a later run tells instead. Both are commands of their own, so a hub that hangs holds up nobody's review.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { asksDirOf } from "../attention/door.ts";
import { CONFIG_NAME, configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { MAX_TEXT, deliverLocal, ownMailbox } from "../messaging/door.ts";
import { clearOutage, noteOutage, outageKey, outageTold } from "../providers/door.ts";
import { headOf, isMain } from "../shared/is-main.mjs";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { ONCE_LINE } from "./ask-facts.ts";

/** The topic its report is filed under, and the sender its message names. */
const TOPIC = "skeptics";
/** This file, run as a command: `program-outage.ts <main checkout> <text>` sends the coordinator's message. */
const SELF = "program-outage.ts";
/** How long each command may take. */
const LIMIT_MS = 40_000;

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The project told, by its main checkout, the environment its commands get, and what ends them. */
type Told = { main: string; env: NodeJS.ProcessEnv; stop: AbortSignal };

/** What SCRIPT, a command of this folder, printed for ARGS in TOLD's project; throws saying why it failed. It runs beside its caller, whose own work it doesn't hold up. */
async function run(script: string, args: string[], { main, env, stop }: Told): Promise<string> {
  const child = spawn(process.execPath, [...TS_HOOK_ARGS, join(import.meta.dirname, script), ...args], {
    cwd: main,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: LIMIT_MS,
    signal: stop,
    killSignal: "SIGKILL",
  });
  let out = "";
  let said = "";
  child.stdout.setEncoding("utf8").on("data", (d: string) => void (out += d));
  child.stderr.setEncoding("utf8").on("data", (d: string) => void (said += d));
  const [status, signal] = await new Promise<[number | null, string | null]>((done, failed) => {
    child.once("error", failed);
    child.once("close", (code: number | null, sig: string | null) => done([code, sig]));
  });
  if (status !== 0) {
    const lines = said.trim().split("\n");
    // A crash ends with its stack and node's version: its own line says more.
    const line = lines.find((l) => /^\w*Error: /.test(l)) || lines.at(-1);
    throw new Error(line || (signal ? `killed (${signal})` : `exit ${status}`));
  }
  return out;
}

/** Files TEXT as a report to the user, once under KEY: whether it wasn't there yet. */
const report = async (told: Told, text: string, key: string) =>
  !(await run("ask-front.ts", ["ask", "--topic", TOPIC, "--report", text, "--once", key], told)).includes(
    ONCE_LINE,
  );

/** Puts TEXT in the own mailbox of this process's project, whose main checkout is MAIN: the one its coordinator reads. */
function deliver(main: string, text: string) {
  const project = storeNameOf(loadConfig().config);
  deliverLocal(ownMailbox(main), {
    from: { project, machine: machineName(), session: TOPIC },
    to: project,
    text: text.length > MAX_TEXT ? headOf(text, MAX_TEXT) : text,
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
    // With no note nothing says when it began: one report a day, then.
    const from = news?.since ?? new Date().toISOString().slice(0, 10);
    const text = `${why}, on ${machineName()}. The checks (plans, questions, stalls, landings, code reviews) run on ${model} until it is back, and go back to it by themselves. This is told once an outage.`;
    const told = { ...toldIn(news?.by, main, env), stop };
    let filed: boolean;
    try {
      filed = await report(told, text, `outage ${machineName()} ${outageKey(env, program)} ${from}`);
    } catch (e) {
      console.error(
        `skeptic: telling the user of it failed (${wordsOf(e)}): a run some minutes from now tells`,
      );
      return;
    }
    let marked = false;
    try {
      marked = !!news && outageTold(env, program, news.since);
    } catch (e) {
      console.error(`skeptic: the user is told, but that couldn't be noted: ${wordsOf(e)}`);
    }
    if (!filed && !marked) return;
    try {
      await run(SELF, [told.main, text], told);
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

if (isMain(import.meta.url)) {
  const [main, text] = process.argv.slice(2);
  if (!main || !text) throw new Error(`${SELF} <main checkout> <text>`);
  deliver(main, text);
}
