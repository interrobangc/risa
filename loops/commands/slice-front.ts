// A slice's own session, by the words new.sh, rotate.sh and rotate-into.sh run (RISA-912, RISA-5043): build
// starts it (build/slice-start.ts) and readies its rerun (build/redo.ts); this reads the arguments, hands in
// how scheduling picks the account, and prints. The main checkout is RISA_MAIN, else the current repo's
// first worktree; the records' folder RISA_SESSIONS_DIR, else its .loops/.sessions.
//
//   node slice-front.ts start <topic> <n> [--continue] [--brief <file>] [--rotation]
//       `started headless: <name> (<the name SendMessage reaches>); spawn no agent for this slice`; or
//       `headless launch failed: <why>; spawn its agent as usual`, exit 1; or, while another session holds
//       the slice, `nothing started: <which>; spawn no agent for this slice`, exit 3. Each ends `(after
//       waiting <RISA_SLICE_WAITED>)` when new.sh says what it waited on before the worktree (the slice
//       budget, the load gate), so a caller keeping only the last line reads it (RISA-2275).
//   node slice-front.ts restart <topic> <n> [--was <id>]
//       its session stopped, then started again, going on; the same lines and exits. ID: what `holder`
//       printed as the command began (empty: none). A plan that can't be brought up to the saved one starts
//       nothing either, exit 3, its session left as it was
//   node slice-front.ts holder <topic> <n>    whose it is now, a word for restart's --was; an empty line: nobody's
//   node slice-front.ts live <topic> <n>      exit 0 when its record is live and headless, else 1
//   node slice-front.ts enabled               exit 0 when this machine starts slices headless, else 1
//   node slice-front.ts redo <topic> <n> <why> [--plan <file>]
//       its rerun readied, and its line; nothing to rerun: says so, exit 3; a failure exits 1
import {
  redoSlice,
  restartSlice,
  sliceHolder,
  sliceLive,
  startSlice,
  type StartGiven,
  type StartOptions,
  type StartOutcome,
} from "../build/door.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { sliceAccount } from "../scheduling/door.ts";
import { headlessHere } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { promptSources } from "./prompt-sources.ts";

const USAGE =
  "usage: slice-front.ts start <topic> <n> [--continue] [--brief <file>] [--rotation] | restart <topic> <n> [--was <id>] | holder <topic> <n> | live <topic> <n> | redo <topic> <n> <why> [--plan <file>] | enabled";

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Prints LINE, naming what the start waited on before it, when it waited. */
function say(line: string) {
  const waited = process.env.RISA_SLICE_WAITED?.trim();
  console.log(waited ? `${line} (after waiting ${waited})` : line);
}

const given: StartGiven = { account: sliceAccount, say, sideOf: promptSources.sideOf };

/** The start's options in WORDS, or null for ones it doesn't take. */
function startOptions(words: string[]): StartOptions | null {
  const options: StartOptions = { continuing: false, brief: null, rotation: false };
  for (let i = 0; i < words.length; i++) {
    if (words[i] === "--continue") options.continuing = true;
    else if (words[i] === "--rotation") options.rotation = true;
    else if (words[i] === "--brief" && words[i + 1]) options.brief = words[++i] as string;
    else return null;
  }
  return options;
}

/** A start's exit code, once what kept it from starting is said. */
function exitOf(outcome: StartOutcome): number {
  if (!outcome) return 0;
  if ("held" in outcome) {
    say(`nothing started: ${outcome.held}; spawn no agent for this slice`);
    return 3;
  }
  say(`headless launch failed: ${outcome.failed}; spawn its agent as usual`);
  return 1;
}

type Command = (topic: string, n: string, rest: string[]) => Promise<number>;

const COMMANDS: Record<string, Command> = {
  start: async (topic, n, rest) => {
    const options = startOptions(rest);
    return exitOf(options ? await startSlice(topic, n, options, given) : { failed: USAGE });
  },
  restart: async (topic, n, rest) => {
    const taken = !rest.length || (rest.length === 2 && rest[0] === "--was");
    return exitOf(taken ? await restartSlice(topic, n, rest[1], given) : { failed: USAGE });
  },
  holder: async (topic, n) => {
    try {
      console.log(await sliceHolder(topic, n));
      return 0;
    } catch (e) {
      console.error(`slice-session: ${said(e)}`);
      return 1;
    }
  },
  live: async (topic, n) => {
    try {
      return (await sliceLive(topic, n)) ? 0 : 1;
    } catch (e) {
      console.error(`slice-session: live ${topic} ${n}: ${said(e)}`);
      return 1;
    }
  },
  enabled: async () => {
    try {
      return headlessHere(loadMachineConfig()).includes("slice") ? 0 : 1;
    } catch (e) {
      // A machine config that doesn't load lists nothing.
      console.error(`slice-session: can't load the machine config: ${said(e)}`);
      return 1;
    }
  },
  redo: async (topic, n, rest) => {
    const plan = rest.length === 3 && rest[1] === "--plan" ? rest[2] : undefined;
    const done =
      rest.length === 1 || plan ? await redoSlice(topic, n, rest[0] as string, { plan }) : { failed: USAGE };
    if ("failed" in done) {
      console.error(`redo failed: ${done.failed}`);
      return 1;
    }
    console.log("line" in done ? done.line : done.nothing);
    return "line" in done ? 0 : 3;
  },
};

if (isMain(import.meta.url)) {
  const [word = "", topic = "", n = "", ...rest] = process.argv.slice(2);
  const command = Object.hasOwn(COMMANDS, word) ? COMMANDS[word] : undefined;
  if (command) process.exitCode = await command(topic, n, rest);
  else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}
