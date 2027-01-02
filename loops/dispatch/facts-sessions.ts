// The session records as the tick's facts have them (cut from facts.ts, RISA-5129): what each says of its
// session's life, and what the pick is told of it.
import { join } from "node:path";
import { loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { onOwnAccount } from "../providers/door.ts";
import type { PickSession } from "../scheduling/door.ts";
import {
  goesOn,
  idleEndOf,
  liveState,
  pendingPid,
  programMoved,
  readRecords,
  recordChangedAt,
  recordNames,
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

/** The machine config of ENV, read once when first asked for; null when there is none or it doesn't load. */
export function machineOnce(env: NodeJS.ProcessEnv): () => Machine | null {
  let read: Machine | null | undefined;
  return () => {
    if (read !== undefined) return read;
    try {
      read = loadMachineConfig({ env }) ?? null;
    } catch (e) {
      // fallback: every session stays on its record's program; the opener meets the same fault and says it
      console.error(`warning: facts: the machine config didn't load: ${(e as Error).message}`);
      read = null;
    }
    return read;
  };
}

/** Whether the setting of MACHINE moved the role of R's session, an orchestrator's or a planner's, to another program. */
const movedOf = ({ record }: ReturnType<typeof recordsNow>[number], machine: () => Machine | null) =>
  (record.kind === "prd" || record.kind === "plan") && programMoved({ kind: record.kind, record, machine });

/**
 * Whether R's session of MAIN's repo, dead, gets a new conversation when it is opened again, as the opener judges it.
 * Only an orchestrator's or a planner's is looked for: no other kind is judged by its program. MOVED: movedOf's.
 */
function opensAfresh(
  { name, record, live, starting }: ReturnType<typeof recordsNow>[number],
  main: string,
  moved: boolean,
) {
  if (live || starting) return false;
  if (moved) return true;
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

/** When the removal of R's worktree began, by its record or by the dispatcher's own REMOVALS under way; or undefined. */
const removingOf = (
  { name, record }: ReturnType<typeof recordsNow>[number],
  removals: Record<string, { at: number }>,
): string | undefined =>
  record.removing || (removals[name] && new Date(removals[name].at).toISOString()) || undefined;

/**
 * What the pick is told of RECORDS, of MAIN's repo, and of the sessions still starting. PSFAILED: `ps` couldn't be run.
 * REMOVALS: those the dispatcher has under way, by session. MACHINE: the machine config, null for none.
 */
export const sessionFacts = (
  dir: string,
  records: ReturnType<typeof recordsNow>,
  psFailed: boolean,
  main: string,
  removals: Record<string, { at: number }> = {},
  machine: () => Machine | null = () => null,
): PickSession[] => {
  const known = new Set(records.map((r) => r.name));
  const starting = startingNames(dir, known);
  // An orchestrator's or a planner's record that is there and wasn't read: whether its session runs isn't known, and
  // with no word of it, it would read as a worktree with no session (RISA-6161). The keep-alive looks for its own.
  const unread = recordNames(dir).filter(
    (name) => /^(prd|plan)-/.test(name) && !known.has(name) && !starting.includes(name),
  );
  return [
    ...records
      .map((r) => ({ r, moved: movedOf(r, machine) }))
      .map(({ r, moved }) => ({
        name: r.name,
        live: r.live || r.starting,
        ...(r.starting ? { starting: true } : {}),
        managed: r.record.managed === true,
        rotating: r.record.rotating === true,
        rotatingAt: r.rotatingAt,
        // One sure to start afresh may start on another program than its record's: its topic's says which (ownTopics).
        ...(opensAfresh(r, main, moved) ? {} : { own: onOwnAccount(r.record.cli)?.id ?? null }),
        ...(moved ? { moved: true } : {}),
        ...(r.record.bye ? { bye: r.record.bye } : {}),
        // From its removal's start: rm marks the record only once past its checks.
        ...(removingOf(r, removals) ? { removing: removingOf(r, removals) } : {}),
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
