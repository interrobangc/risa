// The envelope of phone chat's own path (realtime-chat-courier-1): version 2, signed with the console key.
// Unlike the shared mailbox's console signature (messages.ts consoleSig) it covers the project and the
// path, so a message can't be replayed into another. risa-console signs the same bytes.
import { createHmac, timingSafeEqual } from "node:crypto";
import { SESSION_NAME_RULE, isSessionName } from "../shared/session-name.ts";
import { MAX_CONSOLE_ID } from "./console-send.ts";
import { MessageError } from "./messages.ts";
import type { ConsoleKey } from "./messages.ts";

export const ENVELOPE_VERSION = 2;
/** The path a phone's outbox entry names for good at its first send. */
export const COURIER_PATH = "courier";

/** One console message as the phone made it; a retry never changes it. */
export type ConsoleEnvelope = {
  version: number;
  path: string;
  project: string;
  id: string;
  to: string;
  text: string;
  /** The phone's time, exactly as `toISOString()` writes it: the hub keeps a time, and the signature covers these characters. */
  sentAt: string;
  sig: string;
};

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const SIG = /^[0-9a-f]{64}$/;

/** The hex HMAC-SHA256 of ENVELOPE under KEY. */
export const consoleSigV2 = (key: ConsoleKey, e: Omit<ConsoleEnvelope, "sig">): string =>
  createHmac("sha256", key)
    .update(JSON.stringify([e.version, e.path, e.project, e.id, e.to, e.text, e.sentAt]), "utf8")
    .digest("hex");

/** Whose word ENVELOPE is: the user's, an unverified claim (no KEY on this machine), or a bad signature. */
export function verifyConsoleEnvelope(e: ConsoleEnvelope, key: ConsoleKey | null): "user" | "claim" | "bad" {
  if (!key) return "claim";
  if (!isText(e.sig) || !SIG.test(e.sig)) return "bad";
  const good = timingSafeEqual(Buffer.from(consoleSigV2(key, e), "hex"), Buffer.from(e.sig, "hex"));
  return good ? "user" : "bad";
}

/** What a hook's text with phone mail opens with: the take's TOKEN and its messages' IDS. */
export const takeMark = (token: string, ids: string[]) => `[phone-chat take=${token} ids=${ids.join(",")}]`;
const TAKE_MARK = /^\[phone-chat take=([\w-]+) ids=([\w.:,-]+)\]/;

/** The take a hook's TEXT is of, by the mark it opens with; null for any other text, one that quotes a mark further in too. */
export function readTakeMark(text: string): { token: string; ids: string[] } | null {
  const [, token, ids] = TAKE_MARK.exec(text) ?? [];
  return token && ids ? { token, ids: ids.split(",") } : null;
}

/** V as a time written by `toISOString()`, or a MessageError. */
export function envelopeTime(v: unknown): string {
  if (isText(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v) return v;
  throw new MessageError("not sent: sentAt must be a time as toISOString() writes it");
}

/** V as a console message's id, or a MessageError. */
export function envelopeId(v: unknown): string {
  // It is printed in the marker `[c:<id>]`, which must stay one word.
  if (isText(v) && v.length <= MAX_CONSOLE_ID && /^[\w.:-]+$/.test(v)) return v;
  throw new MessageError(`not sent: id must be 1 to ${MAX_CONSOLE_ID} letters, digits or . _ : -`);
}

/** V's envelope, its shape checked; a MessageError names what is wrong. The signature is checked at the take. */
export function parseEnvelope(v: any): ConsoleEnvelope {
  if (v?.version !== ENVELOPE_VERSION || v.path !== COURIER_PATH)
    throw new MessageError(
      `not sent: the envelope must be version ${ENVELOPE_VERSION}, path ${COURIER_PATH}`,
    );
  if (!isText(v.project)) throw new MessageError("not sent: the envelope needs its project");
  if (!isSessionName(v.to))
    throw new MessageError(`not sent: to must be a session's name (${SESSION_NAME_RULE})`);
  // Postgres text holds no NUL: refused here, as changing the text would break its signature.
  if (typeof v.text !== "string" || !v.text.trim() || v.text.includes("\u0000"))
    throw new MessageError("not sent: a message needs its text, with no NUL in it");
  if (!isText(v.sig) || !SIG.test(v.sig))
    throw new MessageError("not sent: sig must be 64 lowercase hex characters");
  return {
    version: v.version,
    path: v.path,
    project: v.project,
    id: envelopeId(v.id),
    to: v.to,
    text: v.text,
    sentAt: envelopeTime(v.sentAt),
    sig: v.sig,
  };
}
