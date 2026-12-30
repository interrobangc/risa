// A name for the main backlog session (B-733): its display name, the
// Remote Control name and the tab title, drawn at random for each
// new session (a start, a rotation or hand-off, a keep-alive reopen), never the
// same as the last one. Display name only: the session record stays
// `backlog`, so every lookup by name still finds it; the record's `remote`
// field (session.sh writes it at start) is the last captain the next draw reads.
// extra backlog sessions, inbox and every other role keep their names.
// The pool is the flavor pack's backlog pool (roles/persona.ts, RISA-914): admirals
// under starfleet, the bare `backlog` under none. CAPTAINS, the pool before the
// packs, stays for the matchers that recognise sessions named before them.
//
// Names held on the machine (RISA-1063): a draw skips the names every other live
// session on the machine wears (machineHeld: the live records of each repo the
// machine config lists), so two projects' sessions don't share one. The admiral
// comes from the pool minus those; any other role's persona (machinePersona) starts
// at its hash and steps to the next free entry, keeping a stepped one in its own
// record's `persona` so it stays while the session that held its hashed one ends.
// A starting session's first record already carries it (keptPersona, RISA-1064):
// session.sh draws the persona for its display name before that record exists.
// With every name held, the draw is today's. No machine config: nothing is held.
//
// CLI: node captain.ts next   a new captain for the main backlog session,
//                              unlike its record's remote (RISA_SESSIONS_DIR)
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import {
  DEFAULT_FLAVOR,
  FLAVORS,
  describe,
  drawAdmiral,
  flavorOf,
  isRole,
  personaFor,
  personaNamed,
  roleOfSession,
  sessionPersona,
  topicOfName,
} from "../roles/door.ts";
import type { Persona } from "../roles/door.ts";
import { loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import type { SessionRecord } from "./record.ts";
import { LEAD_ROLE } from "./lead-name.ts";
import { defaultDir, readRecord, readRecords, readUnended, writeRecord } from "./record.ts";
import { passProbe, readAhead, recordLive } from "./liveness.ts";

/** The pool before the flavor packs, in no order that matters. */
export const CAPTAINS = Object.freeze([
  "Archer",
  "April",
  "Pike",
  "Kirk",
  "Decker",
  "Harriman",
  "Garrett",
  "Picard",
  "Shelby",
  "Riker",
]);

/** The one session that gets a captain: the main backlog session's record name. */
export const CAPTAIN_SESSION = "backlog";

/** What says whether a session talks to the user: its name and kind, and its record's role, starter (a hotfix's) and mark. */
export type Talker = {
  name: string;
  kind?: string | null;
  role?: string | null;
  by?: string | null;
  interactive?: boolean | null;
};

/** Whether NAME, KIND is the main backlog session (its record name and kind). */
export const isMainBacklog = ({ name, kind }: Talker) => name === CAPTAIN_SESSION && kind === "backlog";

/**
 * Whether the session is interactive: one that talks to the user itself, where any other reaches them through the
 * main backlog session. The one answer, asked by the persona, the prompts, `status` and the hub: the main
 * backlog session is, and the rest is agent roles' word (a lead is, a hotfix by its starter, a researcher or an extra
 * backlog session by its mark).
 */
export const userFacing = (session: Talker): boolean => {
  if (isMainBacklog(session)) return true;
  const { kind, role, by, interactive } = session;
  const name = roleOfSession(kind ?? "", role);
  return isRole(name) && describe(name, { when: "open", by, interactive }).attended;
};

/**
 * Whether the session goes by a person's name: an interactive one does, but for an extra backlog session from
 * before there were marks, which has none, and a lead, which the user finds by its area.
 */
export const wearsPersona = (session: Talker): boolean =>
  userFacing(session) &&
  session.role !== LEAD_ROLE &&
  (session.kind !== "backlog" ||
    isMainBacklog(session) ||
    session.role === "researcher" ||
    session.interactive === true);

/** The flavor role whose persona the session wears: a researcher's is its role's, any other's its kind's. */
export const personaRole = ({ kind, role }: Pick<Talker, "kind" | "role">) =>
  kind === "backlog" && role === "researcher" ? "researcher" : (kind ?? "");

/** Whether NAME is the main backlog session's, given to it: an extra one's (`backlog-<name>`) is drawn, as any role's. */
const isGiven = (role: string, name: string) => role === "backlog" && !topicOfName(name, "backlog");

/** The machine's flavor; a machine config that doesn't load reads as the default. */
export function machineFlavor(): string {
  try {
    return flavorOf(loadMachineConfig());
  } catch {
    return DEFAULT_FLAVOR;
  }
}

/** Whether NAME is one the main backlog session has gone by: a backlog name of any pack, or a captain from before the packs. */
export const isCaptain = (name: unknown): name is string =>
  typeof name === "string" &&
  (CAPTAINS.includes(name) || FLAVORS.some((f) => personaNamed("backlog", name, f)));

/** The machine config, or null when there is none or it doesn't load. */
function machineOrNull(): Machine | null {
  try {
    return loadMachineConfig();
  } catch (e) {
    console.error(`captain: the machine config didn't load: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** A path with its symlinks resolved, when it exists. */
const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * The name the session NAME, whose record is RECORD, wears: none for one that wears none
 * (wearsPersona), the main backlog's admiral (its Remote Control name), else its kept
 * `persona`, else its role's hashed one; null for none.
 */
export function wornBy(name: string, record: SessionRecord, flavor: string = DEFAULT_FLAVOR): string | null {
  const session = { ...record, name };
  if (!wearsPersona(session)) return null;
  if (isMainBacklog(session)) return isCaptain(record.remote) ? record.remote : null;
  if (typeof record.persona === "string" && record.persona) return record.persona;
  return personaFor(personaRole(session), name, flavor)?.name ?? null;
}

/** A session: its records' folder and its name. */
type Self = { dir: string; name: string };

/** The names worn on the machine, read once for a listing's many labels (RISA-5323). */
export type Worn = {
  /** The records they are judged from. */
  records: readonly { record: SessionRecord }[];
  /** The one ps over their pids and OWN's, for a caller that judges its own too. */
  probe: () => ReturnType<typeof passProbe>;
  /** The names held by all but SELF. */
  but: (self: Self | null) => string[];
  /** SELF, when live, wears PERSONA from now on. */
  wears: (self: Self, persona: string) => void;
};

/**
 * The names the live sessions of every repo the machine config lists wear (wornBy). No machine config:
 * none. The records are read now, so a caller that then judges its own shares one read of their
 * program's service with them; who is live is judged at the first question.
 * FACTS: MACHINE (default: the machine config's), LIVE (default: the record's pid is its process),
 * OWN, a records' folder the caller has read already, READ, how the others are (a listing's: readUnended)
 */
export function wornNow({
  machine = machineOrNull(),
  live,
  flavor = machineFlavor(),
  own,
  read = readRecords,
}: {
  machine?: Machine | null;
  live?: (record: SessionRecord) => boolean;
  flavor?: string;
  own?: { dir: string; records: { name: string; record: SessionRecord }[] };
  read?: (dir: string) => ReturnType<typeof readUnended>;
} = {}): Worn {
  const ownDir = own && real(own.dir);
  const dirs = new Set(
    (machine?.repos ?? []).map((repo: { path: string }) => real(join(repo.path, ".loops", ".sessions"))),
  );
  const rows = [...dirs].flatMap((dir) =>
    (own && dir === ownDir ? own.records : read(dir))
      .filter(({ record }) => record?.pid && !record.ended)
      .map(({ name, record }) => ({ dir, name, record })),
  );
  let probed: ReturnType<typeof passProbe> | undefined;
  const probe = () => (probed ??= passProbe([...rows, ...(own?.records ?? [])]));
  const judge = () => {
    if (!rows.length) return [];
    return rows
      .filter(({ record }) => (live ? live(record) : recordLive(record, { probe: probe() })))
      .map(({ dir, name, record }) => ({ dir, name, persona: wornBy(name, record, flavor) }));
  };
  let judged: ReturnType<typeof judge> | undefined;
  const worn = () => (judged ??= judge());
  const is = (self: Self | null) => {
    const dir = self ? real(self.dir) : null;
    return (w: Self) => w.dir === dir && w.name === self?.name;
  };
  return {
    records: rows,
    probe,
    but: (self) => {
      const mine = is(self);
      return [...new Set(worn().flatMap((w) => (w.persona && !mine(w) ? [w.persona] : [])))];
    },
    wears: (self, persona) => {
      for (const w of worn().filter(is(self))) w.persona = persona;
    },
  };
}

/** What a listing of a folder's sessions reads first: its un-ended records, and the names worn unless none are asked for. */
export type Listing = { records: { name: string; record: SessionRecord }[]; worn?: Worn };

/** SESSIONS' listing. Read before any is judged live: all then share one read of the sessions' service (RISA-5323). KEEP: readUnended's. */
export function listingOf(sessions: string, flavor: string, keep = true): Listing {
  const read = (dir: string) => readUnended(dir, { keep });
  const records = read(sessions);
  return {
    records,
    worn: flavor === "none" ? undefined : wornNow({ flavor, own: { dir: sessions, records }, read }),
  };
}

/**
 * listingOf, with what the judging asks of the services read already (readAhead). For SESSION alone, only
 * its own is: the others are asked about only once its label turns out to need the names they wear.
 */
export async function listingAhead(
  sessions: string,
  flavor: string = machineFlavor(),
  session: string | null = null,
): Promise<Listing> {
  const listing = listingOf(sessions, flavor);
  const { records, worn } = listing;
  if (session !== null) await readAhead(records.filter((r) => r.name === session));
  else if (records.length) await readAhead([...records, ...(worn?.records ?? [])]);
  return listing;
}

/** The names worn on the machine now (wornNow, by its FACTS), but SELF's. */
export const machineHeld = ({
  self = null,
  ...facts
}: { self?: Self | null } & Parameters<typeof wornNow>[0] = {}): string[] => wornNow(facts).but(self);

/** The calling session's records' folder (RISA_SESSIONS_DIR, else RISA_MAIN's), or null. */
const ownSessions = (): string | null =>
  process.env.RISA_SESSIONS_DIR ||
  (process.env.RISA_MAIN ? join(process.env.RISA_MAIN, ".loops", ".sessions") : null);

/**
 * The persona of the ROLE session NAME on this machine: the main backlog's is its given
 * admiral (sessionPersona); any other's, an extra backlog session's too, is the one its record keeps while no
 * other live session holds it, else the hashed one stepped past the names held
 * (machineHeld). A stepped persona is kept in the session's own record (when it has
 * one), so it stays the same for the session's life; one back on the hash clears it.
 * FACTS: SESSIONS, this session's records' folder (default: RISA_SESSIONS_DIR, else RISA_MAIN's);
 * WORN, the names worn, read already
 */
export function machinePersona(
  role: string,
  name: string,
  flavor: string = machineFlavor(),
  facts: {
    sessions?: string | null;
    machine?: Machine | null;
    live?: (record: SessionRecord) => boolean;
    worn?: Worn;
  } = {},
): Persona | null {
  if (isGiven(role, name)) return sessionPersona(role, name, flavor);
  // A role the flavor names no one for: none, whoever is live.
  if (!personaFor(role, name, flavor)) return null;
  const sessions = facts.sessions === undefined ? ownSessions() : facts.sessions;
  const self = sessions ? { dir: sessions, name } : null;
  const worn = facts.worn ?? wornNow({ machine: facts.machine, live: facts.live, flavor });
  const held = worn.but(self);
  if (!held.length && !sessions) return personaFor(role, name, flavor);
  let record: SessionRecord | null;
  try {
    record = sessions ? readRecord(sessions, name) : null;
  } catch {
    // fallback: not a session name readRecord takes
    record = null;
  }
  const kept = typeof record?.persona === "string" ? record.persona : null;
  const p =
    (kept && !held.includes(kept) ? personaNamed(role, kept, flavor) : null) ??
    personaFor(role, name, flavor, held);
  if (!p) return null;
  if (self) worn.wears(self, p.name);
  const keep = keptPersona(role, name, p, flavor);
  if (record && sessions && keep !== (kept ?? undefined)) {
    try {
      writeRecord(sessions, name, { persona: keep });
    } catch (e) {
      // The persona still stands for this call.
      console.error(`captain: ${name}'s persona didn't save: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return p;
}

/**
 * The persona the ROLE session NAME's record keeps when it wears P: P's name when
 * that is a name off its hash in the role's pool, else undefined (the hash needs
 * no keeping; the main backlog's admiral lives in its remote). session.sh writes it into
 * a starting session's first record (session-names.ts start, RISA-1064), so the
 * other sessions' draws (machineHeld) read the stepped one from the start.
 */
export function keptPersona(
  role: string,
  name: string,
  p: Persona | null | undefined,
  flavor: string = machineFlavor(),
): string | undefined {
  if (isGiven(role, name) || !p?.name) return undefined;
  if (p.name === personaFor(role, name, flavor)?.name) return undefined;
  return personaNamed(role, p.name, flavor)?.name;
}

/**
 * A name from FLAVOR's backlog pool, never LAST, nor one of HELD while one is free
 * (drawAdmiral): an admiral, or `backlog` under none. RANDOM is a source of numbers
 * in [0, 1) (Math.random; tests pass a fixed one, so the choice is deterministic).
 */
export function pickCaptain(
  last: string | null | undefined,
  random: () => number = Math.random,
  flavor: string = machineFlavor(),
  held: Iterable<string> = [],
) {
  return drawAdmiral(last, random, flavor, held);
}

/** The main backlog session's last name: its record's Remote Control name, when that is one it has gone by. */
export function lastCaptain(sessions: string): string | null {
  const remote = readRecord(sessions, CAPTAIN_SESSION)?.remote;
  return isCaptain(remote) ? remote : null;
}

/**
 * A new captain for the main backlog session, unlike the one its record holds and
 * the ones other live sessions on the machine wear (machineHeld).
 */
export function nextCaptain(
  sessions: string,
  random: () => number = Math.random,
  flavor: string = machineFlavor(),
) {
  const held = machineHeld({ self: { dir: sessions, name: CAPTAIN_SESSION }, flavor });
  return pickCaptain(lastCaptain(sessions), random, flavor, held);
}

if (isMain(import.meta.url)) {
  const [cmd] = process.argv.slice(2);
  if (cmd !== "next") {
    console.error("usage: captain.ts next");
    process.exit(2);
  }
  console.log(nextCaptain(process.env.RISA_SESSIONS_DIR || defaultDir()));
}
