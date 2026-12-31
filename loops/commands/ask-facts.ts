// The facts attention is handed for its asks (loops/attention/PAGE.md): the sessions and who waits on
// what, who takes an ask before the user, the registry's rows, and what the tidy retires a report on. Each is optional: a missing folder,
// backlog or ps gives none.
import { COORDINATOR_MIN, IDLE_MIN, RELAY_MIN, TENDER_MIN } from "../attention/door.ts";
import type { Ask, AskFacts, Live, RelayFacts, Windows } from "../attention/door.ts";
import { loadConfig } from "../config/config.ts";
import { CAPTAIN_SESSION, HOLDERS, factsPaths, sessionFacts, whoIsLive } from "../sessions/door.ts";
import type { Seat, SessionFacts } from "../sessions/door.ts";
import { isSessionName } from "../shared/session-name.ts";
import { minutesIn } from "../shared/minutes.ts";
import { hubCallFor, sharedChatLive, typedAt } from "./main-chat-live.ts";
import { sharedIn, sharedOf } from "./shared-facts.ts";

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

/**
 * When the user last typed to the main chat that the project of MAIN shares, by CALL to the hub, as that chat may run
 * on another machine; undefined for a project with a chat of its own, whose records say it (relayFactsOf). Null: that
 * chat isn't live, or its release tells no time, so the user counts as not typing. CONFIG: MAIN's, where it was read before. Throws when it can't be read.
 */
export async function sharedPromptAt(
  main: string,
  {
    env,
    config,
    call,
  }: { env?: Env; config?: Parameters<typeof sharedIn>[0]; call: (op: string, args?: any) => any },
): Promise<string | null | undefined> {
  const shared = config ? sharedIn(config, main, env) : sharedOf(main, env);
  return shared.on ? typedAt(shared.main, await call("facts.list", { kind: "presence" })) : undefined;
}

/** relayFactsOf every session beside DIR, with the registry's rows. */
export async function relayFacts(dir: string): Promise<RelayFacts> {
  const facts = sessionsBeside(dir);
  const live = whoIsLive(facts.seats);
  const { rows } = await gatherFacts(dir, facts);
  let promptAt: string | null | undefined;
  try {
    promptAt = await sharedPromptAt(factsPaths(dir).main, { call: hubCallFor() });
  } catch (e) {
    // The list is worth more than this mark: a console claims each push, and rings none the hub can't give it.
    console.error(
      `when the user last wrote to the shared backlog chat can't be read, so they count as away: ${e instanceof Error ? e.message : String(e)}`,
    );
    promptAt = null;
  }
  // The prompt last: the user may type while the rows are read.
  return { ...relayFactsOf(facts, live), ...(promptAt === undefined ? {} : { promptAt }), rows };
}

/**
 * Whether a go-between takes the asks: live by its record, its wait on them running or between two (the next one tells
 * it of each filed meanwhile). In a project that shares the main
 * backlog chat it is that chat, by its presence on the hub.
 */
export function goBetweenAttending(dir: string, facts?: SessionFacts): boolean {
  return sharedChatLive(dir) ?? attendingHere(facts ?? sessionsBeside(dir, [CAPTAIN_SESSION]));
}

/** `asks --go-between`'s word: `away` is a shared chat that isn't live, where an asker files its question. */
export function goBetweenWord(dir: string): "live" | "none" | "away" {
  const shared = sharedChatLive(dir);
  if (shared !== null) return shared ? "live" : "away";
  return attendingHere(sessionsBeside(dir, [CAPTAIN_SESSION])) ? "live" : "none";
}

/** Whether this checkout's own backlog session is live, by its record in FACTS. */
function attendingHere(facts: SessionFacts): boolean {
  return whoIsLive(facts.seats.filter((s) => s.name === CAPTAIN_SESSION)).goBetween;
}
