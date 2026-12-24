// What the tick tells the coordinator's mailbox (cut from steps.ts, RISA-5075): one text once per key, or
// one about a session request it filed.
import { markRequest } from "../sessions/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { send } from "../commands/message-send.ts";
import { readState, updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";

/** Sends TEXT to this project's own mailbox (commands/message-send.ts), the one the coordinator reads, or to its session TO. */
export type Tell = (text: string, to?: string) => void;

/** The default Tell: commands/message-send.ts's send to the own project, from the dispatcher, under P.main's config. */
export function mailboxTell(p: ReturnType<typeof pathsOf>, env: NodeJS.ProcessEnv): Tell {
  return (text, to) => {
    const file = env.RISA_CONFIG || configIn(p.main);
    if (!file) throw new Error(`no project config in ${p.main}`);
    // The dispatcher's own send: never the coordinator's or a job's (send's backlog-folder routing).
    const { RISA_JOB_ID: _job, ...rest } = env;
    const sendEnv = { ...rest, RISA_CONFIG: file, RISA_SESSION_NAME: DISPATCH_SESSION };
    const { config } = loadConfig({ path: file, env: sendEnv });
    send({
      main: p.main,
      project: storeNameOf(config),
      text,
      session: DISPATCH_SESSION,
      env: sendEnv,
      ...(to ? { to } : {}),
    });
  };
}

/**
 * Tells the coordinator's mailbox TEXT once per KEY (RISA-2257): a start it ordered that parked or
 * failed, or the dispatcher's own hotfix that didn't open. The key goes in the dispatcher's
 * state (coordinatorTold) before the send, so a repeat tick sends none, a failed send included
 * (its line says so); scheduling/pick-words.ts coordinatorTells drops it once its cause passed (a
 * `pin:` key, step-pin.ts).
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
 * Tells the coordinator's mailbox TEXT about R, a request it filed; a failed send is
 * noted on R (tellFailed), as a failed notice is (RISA-2230). Returns whether it sent.
 */
export function tellCoordinator(
  p: ReturnType<typeof pathsOf>,
  r: { id: string },
  text: string,
  { tell, out }: { tell: Tell; out: (l: string) => void },
) {
  try {
    tell(text);
    out(`  told the coordinator's mailbox`);
    return true;
  } catch (e) {
    const tellFailed = e instanceof Error ? e.message : String(e);
    out(`  its coordinator message failed: ${tellFailed}`);
    try {
      markRequest(p.requests, r.id, { tellFailed });
    } catch (err) {
      // fallback: the request is gone; only its note is lost
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        out(
          `steps: noting request ${r.id}'s failed message failed: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return false;
  }
}
