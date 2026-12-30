// Whether a dead session goes on with its own conversation when it is opened again (PAGE.md): asked by the
// opener, and by the dispatcher, which judges one that starts afresh by the program it starts on now.
import { accountChoice, accountEnv, accountsProgram, adapterFor } from "../providers/door.ts";
import { countsAs } from "../roles/door.ts";

/** What the folder a session's next launch gets has of its conversation. */
export type SavedFacts = { configDir: string | null; transcript: boolean };

/** What is read of its record. */
type Kept = {
  cli?: unknown;
  sessionId?: string;
  configDir?: string;
  account?: unknown;
  dir?: string;
  rotating?: unknown;
  lander?: unknown;
  idleEnd?: unknown;
};

/** Whether RECORD's session never goes on with it: a rotation cut short, a lander mark or an idle end (RISA-5242). */
export const startsAfresh = (record: Kept | null | undefined): boolean =>
  !!record?.rotating || !!record?.lander || !!record?.idleEnd;

/** What a session's own program wrote of it, for one on the machine's accounts. */
const logs = () => accountsProgram().wrote;

/**
 * SavedFacts of RECORD's session, of KIND in DIR of MAIN's repo: the folder its next launch gets, its record's
 * own account first, and its conversation there (under PROJECTS when given, the tests' stand-in). Read, never
 * refused: a launch does its own refusing.
 */
export function savedFacts(
  record: Kept | null,
  { kind, dir, main, projects }: { kind: string; dir: string; main: string | null; projects?: string },
): SavedFacts {
  const account = typeof record?.account === "string" ? record.account : null;
  const env = accountEnv(process.env, accountChoice({ main, pin: countsAs(kind).login, account })?.dir);
  const id = record?.sessionId;
  return {
    configDir: accountsProgram().account.home(env),
    transcript: !!id && logs().has(projects ?? logs().root(env), record?.dir || dir, id),
  };
}

/** Whether RECORD's session, dead, is resumed; SAVED is asked only where its record alone doesn't settle it. */
export function goesOn(record: Kept | null | undefined, saved: () => SavedFacts | undefined): boolean {
  if (!record?.sessionId || startsAfresh(record)) return false;
  // A program without attach resumes by its thread alone.
  if (!adapterFor(record).can.attach) return true;
  const at = saved();
  return !!at?.transcript && !!at.configDir && at.configDir === record.configDir;
}
