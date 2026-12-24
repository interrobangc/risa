// What a session has heard of the things it waits on, and which jobs it is watching end right now.
// The one wait (wait-any.ts) reads and writes it; a foreground `risa job run` or `job wait` of the
// session's writes it too (foregroundWait, RISA-5186), so the next one wait doesn't tell a job's
// end the session has read already.
//
// The heard file is `.loops/.waits/<session>.json`, { since, heard: { <id>: <when> } }. A job a
// foreground wait watches has a mark beside it while that wait runs,
// `.loops/.waits/<session>.watching/<job id>.<pid>`: one whose process is gone counts for nothing,
// so a wait killed at its tool's time limit leaves the job to the one wait.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitCommonDir } from "../shared/checkout.ts";
import { isSessionName } from "../shared/session-name.ts";
import { callerSession } from "./caller-session.ts";
import { readRecord, sessionsDirOf } from "./record.ts";

/** What was heard is kept this long, and nothing older is told. */
export const HEARD_MS = 7 * 86_400_000;
/** The env a one wait gives its own child waits: they are no foreground wait of the session's. */
export const ONE_WAIT_CHILD = "RISA_ONE_WAIT_CHILD";
/** `job wait`'s exit when its timeout passes first, the job running on (jobs' control.ts). */
const WAIT_TIMED_OUT = 75;

export type Heard = { since: string; heard: Record<string, string> };

const ms = (iso: unknown): number => Date.parse(String(iso ?? "")) || 0;

/** SESSION's heard file under MAIN. */
export const heardFile = (main: string, session: string): string =>
  join(main, ".loops", ".waits", `${session}.json`);

/** The heard file FILE, or null with none, or an unreadable one (said on stderr). */
export function readHeard(file: string): Heard | null {
  try {
    const got = JSON.parse(readFileSync(file, "utf8"));
    if (ms(got?.since) && got.heard && typeof got.heard === "object") return got;
    console.error(`wait any: ${file} isn't a heard file: starting a new one`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`wait any: ${file} can't be read, starting a new one: ${(e as Error).message}`);
  }
  return null;
}

/** Writes the heard file whole, those heard over HEARD_MS ago left out. */
export function writeHeard(file: string, { since, heard }: Heard, now: number): void {
  const kept = Object.fromEntries(Object.entries(heard).filter(([, at]) => now - ms(at) < HEARD_MS));
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ since, heard: kept }, null, 2)}\n`);
  renameSync(tmp, file);
}

/** The folder of the marks of the foreground waits that go with the heard file FILE. */
const watchingDir = (file: string): string => file.replace(/\.json$/, ".watching");

const running = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // fallback: no such process, so nobody watches; one of another user's (EPERM) runs
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Whether a foreground wait that still runs watches job ID, by the marks beside the heard file FILE. */
export function watched(file: string, id: string): boolean {
  let names: string[];
  try {
    names = readdirSync(watchingDir(file));
  } catch {
    // fallback: no folder, so no foreground wait has run
    return false;
  }
  return names.some((n) => n.startsWith(`${id}.`) && running(Number(n.slice(id.length + 1))));
}

/**
 * For a `risa job run` or `job wait` in the foreground of the caller's session: given the job's id as
 * the wait starts, it marks the job watched and returns what to call with the wait's exit code, which
 * records the job heard when it is over (OVER, of its id: the caller reads jobs; never on the wait's
 * own timeout) and takes the mark away. Null where the caller is no session, or a one wait's own child.
 */
export function foregroundWait(
  env: NodeJS.ProcessEnv,
  cwd: string,
  over: (id: string) => boolean,
): ((id: string) => (code: number | null) => void) | null {
  if (env[ONE_WAIT_CHILD]) return null;
  const common = gitCommonDir(cwd);
  if (!common) return null;
  const main = dirname(common);
  const session = callerSession(main, env, cwd);
  if (!session || !isSessionName(session)) return null;
  const file = heardFile(main, session);
  return (id) => {
    const mark = join(watchingDir(file), `${id}.${process.pid}`);
    mkdirSync(dirname(mark), { recursive: true });
    writeFileSync(mark, "");
    return (code) => {
      try {
        if (code !== null && code !== WAIT_TIMED_OUT && over(id)) {
          const now = Date.now();
          const at = new Date(now).toISOString();
          const known = readHeard(file) ?? {
            since: readRecord(env.RISA_SESSIONS_DIR || sessionsDirOf(main), session)?.started ?? at,
            heard: {},
          };
          writeHeard(file, { since: known.since, heard: { ...known.heard, [id]: at } }, now);
        }
      } finally {
        rmSync(mark, { force: true });
      }
    };
  };
}
