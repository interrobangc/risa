// How a `messages --wait` ends without its mail: its session's end or its shell's (WAIT_ENDED_EXIT), or a
// signal, with its last words. The wait itself is wait.ts's, which the door loads on a call.
import { appendFileSync, existsSync } from "node:fs";
import { formatMessages } from "./message-text.ts";
import { lineOf, readConsoleKey } from "./messages.ts";

/** The exit code of a `messages --wait` that stops because the session it waits for has ended (RISA-2744). */
export const WAIT_ENDED_EXIT = 3;

/**
 * The messages, by id, a stamp on the hub may have taken without saying so (stampToPrint), per
 * mailbox of a wait.
 */
export type Unsure = { box: Map<string, any>; own: Map<string, any> };
/** None. */
export const noneUnsure = (): Unsure => ({ box: new Map(), own: new Map() });

/** The signals that end a wait, with their usual exit codes (RISA-3506). */
const WAIT_SIGNALS = { SIGTERM: 143, SIGINT: 130, SIGHUP: 129 } as const;

/** Whose a wait is, for its last words: the session's name, the command that starts it AGAIN, and the session's log. */
export type WaitOf = { session: string; again: string; log: string };

/**
 * What a wait ended by SIGNAL says (RISA-3506): LINE, for stderr, and MAIL, for stdout, null
 * with none: the UNSURES' messages, whose stamp a hub call cut short (the signal reaching its
 * child too) may have made, so no later wait may print them. Any other is unstamped.
 */
export function lastWords(
  signal: string,
  { session, again }: Omit<WaitOf, "log">,
  unsures: Unsure,
  now: number = Date.now(),
): { line: string; mail: string | null } {
  const maybe = [...unsures.own.values(), ...unsures.box.values()];
  return {
    line: `messages: this wait was ended by ${signal} at ${new Date(now).toISOString()} (pid ${process.pid}, parent pid ${process.ppid}, session ${session || "none"}): start it again (${again})`,
    mail: maybe.length ? formatMessages(maybe, now, readConsoleKey()) : null,
  };
}

/**
 * From here on a signal of WAIT_SIGNALS ends this process with lastWords and its usual code,
 * the line kept in the session's log too, when it has one. Node runs the handler
 * between turns and a batch is stamped and printed in one, so none is cut between the two.
 */
export function endOnSignal(wait: WaitOf, unsures: Unsure) {
  for (const [signal, code] of Object.entries(WAIT_SIGNALS))
    process.once(signal, () => {
      const { line, mail } = lastWords(signal, wait, unsures);
      if (mail) console.log(mail);
      console.error(line);
      try {
        if (wait.session && existsSync(wait.log)) appendFileSync(wait.log, `${line}\n`);
      } catch (e) {
        console.error(`messages: that line isn't in ${wait.log}: ${lineOf(e)}`);
      }
      process.exit(code);
    });
}

/**
 * The orphan test of a wait (RISA-3407): whether this process's parent has changed since the
 * call, so the shell that ran it is gone (a session's background task stopped while its node
 * child ran on, reparented to init) and nothing reads what it prints. Always true when its
 * parent is already pid 1: it was started detached (`&` in a subshell), so no session wakes on
 * it (RISA-3743). Null with no parent pid to see (0: a container's exec). PPID reads the
 * parent's pid now (tests).
 */
export function orphanTest(ppid: () => number = () => process.ppid): (() => boolean) | null {
  const first = ppid();
  if (first < 1) return null;
  return () => first === 1 || ppid() !== first;
}
