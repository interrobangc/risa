// hand-over.ts: a request that is the coordinator's, passed to it by the command itself
// (RISA-4701, RISA-5728). `hotfix --open`, `session request` and `dispatch --restart` ask here
// first: run by a backlog-kind session (the main one, an extra one, a researcher; never a task, whose
// steps the coordinator gave it) in a project with a coordinator, the request goes to the coordinator's
// mailbox whole, the caller says so and ends well, and nothing is made. With none live just now it waits
// there for the next one, unless the user's "now" has the caller do it (`--now`); a restart is handed
// over to a live one only.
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
import { coordinatorKept } from "../shared/dispatch-names.ts";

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
  /** The sender; null: no session, as the user's own terminal. */
  session: string | null;
  to: string;
  env: Env;
  /** The caller's own id for it: sent again under it, it is the same message. */
  storeId?: string;
}) => string;

const require = createRequire(import.meta.url);
// By their URLs: a fixture that copies the front door then copies them too (test-loops-files.mjs).
const LIVE = fileURLToPath(new URL("./coordinator-live.ts", import.meta.url));
const CALLER = fileURLToPath(new URL("./caller-identity.ts", import.meta.url));
const liveModule = (): typeof import("./coordinator-live.ts") => require(LIVE);
const callerModule = (): typeof import("./caller-identity.ts") => require(CALLER);
const RECORD = fileURLToPath(new URL("./record.ts", import.meta.url));
const recordModule = (): typeof import("./record.ts") => require(RECORD);
const BACKEND = fileURLToPath(new URL("../store/live-backend.ts", import.meta.url));
const backendModule = (): typeof import("../store/live-backend.ts") => require(BACKEND);

/** Whether ENV names a hub: with none there are no messages, and the dispatcher keeps no coordinator. */
export const hasHub = (env: Env) => backendModule().hubConfigured(env as NodeJS.ProcessEnv);

/** Who hands over, and whether a coordinator is live to take it now. */
export type HandsOver = { session: string; live: boolean };

/**
 * Whether what the caller asks for is the coordinator's to do: null when the caller does it itself (Risa's
 * own call, a caller that is no backlog-kind session or is a task, a project with no coordinator), else who
 * hands it over. A project has a coordinator while its dispatcher keeps one (coordinatorKept), live just now, on
 * any machine, or not. LIVEONLY (a restart): while one is live, kept or not.
 */
export function handOverTo({
  main,
  env,
  liveOnly = false,
}: {
  main: string;
  env: Env;
  liveOnly?: boolean;
}): HandsOver | null {
  if (env[NO_HAND_OVER]) return null;
  const dir = env.RISA_SESSIONS_DIR || recordModule().sessionsDirOf(main);
  if (!liveOnly && !coordinatorKept(env, hasHub(env))) return null;
  const session = callerModule().callerIdentity(main, env);
  const record = session ? recordModule().readRecord(dir, session) : null;
  if (!session || record?.kind !== "backlog" || record.role === "task") return null;
  const live = liveModule().roleUp(liveModule().COORDINATOR, main, { dir, env });
  return liveOnly && !live ? null : { session, live };
}

/** Why `--now` can't have the caller do WHAT itself: a coordinator is live. */
export const nowRefusal = (what: string) =>
  `a coordinator is live, so ${what} is its to open: run it without --now`;

/** What is printed once a message to the coordinator went out. */
export const handedLine = (what: string, live: boolean) =>
  live
    ? `Handed to the live coordinator: ${what}. Nothing was done here; it does it and answers you.`
    : `Handed to the coordinator: ${what}. None is live, so it waits in its mailbox for the next one; nothing was done here. On the user's "now", run it again with --now.`;

/** Sends TEXT from SESSION (null: no session) to the session TO of this project, under STOREID where it may be sent again; the send's line. Throws when it can't. */
export function sendWithin(
  {
    main,
    env,
    session,
    to,
    storeId,
  }: { main: string; env: Env; session: string | null; to: string; storeId?: string },
  text: string,
  send: Send,
): string {
  const project = storeNameOf(loadConfig({ env }).config);
  return send({ main, project, text, session, to, env, ...(storeId ? { storeId } : {}) });
}

/** Sends TEXT from the backlog-kind SESSION to the project's coordinator; as sendWithin. */
export const toCoordinator = (
  from: { main: string; env: Env; session: string },
  text: string,
  send: Send,
): string => sendWithin({ ...from, to: "coordinator" }, text, send);

/**
 * Null when the caller carries on itself; else the exit code, the request sent to the coordinator
 * (0, queued for a hub that is down included) or not sent (1), and nothing made either way. NOW: the
 * user can't wait, so with none live the caller does it itself, and with one live it is refused.
 */
export function handOver({
  main,
  env,
  request,
  send,
  now = false,
  liveOnly = false,
}: {
  main: string;
  env: Env;
  request: Request;
  send: Send;
  now?: boolean;
  liveOnly?: boolean;
}): number | null {
  let to: HandsOver | null;
  try {
    to = handOverTo({ main, env, liveOnly });
  } catch (e) {
    console.error(`${toolCmd.prd}: ${e instanceof Error ? e.message : String(e)}: nothing was done`);
    return 1;
  }
  if (!to || (now && !to.live)) return null;
  const refusal = now ? nowRefusal(request.what) : request.refusal;
  if (refusal) {
    console.error(`${toolCmd.prd}: ${refusal}`);
    return 1;
  }
  try {
    console.log(toCoordinator({ main, env, session: to.session }, request.text, send));
    console.log(handedLine(request.what, to.live));
    return 0;
  } catch (e) {
    console.error(`${toolCmd.prd}: ${(e instanceof Error ? e.message : String(e)).replace(/\n/g, "; ")}`);
    console.error(
      `${toolCmd.prd}: ${request.what} is the coordinator's, and wasn't handed to it: nothing was done`,
    );
    return 1;
  }
}
