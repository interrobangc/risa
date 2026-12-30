// A topic's card brought to the session that accepts cards while away mode is on (RISA-5788): every open card as
// it is turned on, whether the backlog session relayed it or not, and each new one as it is filed. The card goes
// in full, over more than one message where it is long, with the command that accepts it.
import type { Ask } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { MAX_TEXT } from "../messaging/door.ts";
import { CARD_BUILDS } from "../planning/door.ts";
import type { ProjectSession } from "../sessions/door.ts";

/** Sends one message to TO, answering what to know of it (it waits for the hub, or nothing wakes TO), or null; throws when it can't be sent. */
export type SendTo = (to: ProjectSession, text: string) => string | null;

/** The command by which TO answers PROJECT's card ID with ANSWER. */
const answerWith = (to: ProjectSession, project: string, id: string, answer: string) =>
  `\`${toolCmd.prd} ${to.project === project ? "answer" : `fleet answer ${project}`} ${id} "${answer}"\``;

/** TEXT in pieces of at most ROOM characters, cut at a line's end where there is one. */
function pieces(text: string, room: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > room) {
    const at = rest.lastIndexOf("\n", room);
    let cut = at > 0 ? at : room;
    // Never half a character.
    if (at <= 0 && /[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    out.push(rest.slice(0, cut));
    rest = rest.slice(at > 0 ? cut + 1 : cut);
  }
  return [...out, rest];
}

/** The messages that bring PROJECT's card ASK to TO. */
export function cardMessages(ask: Pick<Ask, "id" | "topic" | "text">, project: string, to: ProjectSession) {
  const accept = CARD_BUILDS.map((b) => answerWith(to, project, ask.id, b)).join(" or ");
  const head = `Away mode: you accept cards for the user. ${project}'s card ${ask.id} (${ask.topic.slice(0, 80)}) is below. Read it whole; to accept it, run ${accept}. Anything else, a steer or a stop, waits for the user: leave the card, as you do when it needs what always waits for them (a release, going live, money, data, a hold).`;
  const room = MAX_TEXT - head.length - 40;
  if (room < 100) throw new Error("its message has no room for the card");
  const parts = pieces(ask.text, room);
  return parts.map((part, i) =>
    i === 0
      ? `${head}${parts.length > 1 ? ` (1 of ${parts.length})` : ""}\n\n${part}`
      : `${project}'s card ${ask.id} (${i + 1} of ${parts.length})\n\n${part}`,
  );
}

/** Sends ASK, PROJECT's card, to TO: what to know of it in words (it failed, or is late), or null. A card not sent waits for the user. */
export function mailCard(ask: Ask, project: string, to: ProjectSession, send: SendTo): string | null {
  try {
    const said = cardMessages(ask, project, to).map((text) => send(to, text));
    const late = said.find((s) => s !== null);
    return late ? `${project}'s card ${ask.id} may reach ${to.project}/${to.session} late: ${late}` : null;
  } catch (e) {
    return `${project}'s card ${ask.id} couldn't be sent to ${to.project}/${to.session} (${e instanceof Error ? e.message : String(e)}): it waits for the user`;
  }
}

/** The real send, from MAIN's checkout as session FROM (null: the user's own terminal). Loaded on a call: no other filing sends a message. */
export async function senderFrom(main: string, from: string | null, env: NodeJS.ProcessEnv): Promise<SendTo> {
  const { sendResult } = await import("./message-send.ts");
  return (to, text) => {
    // Resolved, so that a session which sits idle, and mail doesn't wake, is said (RISA-5824).
    const r = sendResult({
      ...{ main, project: to.project, to: to.session, text, session: from, env },
      resolve: true,
    });
    return r.warning ?? (r.queued ? r.line : null);
  };
}
