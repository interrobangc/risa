// The facts attention is handed for its asks (loops/attention/PAGE.md): the sessions and who waits on
// what, who takes an ask before the user, the registry's rows, and what the tidy retires a report on. Each is optional: a missing folder,
// backlog or ps gives none.
import { COORDINATOR_MIN, DISPATCHER_SESSIONS, IDLE_MIN, RELAY_MIN, TENDER_MIN } from "../attention/door.ts";
import type { Ask, AskFacts, Live, RelayFacts, Windows } from "../attention/door.ts";
import { loadConfig } from "../config/config.ts";
import {
  CAPTAIN_SESSION,
  HOLDERS,
  defaultDir,
  factsPaths,
  isHeadless,
  machineFlavor,
  readRecord,
  sessionFacts,
  sessionLabel,
  whoIsLive,
} from "../sessions/door.ts";
import type { Seat, SessionFacts } from "../sessions/door.ts";
import { isSessionName } from "../shared/session-name.ts";
import { minutesIn } from "../shared/minutes.ts";
import { kindOfName } from "../roles/door.ts";
import { sharedChatLive } from "./main-chat-live.ts";

/** The sessions beside the asks folder DIR (factsPaths), only NAMES when given; none when they can't be read. */
export const sessionsBeside = (dir: string, names?: string[]): SessionFacts =>
  sessionFacts(factsPaths(dir).sessionsDir, { names, orNone: true });

/** The names of the sessions that asked ASKS, each once. */
export const askersOf = (asks: Ask[]): string[] => [
  ...new Set(asks.flatMap(({ session }) => (isSessionName(session) ? [session] : []))),
];

/** The sessions that asked ASKS, no other record read: all the ranking asks about, of the thousands kept (RISA-5323). */
export const askersBeside = (dir: string, asks: Ask[]): SessionFacts => sessionsBeside(dir, askersOf(asks));

/**
 * The facts rankAsks reads, gathered from the asks folder (factsPaths): the session
 * records with their liveness, whether one waits on an ask (the process table, read only with a live
 * session) and the main checkout's registry rows.
 * Each is optional: a missing folder, backlog file or ps gives none. The registry module
 * loads lazily, so filing an ask needs no backlog/ beside loops/ (a fixture copying loops/ only).
 * HUB: the hub call for the rows, one of its own by default.
 */
export async function gatherFacts(
  dir: string,
  facts: SessionFacts = sessionsBeside(dir),
  { hub }: { hub?: (op: string, args?: any) => any } = {},
): Promise<Omit<AskFacts, "sessions"> & { sessions: Seat[] }> {
  let rows: { topic: string; after?: string[] }[] = [];
  try {
    rows = await openRows(factsPaths(dir).main, { hub });
  } catch {
    // fallback: no backlog file there (or no backlog/ beside loops/): no rows
  }
  return { sessions: facts.seats, rows, waitedOn: facts.waitsOn };
}

/**
 * MAIN's open registry rows (not done), each its topic and `after` less the archived topics
 * (backlog's openTopics: one read, on the hub one call, RISA-2985); none for a missing backlog.
 * Backlog loads lazily (see gatherFacts). MAIN is the project's main checkout.
 */
export async function openRows(
  main: string,
  { hub }: { hub?: (op: string, args?: any) => any } = {},
): Promise<{ topic: string; after?: string[] }[]> {
  const { openTopics } = await import("../../backlog/door.ts");
  return openTopics(loadConfig().config, main, { hub });
}

type Env = Record<string, string | undefined>;

/** A minutes setting of the environment (fractions allowed), else FALLBACK. */
export const minutesOf = (key: string, fallback: number, env: Env = process.env): number =>
  minutesIn(env[key], fallback);

/**
 * How long the go-between, the tender and the coordinator have a question, in minutes: RISA_ASK_RELAY_MIN,
 * RISA_TENDER_MIN and RISA_COORDINATOR_MIN.
 */
export const windowsOf = (env: Env = process.env): Required<Windows> => ({
  relayMin: minutesOf("RISA_ASK_RELAY_MIN", RELAY_MIN, env),
  tenderMin: minutesOf("RISA_TENDER_MIN", TENDER_MIN, env),
  coordinatorMin: minutesOf("RISA_COORDINATOR_MIN", COORDINATOR_MIN, env),
});

/** The times relayPlan judges by: windowsOf, and how recently the user typed to count as there (RISA_ASK_IDLE_MIN). */
export const relayTimes = (env: Env = process.env): Required<Windows> & { idleMin: number } => ({
  ...windowsOf(env),
  idleMin: minutesOf("RISA_ASK_IDLE_MIN", IDLE_MIN, env),
});

