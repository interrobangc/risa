// What the tick tells a mailbox (cut from steps.ts, RISA-5075): the coordinator one text once per key, or
// the asker of a session request what came of it.
import { askerOf, askerText, markRequest } from "../sessions/door.ts";
import type { RequestOutcome } from "../sessions/door.ts";
import { COORDINATOR_KIND, DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { configIn, loadConfig, storeNameOf } from "../config/config.ts";
import type { Handed } from "./handed.ts";
import { readState, updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";

/** Sends TEXT to this project's own mailbox, the one the coordinator reads, or to its session TO; STOREID, its own id where it may be sent again. */
export type Tell = (text: string, to?: string, storeId?: string, anyMachine?: boolean) => void;

/**
 * A SEND by the dispatcher under P.main's config: MESSAGE's project, words and address, and its own id where it
 * may be sent again (ANYMACHINE: by another machine's dispatcher too).
 */
export const dispatcherSend =
  (p: Pick<ReturnType<typeof pathsOf>, "main">, env: NodeJS.ProcessEnv, send: Handed["send"]) =>
  (message: {
    project?: string;
    text: string;
    to?: string;
    storeId?: string;
    anyMachine?: boolean;
  }): void => {
    const file = env.RISA_CONFIG || configIn(p.main);
    if (!file) throw new Error(`no project config in ${p.main}`);
    // The dispatcher's own send: never the coordinator's or a job's (send's backlog-folder routing).
    const { RISA_JOB_ID: _job, ...rest } = env;
    const sendEnv = { ...rest, RISA_CONFIG: file, RISA_SESSION_NAME: DISPATCH_SESSION };
    const project = message.project ?? storeNameOf(loadConfig({ path: file, env: sendEnv }).config);
    send({ main: p.main, session: DISPATCH_SESSION, env: sendEnv, ...message, project });
  };

/** The default Tell: a SEND to the own project, from the dispatcher, under P.main's config. */
export function mailboxTell(
  p: ReturnType<typeof pathsOf>,
  env: NodeJS.ProcessEnv,
  send: Handed["send"],
): Tell {
  const out = dispatcherSend(p, env, send);
  return (text, to, storeId, anyMachine) =>
    out({
      text,
      ...(to ? { to } : {}),
      ...(storeId ? { storeId } : {}),
      ...(anyMachine ? { anyMachine } : {}),
    });
}

/**
 * Tells the coordinator's mailbox TEXT once per KEY (RISA-2257): a start it ordered that parked or
 * failed, say. The key goes in the dispatcher's
 * state (coordinatorTold) before the send, so a repeat tick sends none, a failed send included
 * (its line says so); scheduling/pick-words.ts coordinatorTells drops it once its cause passed.
 * Returns whether it sent.
 */
export function tellOnce(
  p: ReturnType<typeof pathsOf>,
  key: string,
  text: string,
  { tell, out, now }: { tell: Tell; out: (l: string) => void; now: number },
) {
  if (readState(p.state).coordinatorTold?.[key]) return false;
  updateState(p.state, (s) => {
    s.coordinatorTold = { ...s.coordinatorTold, [key]: new Date(now).toISOString() };
  });
  try {
    tell(text);
    out(`  ${key}: told the coordinator's mailbox`);
    return true;
  } catch (e) {
    out(`  ${key}: its coordinator message failed: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/**
 * Tells the asker of R (sessions' askerOf) of its OUTCOME, and WHY, in its mailbox; a failed send is
 * noted on R (tellFailed), as a failed notice is (RISA-2230). R says it is untold from before the send until it went, so
 * one cut off or refused is sent again by a later tick (step-watch.ts), under the same id. Returns whether it sent.
 */
export function tellAsker(
  p: ReturnType<typeof pathsOf>,
  r: Parameters<typeof askerOf>[0],
  { outcome, why }: { outcome: RequestOutcome; why?: string },
  { tell, out }: { tell: Tell; out: (l: string) => void },
) {
  const text = askerText(r, { outcome, why });
  const storeId = `session-request-${r.id}-${Date.parse(r.requestedAt)}-${outcome}`;
  const note = (fields: Parameters<typeof markRequest>[2]) => {
    try {
      markRequest(p.requests, r.id, fields);
    } catch (err) {
      // fallback: the request is gone, or keeps its message as untold: it goes again under its id, once
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        out(
          `steps: noting request ${r.id}'s message failed: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
  };
  const asker = askerOf(r) ?? COORDINATOR_KIND;
  try {
    // The project's own mailbox is the coordinator's.
    tell(text, asker === COORDINATOR_KIND ? undefined : asker, storeId);
    out(`  told the ${asker}'s mailbox`);
    note({ untold: undefined, tellFailed: undefined });
    return true;
  } catch (e) {
    const tellFailed = e instanceof Error ? e.message : String(e);
    out(`  its message to the ${asker} failed: ${tellFailed}`);
    note({ tellFailed });
    return false;
  }
}
