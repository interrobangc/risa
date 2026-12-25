// What a skeptic's run tells of a program that is out (review's ReviewerLaunch: onOutage, onAnswer): one
// report to the user and one message to the coordinator an outage, on this machine, and none until that
// program has answered again (providers' noteOutage). Each run still tries the program first, so the checks
// go back to it by themselves. A report that can't be filed is said, and the next run tells instead. Where the
// machine's note can't be written, it is this project's, in its `.loops`: one report a project.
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
export function outageTeller(main: string, env: NodeJS.ProcessEnv) {
  const beside = join(main, ".loops", ".program-outages");
  /** DO, its failure said after WHAT. Whether it went. */
  const tried = (what: string, act: () => void): boolean => {
    try {
      act();
      return true;
    } catch (e) {
      console.error(`skeptic: ${what}: ${wordsOf(e)}`);
      return false;
    }
  };
  return {
    onOutage(program: string, why: string, model: string) {
      let news = true;
      const noted = tried(`${why}, and that couldn't be noted`, () => {
        news = noteOutage(env, program, why, { beside });
      });
      if (!news) return;
      const text = `${why}, on ${machineName()}. The checks (plans, questions, stalls, landings, code reviews) run on ${model} until it is back, and go back to it by themselves. This is told once an outage.`;
      // With no folder for a note, a report still standing with the same words is what keeps it to one.
      const more = noted ? [] : ["--unless-same"];
      if (
        !tried("telling the user of it failed, so the next run tells", () => report(main, text, env, more))
      ) {
        if (noted) tried("its note couldn't be cleared", () => clearOutage(env, program, beside));
        return;
      }
      // Unnoted, each run comes here: the user's report is enough.
      if (!noted) return;
      tried("the user is told, but that couldn't be noted", () => outageTold(env, program, beside));
      tried("the user is told, but the coordinator's message failed", () => message(main, text, env));
    },
    onAnswer(program: string) {
      tried("the note of an outage that is over is still there", () => clearOutage(env, program, beside));
    },
  };
}