/** The sessions that take an ask before the user, no other record read. */
export const holdersBeside = (dir: string): SessionFacts => sessionsBeside(dir, HOLDERS);

/** Who is there to take an ask before the user. */
export const whoIsLiveIn = (dir: string): Live => whoIsLive(holdersBeside(dir).seats);

/** What the relay reads of the sessions FACTS: who waits on what, who takes an ask (LIVE), and when the user last typed to a live go-between, read now. */
export function relayFactsOf(
  facts: SessionFacts,
  live: Live = whoIsLive(facts.seats),
): Omit<RelayFacts, "rows"> {
  return {
    sessions: facts.seats,
    waitedOn: facts.waitsOn,
    live,
    promptAt: live.goBetween ? facts.promptOf(CAPTAIN_SESSION) : null,
  };
}

/** relayFactsOf every session beside DIR, with the registry's rows. */
export async function relayFacts(dir: string): Promise<RelayFacts> {
  const facts = sessionsBeside(dir);
  const live = whoIsLive(facts.seats);
  const { rows } = await gatherFacts(dir, facts);
  // The prompt last: the user may type while the rows are read.
  return { ...relayFactsOf(facts, live), rows };
}

/**
 * Whether a go-between attends: live by its record and, when its session's own heartbeat (its record's
 * pid, no subagent's) is known, keeping a background command that runs `asks --watch` (RISA-2218), or the
 * one wait, which runs it (`wait any`). No heartbeat under its pid (a fresh session, an earlier pid's, a
 * fixture): live by its record alone. In a project that shares the main backlog chat it is that chat, by its
 * presence on the hub.
 */
export function goBetweenAttending(dir: string, facts?: SessionFacts): boolean {
  return sharedChatLive(dir) ?? attendingHere(facts ?? sessionsBeside(dir, [CAPTAIN_SESSION]));
}

/** `asks --go-between`'s word: `away` is a shared chat that isn't live, where an asker files its question and pushes it. */
export function goBetweenWord(dir: string): "live" | "none" | "away" {
  const shared = sharedChatLive(dir);
  if (shared !== null) return shared ? "live" : "away";
  return attendingHere(sessionsBeside(dir, [CAPTAIN_SESSION])) ? "live" : "none";
}

/** Whether this checkout's own backlog session attends, by its record and heartbeat in FACTS. */
function attendingHere(facts: SessionFacts): boolean {
  if (!whoIsLive(facts.seats.filter((s) => s.name === CAPTAIN_SESSION)).goBetween) return false;
  const kept = facts.backgroundOf(CAPTAIN_SESSION);
  return !kept || kept.some((command) => /\basks --watch\b|\bwait any\b/.test(command));
}

/** NAME's record in the sessions folder DIR gives; null for no session's name or no such folder. */
function recordOf(dir: () => string, name: string): any {
  try {
    return readRecord(dir(), name);
  } catch {
    // fallback: not a session name, or no records folder: nothing known of it
    return null;
  }
}

/** Whether the asking session is headless: the record of RISA_SESSION_NAME, else SESSION, beside the asks folder DIR. */
export function askerHeadless(dir: string, session: string | null): boolean {
  const name = process.env.RISA_SESSION_NAME || session;
  return !!name && isHeadless(recordOf(() => factsPaths(dir).sessionsDir, name));
}

/** The label of session NAME, its record read in the sessions folder DIR gives, under the machine's flavor: "" under none. */
function labelOf(name: string, dir: () => string): string {
  const record = recordOf(dir, name);
  const kind = record?.kind || kindOfName(name);
  if (!kind) return "";
  const label = sessionLabel({ ...record, name, kind }, machineFlavor());
  return label ? `${label} · ` : "";
}

/**
 * The label the asking session (RISA_SESSION_NAME) puts before its push (`Captain Sisko · `): "" without
 * a session, or for the dispatcher's own asks.
 */
export function pushLabel(session: string | null): string {
  const name = process.env.RISA_SESSION_NAME;
  if (!name || DISPATCHER_SESSIONS.includes(session ?? "") || DISPATCHER_SESSIONS.includes(name)) return "";
  return labelOf(name, defaultDir);
}

/** The label of an ask's SESSION, for whoever pushes in its place, read beside the asks folder DIR. */
export const askerLabel = (dir: string, session: string | null): string =>
  !session || DISPATCHER_SESSIONS.includes(session)
    ? ""
    : labelOf(session, () => factsPaths(dir).sessionsDir);
