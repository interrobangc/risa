// Whether an open session is interactive, changed on the user's word (RISA-5749): `session mark <session>
// --interactive | --unmark`, kept in its record and so by every hand-over (rotate-into.sh). And what the main
// backlog session is told when a session from before there were marks hands over and comes out unmarked: it
// talked to the user until then, and stops.
import { toolCmd } from "../config/config.ts";
import { callerIdentity } from "./caller-identity.ts";
import { CAPTAIN_SESSION, userFacing } from "./captain.ts";
import { COORDINATOR } from "./coordinator-live.ts";
import { isLead } from "./lead-name.ts";
import { hasHub, sendWithin } from "./hand-over.ts";
import type { Send } from "./hand-over.ts";
import { recordLive, rotatingNow } from "./liveness.ts";
import { readRecord, sessionsDirOf, writeRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { RequestError } from "./request-error.ts";

/** Files a report in the name of SESSION, which the main backlog session relays. */
export type Report = (session: string, text: string) => void | Promise<void>;

type Given = { main: string; env: NodeJS.ProcessEnv; send: () => Send | Promise<Send> };

const USAGE = () => `usage: ${toolCmd.prd} session mark <session> --interactive | --unmark`;

/** Why the session NAME, whose record is RECORD, has no mark to change, or null. */
function noMark(name: string, record: SessionRecord | null): string | null {
  if (!record) return `no session ${name} has a record here`;
  if (name === CAPTAIN_SESSION) return "the main backlog session always talks to the user";
  if (record.role === "task") return `${name} is a task, which never talks to the user`;
  if (isLead(record))
    return `${name} is a lead, which reaches the user through the backlog session, and answers them in its chat`;
  return record.kind === "backlog"
    ? null
    : `only a researcher or an extra backlog session is marked, not ${name} (${record.kind ?? "of no kind"})`;
}

const told = (interactive: boolean) =>
  interactive
    ? "You are interactive from now on, on the user's word: you talk to them yourself, and your own questions go to them directly (the skill risa:asking says how), no longer through the main backlog session. Your hand-overs keep it."
    : "You are no longer interactive, on the user's word: your questions and findings go to the main backlog session, which brings them to the user. Your hand-overs keep it.";

/** `session mark`: the mark in the record, and the session told of it when it is live. */
export async function markSession(args: string[], { main, env, send }: Given): Promise<void> {
  const [name, flag, ...more] = args;
  if (!name || name.startsWith("-") || more.length || !["--interactive", "--unmark"].includes(flag ?? ""))
    throw new RequestError(USAGE());
  const interactive = flag === "--interactive";
  const caller = callerIdentity(main, env);
  if (caller && caller !== COORDINATOR && caller !== CAPTAIN_SESSION)
    throw new RequestError(
      `only the main backlog session or the coordinator marks a session, on the user's word, or the user from their own terminal, not ${caller}`,
    );
  const dir = env.RISA_SESSIONS_DIR || sessionsDirOf(main);
  const record = readRecord(dir, name);
  const none = noMark(name, record);
  if (none) throw new RequestError(none);
  // An ended one opens again by a request, which says the mark.
  if (!recordLive(record)) throw new RequestError(`${name} isn't live: only an open session is marked`);
  // A hand-over reads the mark once it has said it is rotating, and its start states the one it read: from then
  // on a mark is refused, by the record as it is at the write.
  const open = (now: SessionRecord | null) => !!now && !now.ended && !rotatingNow(dir, name, now);
  const refused = () =>
    new RequestError(
      `${name} is handing over, or has ended or started anew just now: nothing was marked; run it again once it is up`,
    );
  if (!open(record)) throw refused();
  const words = interactive ? "interactive: it talks to the user itself" : "not interactive";
  if (record!.interactive === interactive) return console.log(`${name} is already ${words}`);
  if (!writeRecord(dir, name, { interactive }, { ifPid: record!.pid, when: open })) throw refused();
  console.log(`${name} is now ${words}. Its hand-overs keep it.`);
  try {
    console.log(sendWithin({ main, env, session: caller, to: name }, told(interactive), await send()));
  } catch (e) {
    const why = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");
    console.error(`${name} wasn't told, so tell it yourself (it learns it at its next hand-over): ${why}`);
  }
}

/**
 * `session unmarked <session>`, rotate-into.sh's own: the main backlog session is told NAME came out unmarked, by
 * a message, or with no hub by a REPORT, which it relays.
 */
export async function tellUnmarked(
  [name = ""]: string[],
  { main, env, send, report }: Given & { report: Report },
): Promise<void> {
  const record = readRecord(env.RISA_SESSIONS_DIR || sessionsDirOf(main), name);
  if (!record || userFacing({ ...record, name })) return;
  const text = `${toolCmd.prd} session mark ${name} --interactive, on the user's word: it no longer talks to them itself. If they talk to it, ask them. It was opened before sessions were marked, and came out of its hand-over just now unmarked: its questions and findings now come through you.`;
  console.log(text);
  if (!hasHub(env)) return report(name, text);
  console.log(sendWithin({ main, env, session: name, to: CAPTAIN_SESSION }, text, await send()));
}
