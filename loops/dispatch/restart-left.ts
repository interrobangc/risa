// Who starts the next dispatcher when a --restart's wait runs out (RISA-5585): the caller, or the old dispatcher in
// its own place. Both may come to it in the same moment, and the state file has no lock, so one file a restart, made
// by whichever is first, settles it: the other finds it there and does what is left to do.
//   .loops/.dispatch-left.<id>.json   { by: "ending" }          the old one reads its TERM and ends: the caller starts one
//                                     { by: "left", every }     the caller gave up: the old one starts again itself
// The stop it asks for has a file of its own too: the state is written whole on every heartbeat, by a write that may
// have read it before the request came and so takes it out.
//   .loops/.dispatch-left.asked.json  { pid, by, id }           the last stop asked of PID (state.ts StopRequest)
import { linkSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PREFIX = ".dispatch-left.";
/** Who came first; every: the period the caller asked for, null for the old one's own. */
export type Settled = { by: "ending" } | { by: "left"; every: number | null };

const fileOf = (loops: string, id: string) => join(loops, `${PREFIX}${id}.json`);

/** Settles restart ID of the dispatcher in LOOPS as MINE, unless the other came first: what stands. Throws where it can't be written or read. */
export function settle(loops: string, id: string, mine: Settled): Settled {
  const file = fileOf(loops, id);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(mine));
  try {
    // A link is made whole or not at all, and never over another.
    linkSync(tmp, file);
    return mine;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return JSON.parse(readFileSync(file, "utf8")) as Settled;
  } finally {
    rmSync(tmp, { force: true });
  }
}

const askedFile = (loops: string) => join(loops, `${PREFIX}asked.json`);
/** The last stop asked for: of whom, by what, and a --restart's id. */
export type AskedStop = { pid: number; by: string; id?: string };

/** Keeps ASKED as the last stop asked for in LOOPS. */
export function keepAsked(loops: string, asked: AskedStop) {
  const tmp = `${askedFile(loops)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(asked));
  renameSync(tmp, askedFile(loops));
}

/** The last stop asked for in LOOPS since its dispatcher started, or null; one that can't be read is said. */
export function askedOf(loops: string): AskedStop | null {
  try {
    return JSON.parse(readFileSync(askedFile(loops), "utf8")) as AskedStop;
  } catch (e) {
    // fallback: none asked for
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`state: ${askedFile(loops)} unreadable: ${(e as Error).message}`);
    return null;
  }
}

/**
 * The stop asked of PID, as both PID and a restart's caller look for it: in its own file, else in the STATE, where an
 * older release asks and where it stands alone if the file couldn't be written.
 */
export function stopAskedOf(
  pid: number,
  loops: string,
  state: { stopRequest?: AskedStop | null },
): AskedStop | null {
  const own = askedOf(loops);
  const asked = own?.pid === pid ? own : state.stopRequest;
  return asked?.pid === pid ? asked : null;
}

/** Drops what earlier restarts settled and the stop they asked for, once a dispatcher has started. */
export function dropSettled(loops: string) {
  for (const f of readdirSync(loops)) if (f.startsWith(PREFIX)) rmSync(join(loops, f), { force: true });
}
