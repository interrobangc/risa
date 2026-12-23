// hand-over.ts: a request that is the live coordinator's, passed to it by the command itself
// (RISA-4701). `hotfix --open` and `dispatch --restart` ask here first: run by a backlog session
// (the main one, a named one, a researcher; never a task, whose steps the coordinator gave it)
// while a coordinator is live on this machine, the request goes to the coordinator's mailbox
// whole, the caller says so and ends well, and nothing is made.
//
// Risa's own callers (the dispatcher, autostart, recovery) set RISA_NO_HAND_OVER=1 on the child
// they run, since they can carry a backlog session's RISA_SESSION_NAME. It never reaches a
// session: `dispatch --restart` takes it out of the dispatcher it starts, session.sh unsets it.
//
// The send is the caller's (commands/message-send.ts). The front door loads this file on every command, so
// it loads what it reads only when asked.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadConfig, storeNameOf, toolCmd } from "../config/config.ts";

type Env = Record<string, string | undefined>;

/** Set by Risa's own callers on the command they run: it does its work, whoever's name it inherits. */
export const NO_HAND_OVER = "RISA_NO_HAND_OVER";

/** ENV for one of Risa's own calls of a command that hands over: marked, so it never does. */
export const ownCall = (env: Env = process.env): NodeJS.ProcessEnv =>
  ({ ...env, [NO_HAND_OVER]: "1" }) as NodeJS.ProcessEnv;

/** What is asked: in a few words, the message in full, and why it can't be sent as it stands (else null). */
export type Request = { what: string; text: string; refusal?: string | null };

/** Puts a message in a mailbox; its answer is the line to print. */
export type Send = (message: {
  main: string;
  project: string;
  text: string;
  session: string;
  to: string;
  env: Env;
}) => string;

const require = createRequire(import.meta.url);
// By their URLs: a fixture that copies the front door then copies them too (test-loops-files.mjs).
const LIVE = fileURLToPath(new URL("./coordinator-live.ts", import.meta.url));
const CALLER = fileURLToPath(new URL("./caller-session.ts", import.meta.url));
const liveModule = (): typeof import("./coordinator-live.ts") => require(LIVE);
const callerModule = (): typeof import("./caller-session.ts") => require(CALLER);
const RECORD = fileURLToPath(new URL("./record.ts", import.meta.url));
const recordModule = (): typeof import("./record.ts") => require(RECORD);

/** The caller's session when it is a live coordinator's to act for, by the records in DIR; else null. */
function askingSession(main: string, env: Env, dir: string): string | null {
  if (!liveModule().coordinatorLiveIn(dir)) return null;
  const name = callerModule().callerSession(main, env);
  const record = name ? recordModule().readRecord(dir, name) : null;
  return record?.kind === "backlog" && record.role !== "task" ? name : null;
}

/**
 * Null when the caller carries on itself; else the exit code, the request sent to the coordinator
 * (0, queued for a hub that is down included) or not sent (1), and nothing made either way.
 */
export function handOver({
  main,
  env,
  request,
  send,
}: {
  main: string;
  env: Env;
  request: Request;
  send: Send;
}): number | null {
  if (env[NO_HAND_OVER]) return null;
  const session = askingSession(main, env, env.RISA_SESSIONS_DIR || recordModule().sessionsDirOf(main));
  if (!session) return null;
  if (request.refusal) {
    console.error(`${toolCmd.prd}: ${request.refusal}`);
    return 1;
  }
  try {
    const project = storeNameOf(loadConfig({ env }).config);
    console.log(send({ main, project, text: request.text, session, to: "coordinator", env }));
    console.log(
      `Handed to the live coordinator: ${request.what}. Nothing was done here; it does it and answers you.`,
    );
    return 0;
  } catch (e) {
    console.error(`${toolCmd.prd}: ${(e instanceof Error ? e.message : String(e)).replace(/\n/g, "; ")}`);
    console.error(
      `${toolCmd.prd}: ${request.what} is the live coordinator's, and wasn't handed to it: nothing was done`,
    );
    return 1;
  }
}
