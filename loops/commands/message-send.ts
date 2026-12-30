// Messaging's sends with their facts gathered from MAIN's checkout (message-facts.ts): what the message
// commands, and any program here that sends a message, call. A program that loads this stops on a broken
// config with one line and exit 2.
import "../config/config-or-exit.ts";
import {
  consoleTo as consoleWith,
  reply as replyWith,
  send as sendWith,
  sendResult as resultWith,
  sendResultHere as resultHereWith,
  sentList as sentWith,
  threadLines as threadWith,
} from "../messaging/door.ts";
import type { SendResult } from "../messaging/door.ts";
import { callerOf, consoleFacts, sendFacts } from "./message-facts.ts";

/** The arguments of messaging's F, its facts left out, with the main checkout they are gathered from. */
type From<F extends (args: any, ...facts: any[]) => unknown> = Parameters<F>[0] & { main: string };
export type SendArgs = From<typeof sendWith>;

/** One message sent (messaging's SendArgs); the line saying where it went. Throws a MessageError when refused. */
export const send = ({ main, ...args }: SendArgs): string => sendWith(args, sendFacts(main, args));

/** send, with where it went beside its line. */
export const sendResult = ({ main, ...args }: SendArgs): SendResult =>
  resultWith(args, sendFacts(main, args));

/** sendResult with the message's hub calls in this process, where a command may await them. */
export const sendResultHere = async ({ main, ...args }: SendArgs): Promise<SendResult> =>
  resultHereWith(args, sendFacts(main, args));

/** A message of the caller's mailbox answered. */
export const reply = async ({ main, ...args }: From<typeof replyWith>): Promise<string> =>
  replyWith(args, callerOf(main, args.env ?? process.env), sendFacts(main, args));

/** What this project's sessions, or one of them, sent. */
export const sentList = async ({ main, ...args }: From<typeof sentWith>) =>
  sentWith(args, sendFacts(main, args).routes());

/** The thread holding a message, as lines. */
export const threadLines = async ({ main, ...args }: From<typeof threadWith>): Promise<string> =>
  threadWith(args, callerOf(main, args.env ?? process.env));

/** A console's signed message (stdin's RAW) filed or sent. READAT: its first send, which read it then, was cut off. */
export const consoleTo = (main: string, raw: string, opts: Parameters<typeof consoleWith>[1] = {}): string =>
  consoleWith(raw, opts, consoleFacts(main, { ...opts, again: opts.readAt !== undefined }));
