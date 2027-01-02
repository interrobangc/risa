// Phone chat's messages for the tests: a signed envelope from a fictional phone, and a project switched on.
import type { Db } from "../store/hub-db.ts";
import {
  COURIER_PATH,
  ENVELOPE_VERSION,
  PICTURES_VERSION,
  consoleSigV2,
  consoleSigV3,
} from "./console-envelope.ts";
import type { ConsoleEnvelope } from "./console-envelope.ts";
import { consoleOps } from "./hub-console.ts";
import { hashOf } from "./hub-pictures.ts";
import type { Bytes, PictureType } from "./hub-pictures.ts";
import type { AppendAsk, RunTurnEntry } from "./hub-run-turns.ts";
import type { SentFileAsk } from "./hub-sent-files.ts";

/** The fictional console key, and its text as `console.key` holds it. */
export const KEY_TEXT = "ab".repeat(32);
export const KEY = Buffer.from(KEY_TEXT, "hex");

let n = 0;
/** A message to bakery's scout, signed under KEY; OVER changes what is signed. */
export function envelope(over: Partial<Omit<ConsoleEnvelope, "sig">> = {}): ConsoleEnvelope {
  const e = {
    version: ENVELOPE_VERSION,
    path: COURIER_PATH,
    project: "bakery",
    id: `phone-${process.pid}-${++n}`,
    to: "scout",
    text: "is the oven hot?",
    sentAt: new Date().toISOString(),
    ...over,
  };
  return { ...e, sig: (e.version === PICTURES_VERSION ? consoleSigV3 : consoleSigV2)(KEY, e) };
}

/** A PNG's first bytes and TEXT, SIZE bytes in all where given: enough of one for the hub. */
export function png(text = "a loaf", size?: number): Bytes {
  const start = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(text)]);
  return size === undefined ? start : Buffer.concat([start, Buffer.alloc(size - start.length)]);
}

/** A message with FILES as its pictures, all of TYPE: its envelope, signed as OVER has it, and their base64. */
export function pictured(
  files: Bytes[],
  over: Partial<Omit<ConsoleEnvelope, "sig">> = {},
  type: PictureType = "image/png",
) {
  const pictures = files.map((f) => ({ type, sha256: hashOf(f) }));
  const data = files.map((f) => f.toString("base64"));
  return { e: envelope({ version: PICTURES_VERSION, pictures, ...over }), data };
}

/**
 * PROJECT's messages switched to this path. A turn's time is in whole milliseconds, the switch's is finer: one said in
 * the switch's own millisecond counts as before it, so what a test says next is a few later.
 */
export async function switchOn(db: Db, project: string): Promise<void> {
  await consoleOps["console.switch"](db, { project });
  await new Promise((done) => setTimeout(done, 5));
}

/** A project no other test uses, its messages switched to this path. */
export async function switchedProject(db: Db): Promise<string> {
  const project = `bakery-${process.pid}-${++n}`;
  await switchOn(db, project);
  return project;
}

/** A take by PROJECT's scout on the machine galley, under a token of its own; OVER changes it. */
export const takeAsk = (project: string, over: Record<string, unknown> = {}) => ({
  project,
  name: "scout",
  machine: "galley",
  run: "run-1",
  conversation: `conversation-of-${project}`,
  token: `token-${process.pid}-${++n}`,
  room: 9_000,
  ...over,
});

/** An append of PROJECT's scout's conversation from its start, with nothing read; OVER changes it. */
export const appendAsk = (project: string, over: Partial<AppendAsk> = {}): AppendAsk => ({
  project,
  name: "scout",
  machine: "galley",
  run: "run-1",
  conversation: `conversation-of-${project}`,
  from: 0,
  to: 0,
  end: false,
  entries: [],
  ...over,
});

/** A put of BYTES, a file of a send of its own by PROJECT's scout, now; OVER changes it. */
export const sentFile = (
  project: string,
  bytes: Bytes = png(),
  over: Partial<SentFileAsk> = {},
): SentFileAsk => ({
  project,
  name: "scout",
  machine: "galley",
  conversation: `conversation-of-${project}`,
  entry: `send-${process.pid}-${++n}`,
  n: 0,
  at: new Date().toISOString(),
  file: "loaf.png",
  size: bytes.length,
  caption: null,
  state: null,
  data: bytes.toString("base64"),
  ...over,
});

/** An answer TEXT, the only block of ENTRY. */
export const said = (
  entry: string,
  text: string,
  at: string | null = new Date().toISOString(),
): RunTurnEntry => ({
  entry,
  block: 0,
  role: "assistant",
  text,
  at,
});
