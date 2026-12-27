// Who starts the next dispatcher when a --restart's wait runs out (RISA-5585): the caller, or the old dispatcher in
// its own place. Both may come to it in the same moment, and the state file has no lock, so one file a restart, made
// by whichever is first, settles it: the other finds it there and does what is left to do.
//   .loops/.dispatch-left.<id>.json   { by: "ending" }          the old one reads its TERM and ends: the caller starts one
//                                     { by: "left", every }     the caller gave up: the old one starts again itself
import { linkSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

/** Drops what earlier restarts settled, once a dispatcher has started. */
export function dropSettled(loops: string) {
  for (const f of readdirSync(loops)) if (f.startsWith(PREFIX)) rmSync(join(loops, f), { force: true });
}
