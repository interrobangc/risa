// The session records as the tick's facts have them (cut from facts.ts, RISA-5129): what each says of its
// session's life, and what the pick is told of it.
import { onOwnAccount } from "../providers/door.ts";
import type { PickSession } from "../scheduling/door.ts";
import {
  idleEndOf,
  liveState,
  pendingPid,
  readRecords,
  recordChangedAt,
  startingNames,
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

/** What the pick is told of RECORDS and of the sessions still starting. PSFAILED: `ps` couldn't be run. */
export const sessionFacts = (
  dir: string,
  records: ReturnType<typeof recordsNow>,
  psFailed: boolean,
): PickSession[] =>
  [
    ...records.map((r) => ({
      name: r.name,
      live: r.live || r.starting,
      managed: r.record.managed === true,
      rotating: r.record.rotating === true,
      rotatingAt: r.rotatingAt,
      own: onOwnAccount(r.record.cli)?.id ?? null,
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
    ...startingNames(dir, new Set(records.map((r) => r.name))).map((name) => ({
      name,
      live: true,
      managed: false,
      rotating: false,
      rotatingAt: null,
    })),
  ] as PickSession[];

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

/** The dead orchestrators in RECORDS that ended themselves, on a topic of ROWS that isn't standing: name, topic, when, and whether its items then were listed (RISA-5225). */
export const endedThemselves = (
  records: ReturnType<typeof recordsNow>,
  rows: { topic: string; flags?: string[] }[],
) =>
  records.flatMap(({ name, record, live, unknown, starting }) => {
    const gone = !live && !unknown && !starting;
    const row = rows.find((r) => r.topic === record.topic);
    return record.kind === "prd" && row && gone && selfEndedOf(record) && !row.flags?.includes("standing")
      ? [
          {
            name,
            topic: row.topic,
            at: String(record.selfEnded),
            listed: !!selfEndItemsOf(record).selfEndItems,
          },
        ]
      : [];
  });
