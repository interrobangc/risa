// The message that brings a question held for the coordinator to it (attention's heldFor): the tender's
// hand-over (`asks --to-coordinator`) and the dispatcher's filing (`ask`) send it alike.
import { clock, relayFrom, shorten } from "../attention/door.ts";
import type { Ask, Windows } from "../attention/door.ts";
import { loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { MAX_TEXT, deliverLocal, ownMailbox } from "../messaging/door.ts";
import { headOf } from "../shared/is-main.mjs";

/**
 * Puts question A in the project's own mailbox (MAIN's), from SESSION, its text led by OPENING. Returns when
 * the question reaches the user by itself, as an ISO time.
 */
export async function mailCoordinator(
  main: string,
  a: Ask,
  { session, opening, windows, now }: { session: string; opening: string; windows: Windows; now: number },
): Promise<string> {
  const until = new Date(relayFrom(a, windows)).toISOString();
  const project = storeNameOf(loadConfig().config);
  deliverLocal(
    ownMailbox(main),
    {
      from: { project, machine: machineName(), session },
      to: project,
      text: questionText(a, opening, until, MAX_TEXT),
      now,
    },
    { env: process.env },
  );
  return until;
}

/**
 * OPENING, then the ask, its session and question, its options, both ways out and when it reaches the user
 * by itself (UNTIL); the question is cut so the whole fits MAX.
 */
function questionText(a: Ask, opening: string, until: string, max: number) {
  const text = (question: string) =>
    `${opening} ${a.id} (${a.topic}${a.session ? `, from ${a.session}` : ""}): ${question}` +
    (a.options.length
      ? ` Options: ${a.options.map((o: string, i: number) => `${i + 1}. ${o}`).join("; ")}.`
      : "") +
    ` Answer it with ${toolCmd.prd} answer ${a.id} "<option>" --settled, or pass it to the user with ${toolCmd.prd} asks --to-user ${a.id}.` +
    ` Left alone, it reaches the user by itself at ${clock(until)}.`;
  const room = max - text("").length;
  const full = text(shorten(a.text, Math.max(40, room)));
  // Options too long to leave the question room: the tail is cut, the opening kept.
  return full.length <= max ? full : headOf(full, max - 1) + "…";
}
