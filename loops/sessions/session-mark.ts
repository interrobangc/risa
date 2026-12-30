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
import { liveState, rotatingNow } from "./liveness.ts";
import { readRecord, sessionsDirOf, writeRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { RequestError } from "./request-error.ts";

/** Files a report in the name of SESSION, once under the key ONCE, which the main backlog session relays. */
export type Report = (session: string, text: string, once: string) => void | Promise<void>;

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

/**
 * `session mark`: the mark in the record, and the session told of it. The record says it is untold (`markUntold`) from
 * the mark's own write until the message went, so the same command run again sends one that failed or was cut off,
 * under the same id.
 */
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
  const { state } = liveState(record);
  if (state === "dead") throw new RequestError(`${name} isn't live: only an open session is marked`);
  // A hand-over reads the mark once it has said it is rotating, and its start states the one it read: from then
  // on a mark is refused, by the record as it is at the write.
  const open = (now: SessionRecord | null) => !!now && !now.ended && !rotatingNow(dir, name, now);
  const refused = () =>
    new RequestError(
      `${name} is handing over, or has ended, started anew or been marked by another just now: nothing was marked; run it again once it is up`,
    );
  // One rotating past its grace is open only where its process is seen: its hand-over may have ended it.
  if (!open(record) || (record!.rotating && state !== "live")) throw refused();
  const words = interactive ? "interactive: it talks to the user itself" : "not interactive";
  const marked = record!.interactive === interactive;
  if (marked && !record!.markUntold) return console.log(`${name} is already ${words}`);
  // As it was read: another's mark since has a message of its own.
  const unchanged = (now: SessionRecord | null) =>
    open(now) && now?.interactive === record!.interactive && now?.markUntold === record!.markUntold;
  const markUntold = (marked && record!.markUntold) || new Date().toISOString();
  if (
    !marked &&
    !writeRecord(
      dir,
      name,
      { interactive, markUntold, cameUnmarked: undefined },
      { ifPid: record!.pid, when: unchanged },
    )
  )
    throw refused();
  console.log(
    marked
      ? `${name} is already ${words}, and wasn't told: telling it`
      : `${name} is now ${words}. Its hand-overs keep it.`,
  );
  try {
    const storeId = `session-mark-${name}-${Date.parse(markUntold)}`;
    const to = { main, env, session: caller, to: name, storeId };
    console.log(sendWithin(to, told(interactive), await send()));
  } catch (e) {
    console.error(
      `${name} wasn't told: run this again to tell it (it learns it at its next hand-over): ${lineOf(e)}`,
    );
    return;
  }
  forget(dir, name, "markUntold", markUntold);
}

const lineOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");

/** Takes FIELD off NAME's record while it is still VALUE: what it says is untold has been told. */
function forget(dir: string, name: string, field: "markUntold" | "cameUnmarked", value: unknown): void {
  try {
    writeRecord(dir, name, { [field]: undefined }, { when: (now) => now?.[field] === value });
  } catch (e) {
    // fallback: it stays as untold, and a repeat sends the same message again, under the same id
    console.error(`${name}'s record still says ${field}, though it was told: ${lineOf(e)}`);
  }
}

/**
 * `session unmarked <session>`, rotate-into.sh's own: the main backlog session is told NAME came out unmarked, by
 * a message, or with no hub by a REPORT, which it relays. Only for one whose hand-over says so in its record
 * (`cameUnmarked`), and once: a telling that failed leaves it there, for the same command again.
 */
export async function tellUnmarked(
  [name = ""]: string[],
  { main, env, send, report }: Given & { report: Report },
): Promise<void> {
  const dir = env.RISA_SESSIONS_DIR || sessionsDirOf(main);
  const record = readRecord(dir, name);
  // Marked since: there is nothing to tell.
  if (record && userFacing({ ...record, name })) return;
  if (!record?.cameUnmarked)
    throw new RequestError(
      `no hand-over left ${name || "a session"} unmarked with nobody told: nothing was sent`,
    );
  const text = `${toolCmd.prd} session mark ${name} --interactive, on the user's word: it no longer talks to them itself. If they talk to it, ask them. It was opened before sessions were marked, and came out of its hand-over just now unmarked: its questions and findings now come through you.`;
  console.log(text);
  // The hand-over's own time: the same through a resume, and by either way.
  const storeId = `session-unmarked-${name}-${Date.parse(record.cameUnmarked)}`;
  if (!hasHub(env)) await report(name, text, storeId);
  else {
    const to = { main, env, session: name, to: CAPTAIN_SESSION, storeId };
    console.log(sendWithin(to, text, await send()));
  }
  forget(dir, name, "cameUnmarked", record.cameUnmarked);
}
