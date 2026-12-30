// The session records as the tick's facts have them (cut from facts.ts, RISA-5129): what each says of its
// session's life, and what the pick is told of it.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { onOwnAccount } from "../providers/door.ts";
import type { PickSession } from "../scheduling/door.ts";
import {
  goesOn,
  idleEndOf,
  liveState,
  pendingPid,
  readRecords,
  recordChangedAt,
  readRecordStrict,
  savedFacts,
  startingNames,
  startsAfresh,
} from "../sessions/door.ts";

/** Every session record of the folder DIR, with whether its session is live, starting or unknown. */
export function recordsNow(dir: string) {
  // readRecords drops the unreadable (null) ones.
  const found = readRecords(dir) as { name: string; record: Record<string, any> }[];
  return found.map(({ name, record }) => {
    // When it went rotating: the record's own time if it has one, else the file's mtime (the
    // last write is rotate-into.sh's marking), so an old marking reads as old, never as just now.
    let rotatingAt: string | number | null = record.rotating
      ? ((record as { rotatingAt?: string }).rotatingAt ?? null)
      : null;
    if (record.rotating && rotatingAt === null)
      try {
        rotatingAt = recordChangedAt(dir, name);
      } catch (e) {
        // fallback: the record went since its read
        if ((e as NodeJS.ErrnoException).code !== "ENOENT")
          console.error(`warning: facts: stat of ${name}'s record failed: ${(e as Error).message}`);
      }
    // A headless session the daemon moved to a new pid reads live (RISA-3340); a failed
    // ps or daemon read is unknown, never a death.
    const probed = liveState(record);
    const live = probed.state === "live";
    // A session.sh still starting it (its start claim, RISA-1961): live to the pick and the
    // keep-alive, so neither opens a second one while its wrapper is slow to reach claude.
    return {
      name,
      record,
      live,
      unknown: probed.state === "unknown",
      starting: !live && pendingPid(dir, name) !== null,
      rotatingAt,
    };
  });
}

/**
 * Whether R's session of MAIN's repo, dead, gets a new conversation when it is opened again, as the opener judges it.
 * Only an orchestrator's or a planner's is looked for: no other kind is judged by its program.
 */
function opensAfresh({ name, record, live, starting }: ReturnType<typeof recordsNow>[number], main: string) {
  if (live || starting) return false;
  const { kind } = record;
  if (kind !== "prd" && kind !== "plan") return startsAfresh(record);
  const dir = join(main, ".loops", kind === "plan" ? name : String(record.topic ?? name));
  try {
    return !goesOn(record, () => savedFacts(record, { kind, dir, main }));
  } catch (e) {
    // fallback: it stays on its record's program; the opener meets the same fault and says it
    console.error(`warning: facts: ${name}'s saved conversation didn't read: ${(e as Error).message}`);
    return false;
  }
}

/**
 * The orchestrators' and planners' records in DIR that are there and can't be read, by name, KNOWN's left out: whether
 * their sessions run isn't known, and with no word of them each would read as a worktree with no session (RISA-6161).
 * The keep-alive looks for its own kinds' itself.
 */
function unreadNames(dir: string, known: Set<string>): string[] {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch (e) {
    // fallback: no sessions folder yet, no records
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`warning: facts: listing the session records failed: ${(e as Error).message}`);
    return [];
  }
  return files
    .filter((f) => /^(prd|plan)-.*\.json$/.test(f))
    .map((f) => f.slice(0, -".json".length))
    .filter((name) => {
      if (known.has(name)) return false;
      try {
        // One written since RECORDS were read is a session all the same, and this tick can't say which.
        return readRecordStrict(dir, name) !== null || recordChangedAt(dir, name) > 0;
      } catch (e) {
        // fallback: gone since the listing, no record; any other fault is one that can't be read
        return (e as NodeJS.ErrnoException).code !== "ENOENT";
      }
    });
}

/** What the pick is told of RECORDS, of MAIN's repo, and of the sessions still starting. PSFAILED: `ps` couldn't be run. */
export const sessionFacts = (
  dir: string,
  records: ReturnType<typeof recordsNow>,
  psFailed: boolean,
  main: string,
): PickSession[] => {
  const known = new Set(records.map((r) => r.name));
  const starting = startingNames(dir, known);
  const unread = unreadNames(dir, new Set([...known, ...starting]));
  return [
    ...records.map((r) => ({
      name: r.name,
      live: r.live || r.starting,
      ...(r.starting ? { starting: true } : {}),
      managed: r.record.managed === true,
      rotating: r.record.rotating === true,
      rotatingAt: r.rotatingAt,
      // One sure to start afresh may start on another program than its record's: its topic's says which (ownTopics).
      ...(opensAfresh(r, main) ? {} : { own: onOwnAccount(r.record.cli)?.id ?? null }),
      ...(r.record.bye ? { bye: r.record.bye } : {}),
      ...(r.record.removing ? { removing: r.record.removing } : {}),
      ...(r.record.lander ? { lander: String(r.record.lander) } : {}),
      ...(selfEndedOf(r.record)
        ? { selfEnded: String(r.record.selfEnded), ...selfEndItemsOf(r.record) }
        : {}),
      ...(idleEndOf(r.record) ? { idleEnd: idleEndOf(r.record) } : {}),
      ...(psFailed || r.unknown ? { unknown: true } : {}),
    })),
    // A name whose first session.sh is still starting: a start claim, no record yet (RISA-1961).
    ...starting.map((name) => ({
      name,
      live: true,
      starting: true,
      managed: false,
      rotating: false,
      rotatingAt: null,
    })),
    ...unread.map((name) => ({ name, live: false, unknown: true, unread: true })),
  ] as PickSession[];
};

/**
 * Whether RECORD's session ended itself since its last start (end-session.sh's selfEnded,
 * RISA-3188): a mark older than its start is a session.sh from before the mark was cleared.
 */
export function selfEndedOf(record: { selfEnded?: unknown; started?: unknown }) {
  if (typeof record.selfEnded !== "string") return false;
  const ended = Date.parse(record.selfEnded);
  const started = typeof record.started === "string" ? Date.parse(record.started) : NaN;
  return Number.isNaN(ended) || Number.isNaN(started) || ended >= started;
}

/**
 * The waiting ids RECORD's self-end recorded (end-session.sh's selfEndItems, a JSON array,
 * RISA-3324), as a session fact; none (an older release's mark): no field; unreadable: no field,
 * with a warning on stderr.
 */
export function selfEndItemsOf(record: { selfEndItems?: unknown }): { selfEndItems?: string[] } {
  if (typeof record.selfEndItems !== "string") return {};
  let ids: unknown;
  try {
    ids = JSON.parse(record.selfEndItems);
  } catch (e) {
    console.error(`warning: unreadable selfEndItems ${record.selfEndItems}: ${(e as Error).message}`);
    return {};
  }
  return Array.isArray(ids) && ids.every((id) => typeof id === "string") ? { selfEndItems: ids } : {};
}
