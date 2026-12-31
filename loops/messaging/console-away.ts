// A console's signed request to turn away mode on or off (RISA-5792): its shape and its signature. What it does to
// the switch is sessions' (consoleFlip). risa-console signs the same bytes, on the machine that runs the command.
import { createHmac, timingSafeEqual } from "node:crypto";
import { MessageError } from "./messages.ts";
import type { ConsoleKey } from "./messages.ts";

/** One tap: ON is what it asks for, SENTAT its time as `toISOString()` writes it. */
export type AwayRequest = { on: boolean; sentAt: string };

/** The oldest request taken: a tap that comes later must not turn the switch behind the user's back. */
const MAX_AGE_MS = 5 * 60_000;
const VERSION = 1;

/** The hex HMAC-SHA256 of a request under KEY. What its list opens with is no message signature's: none stands for it. */
export const awaySig = (key: ConsoleKey, { on, sentAt }: AwayRequest): string =>
  createHmac("sha256", key)
    .update(JSON.stringify(["away", VERSION, on, sentAt]), "utf8")
    .digest("hex");

const refused = (why: string) => new MessageError(`away mode is unchanged: ${why}`);

/** V is a time exactly as `toISOString()` writes it. */
const isWritten = (v: unknown): v is string =>
  typeof v === "string" && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v;

/**
 * The request in RAW, stdin's text, once KEY's signature on it holds and it is of the last MAX_AGE_MS by NOW; else a
 * MessageError of one line. One ahead of this clock at all is refused: a change made after it could be written with an
 * earlier time, and the same tap sent again would then turn it back.
 */
export function readAwayRequest(raw: string, key: ConsoleKey | null, now: number): AwayRequest {
  let v: any;
  try {
    v = JSON.parse(raw);
  } catch {
    throw refused("the request on stdin isn't JSON");
  }
  if (typeof v?.on !== "boolean" || typeof v.sig !== "string")
    throw refused("the request must be one JSON object { on, sentAt, sig }, with on true or false");
  if (!isWritten(v.sentAt)) throw refused("sentAt must be a time as toISOString() writes it");
  const request = { on: v.on, sentAt: v.sentAt };
  if (!key) throw refused("this machine has no console key to check the request with");
  const sig = Buffer.from(awaySig(key, request));
  const given = Buffer.from(v.sig);
  if (given.length !== sig.length || !timingSafeEqual(given, sig))
    throw refused("the request's signature doesn't hold");
  const age = now - Date.parse(v.sentAt);
  if (age < 0) throw refused(`the request is of ${v.sentAt}, ahead of this machine's clock`);
  if (age > MAX_AGE_MS) throw refused(`the request is of ${v.sentAt}, over 5 minutes old: tap again`);
  return request;
}
