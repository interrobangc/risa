// What the state tender's log lines may hold: no hub password.
import { redact } from "../store/hub-db.ts";

/** TEXT with every URL's password masked (redact, anywhere in it). */
export const scrub = (text: string) =>
  String(text).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`]*@/gi, (u) => redact(u));

/** An error's message for the log, every URL in it redacted: a driver's may name one whole. */
export const message = (e: unknown) => scrub(e instanceof Error ? e.message : String(e));
