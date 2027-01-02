// Whether this machine can keep a seat (lead-handover, RISA-6352): its seats are beaten by the state tender's own
// thread (seat-beat.ts), which marks here that it runs. A machine whose tender is off, down or of a release with no
// beat takes none: it would lose it eight minutes later, over and over.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { MACHINE_DIR } from "../config/machine.ts";
import { lockHolder } from "../shared/pid-lock.ts";

type Env = Record<string, string | undefined>;
/** The mark, in `~/.risa`. */
export const BEAT_FILE = "seat-beat.json";
/** The state tender's lock there. */
export const LOCK_FILE = "state-tender.lock";

const dirOf = (env: Env) => join(env.HOME || homedir(), MACHINE_DIR);

/** The tender PID beats for this machine's seats from now on. */
export function markBeats(env: Env, pid: number) {
  mkdirSync(dirOf(env), { recursive: true });
  const file = join(dirOf(env), BEAT_FILE);
  writeFileSync(`${file}.${pid}.new`, `${JSON.stringify({ pid })}\n`);
  renameSync(`${file}.${pid}.new`, file);
}

/** The process that marked it, or null: none did, or its mark can't be read, which is none that can be trusted. */
function marked(env: Env): number | null {
  try {
    return JSON.parse(readFileSync(join(dirOf(env), BEAT_FILE), "utf8")).pid ?? null;
  } catch {
    // fallback: no mark, so no beat: the take is refused and says so
    return null;
  }
}

/** Why no seat can be kept on this machine, or null: its tender beats. */
export function noBeatWhy(env: Env): string | null {
  if (env.RISA_STATE_TENDER === "off") return "this machine's state tender is off (RISA_STATE_TENDER)";
  const holder = lockHolder(join(dirOf(env), LOCK_FILE));
  if (!holder) return "this machine's state tender doesn't run (the watchdog starts it within five minutes)";
  if (marked(env) !== holder.pid)
    return `this machine's state tender (pid ${holder.pid}) doesn't keep seats yet: it has just started, or is of an older release`;
  return null;
}
