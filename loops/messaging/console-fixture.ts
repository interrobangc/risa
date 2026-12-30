// Phone chat's messages for the tests: a signed envelope from a fictional phone, and a project switched on.
import type { Db } from "../store/hub-db.ts";
import { COURIER_PATH, ENVELOPE_VERSION, consoleSigV2 } from "./console-envelope.ts";
import type { ConsoleEnvelope } from "./console-envelope.ts";
import { consoleOps } from "./hub-console.ts";
import type { AppendAsk, RunTurnEntry } from "./hub-run-turns.ts";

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
  return { ...e, sig: consoleSigV2(KEY, e) };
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
