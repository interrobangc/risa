// The envelope of phone chat's own path (realtime-chat-courier-1), signed with the console key: version 2, or
// version 3 for a message with pictures (message-pictures), which signs each one's type and hash too.
// Unlike the shared mailbox's console signature (messages.ts consoleSig) it covers the project and the
// path, so a message can't be replayed into another. risa-console signs the same bytes.
import { createHmac, timingSafeEqual } from "node:crypto";
import { SESSION_NAME_RULE, isSessionName } from "../shared/session-name.ts";
import { MAX_CONSOLE_ID } from "./console-send.ts";
import { MAX_PICTURES, isPictureType } from "./hub-pictures.ts";
import type { Picture } from "./hub-pictures.ts";
import { MessageError } from "./messages.ts";
import type { ConsoleKey } from "./messages.ts";

export const ENVELOPE_VERSION = 2;
/** A message with pictures. */
export const PICTURES_VERSION = 3;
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
  /** Version 3's alone: 1 to MAX_PICTURES. */
  pictures?: Picture[];
  sig: string;
};

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
/** A SHA-256, in hex. */
const HEX64 = /^[0-9a-f]{64}$/;

const hmac = (key: ConsoleKey, parts: unknown[]) =>
  createHmac("sha256", key).update(JSON.stringify(parts), "utf8").digest("hex");
const signedParts = (e: Omit<ConsoleEnvelope, "sig">) => [
  e.version,
  e.path,
  e.project,
  e.id,
  e.to,
  e.text,
  e.sentAt,
];
/** The hex HMAC-SHA256 of ENVELOPE under KEY. */
export const consoleSigV2 = (key: ConsoleKey, e: Omit<ConsoleEnvelope, "sig">): string =>
  hmac(key, signedParts(e));
/** The same of one with pictures: a list of each one's type and hash stands last. */
export const consoleSigV3 = (key: ConsoleKey, e: Omit<ConsoleEnvelope, "sig">): string =>
  hmac(key, [...signedParts(e), (e.pictures ?? []).map((p) => [p.type, p.sha256])]);

/** Whose word ENVELOPE is: the user's, an unverified claim (no KEY on this machine), or a bad signature. */
export function verifyConsoleEnvelope(e: ConsoleEnvelope, key: ConsoleKey | null): "user" | "claim" | "bad" {
  if (!key) return "claim";
  if (!isText(e.sig) || !HEX64.test(e.sig)) return "bad";
  const hasPictures = e.version === PICTURES_VERSION;
  // Pictures no signature covers.
  if (e.pictures && !hasPictures) return "bad";
  const sig = (hasPictures ? consoleSigV3 : consoleSigV2)(key, e);
  const good = timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(e.sig, "hex"));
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

/** V as a message's pictures, or a MessageError. */
function envelopePictures(v: unknown): Picture[] {
  if (!Array.isArray(v) || !v.length || v.length > MAX_PICTURES)
    throw new MessageError(`not sent: a message takes 1 to ${MAX_PICTURES} pictures`);
  return v.map((p, n) => {
    if (!isPictureType(p?.type))
      throw new MessageError(`not sent: picture ${n + 1} must be a PNG, a JPEG, a WebP or a GIF`);
    if (!isText(p.sha256) || !HEX64.test(p.sha256))
      throw new MessageError(`not sent: picture ${n + 1} needs its SHA-256, 64 lowercase hex characters`);
    return { type: p.type, sha256: p.sha256 };
  });
}

/** V's envelope, its shape checked; a MessageError names what is wrong. The signature is checked at the take. */
export function parseEnvelope(v: any): ConsoleEnvelope {
  const hasPictures = v?.version === PICTURES_VERSION;
  if ((v?.version !== ENVELOPE_VERSION && !hasPictures) || v.path !== COURIER_PATH)
    throw new MessageError(
      `not sent: the envelope must be version ${ENVELOPE_VERSION}, or ${PICTURES_VERSION} with pictures, path ${COURIER_PATH}`,
    );
  if (!hasPictures && v.pictures !== undefined)
    throw new MessageError(`not sent: pictures need an envelope of version ${PICTURES_VERSION}`);
  if (!isText(v.project)) throw new MessageError("not sent: the envelope needs its project");
  if (!isSessionName(v.to))
    throw new MessageError(`not sent: to must be a session's name (${SESSION_NAME_RULE})`);
  // Postgres text holds no NUL: refused here, as changing the text would break its signature.
  if (typeof v.text !== "string" || (!v.text.trim() && !hasPictures) || v.text.includes("\u0000"))
    throw new MessageError("not sent: a message needs its text, with no NUL in it");
  if (!isText(v.sig) || !HEX64.test(v.sig))
    throw new MessageError("not sent: sig must be 64 lowercase hex characters");
  return {
    version: v.version,
    path: v.path,
    project: v.project,
    id: envelopeId(v.id),
    to: v.to,
    text: v.text,
    sentAt: envelopeTime(v.sentAt),
    ...(hasPictures ? { pictures: envelopePictures(v.pictures) } : {}),
    sig: v.sig,
  };
}
