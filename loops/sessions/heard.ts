// What a session has heard of the things it waits on, and which jobs it is watching end right now.
// The one wait (wait-any.ts) reads and writes it; a foreground `risa job run` or `job wait` of the
// session's writes it too (foregroundWait, RISA-5186), so the next one wait doesn't tell a job's
// end the session has read already.
//
// The heard file is `.loops/.waits/<session>.json`, { since, heard: { <id>: <when> }, seen: { <id>: <when> } }. A job a
// foreground wait watches has a mark beside it while that wait runs,
// `.loops/.waits/<session>.watching/<job id>.<pid>`: one whose process is gone, or whose pid a
// later process took (writerOf, RISA-5210), counts for nothing and is removed when read,
// so a wait killed at its tool's time limit leaves the job to the one wait. The file is written under its lock only (`<file>.lock`), a session's first too, so two waits
// never lose each other's. Which of a session's one waits is the running one is a third (takePlace).
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitCommonDir } from "../shared/checkout.ts";
import { fsNow, withLock } from "../shared/lock.ts";
import { nameWriter, writerOf } from "../shared/processes.ts";
import { isSessionName } from "../shared/session-name.ts";
import { callerSession } from "./caller-session.ts";
import { readRecord, sessionsDirOf } from "./record.ts";

/** What was heard is kept this long, and nothing older is told. */
export const HEARD_MS = 7 * 86_400_000;
/** The env a one wait gives its own child waits: they are no foreground wait of the session's. */
export const ONE_WAIT_CHILD = "RISA_ONE_WAIT_CHILD";

/** SEEN: passed jobs the session's `job list --mine` had a row of, which a pipe may have hidden: still to tell. */
export type Heard = { since: string; heard: Record<string, string>; seen?: Record<string, string> };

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

/**
 * SESSION's one wait is this process's from now on (RISA-5646): what it returns says whether a later one has
 * taken the place. The place is a file beside the heard file holding the taker's token, the last to write it
 * having it; no process is looked for or stopped, the earlier wait ending itself. WHOSE tells apart those who
 * go by one session name: a slice's agent carries its orchestrator's, and has a place of its own. A place that
 * can't be read is still the wait's, which is said once: two waits at once cost less than none.
 */
export function takePlace(main: string, session: string, whose: string): () => boolean {
  const key = createHash("sha256").update(whose).digest("hex").slice(0, 12);
  const file = heardFile(main, session).replace(/\.json$/, `.${key}.place`);
  const token = randomUUID();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, token);
  renameSync(tmp, file);
  let said = false;
  return () => {
    try {
      return readFileSync(file, "utf8") !== token;
    } catch (e) {
      // Gone: no later wait wrote it. Anything else hides one that may have.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" && !said) {
        said = true;
        console.error(
          `wait any: ${file} can't be read, so a later wait of this session can't be seen: ${(e as Error).message}`,
        );
      }
      return false;
    }
  };
}

/** Writes the heard file whole, those heard over HEARD_MS ago left out: under its lock only. */
function writeHeard(file: string, { since, heard, seen = {} }: Heard, now: number): void {
  const fresh = (of: Record<string, string>) =>
    Object.fromEntries(Object.entries(of).filter(([, at]) => now - ms(at) < HEARD_MS));
  const kept = fresh(heard);
  const listed = Object.fromEntries(Object.entries(fresh(seen)).filter(([id]) => !(id in kept)));
  const all = { since, heard: kept, ...(Object.keys(listed).length ? { seen: listed } : {}) };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * Adds IDS, heard at NOW, to the heard file FILE, under its lock: a foreground wait and the one wait
 * may each record at once, and neither's ids are lost. A new file starts at SINCE.
 */
export const recordHeard = (file: string, ids: string[], since: string, now = Date.now()): Heard =>
  record(file, "heard", ids, since, now);

/** recordHeard, IDS under WHAT. */
function record(file: string, what: "heard" | "seen", ids: string[], since: string, now: number): Heard {
  mkdirSync(dirname(file), { recursive: true });
  return withLock(`${file}.lock`, () => {
    const known: Heard = readHeard(file) ?? { since, heard: {} };
    const at = new Date(now).toISOString();
    const told = Object.fromEntries(ids.map((id) => [id, at]));
    const all = { ...known, [what]: { ...known[what], ...told } };
    writeHeard(file, all, now);
    return all;
  });
}

/**
 * A session's first heard file FILE, starting at SINCE, made under its lock as any record is
 * (RISA-5211): what a foreground wait recorded since the caller found none is kept, and given.
 */
export const startHeard = (file: string, since: string, now = Date.now()): Heard =>
  recordHeard(file, [], since, now);

/** The folder of the marks of the foreground waits that go with the heard file FILE. */
const watchingDir = (file: string): string => file.replace(/\.json$/, ".watching");

/** The marks this process has said it keeps unread: each is said once, not at every look. */
const saidKept = new Set<string>();

/**
 * Whether a foreground wait that still runs watches job ID, by the marks beside the heard file FILE.
 * A mark whose process is gone, or whose pid a process younger than the mark has, is removed as it
 * is read. One whose writer can't be read is kept, its job untold meanwhile, and that is said on
 * stderr with the cause (RISA-5217).
 */
export function watched(file: string, id: string): boolean {
  const dir = watchingDir(file);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    // fallback: no folder, so no foreground wait has run
    return false;
  }
  let live = false;
  for (const name of names.filter((n) => n.startsWith(`${id}.`))) {
    // Its writer's only: a later process with the pid is no watcher (RISA-5210). One ps can't read keeps it.
    const pid = Number(name.slice(id.length + 1));
    const mark = join(dir, name);
    const writer = writerOf(mark, pid, { fileNow: () => fsNow(dir) });
    if (writer.state === "gone") {
      rmSync(mark, { force: true });
      continue;
    }
    live = true;
    if (writer.state === "unknown" && !saidKept.has(mark)) {
      saidKept.add(mark);
      console.error(
        `wait any: job ${id} isn't told while a foreground wait's mark on it stands (pid ${pid}), ` +
          `and that process couldn't be read: ${writer.cause}`,
      );
    }
  }
  return live;
}

/** The heard file of the session ENV's caller in CWD is, and when a first one starts; null where it is none, or a one wait's own child. */
function callersFile(env: NodeJS.ProcessEnv, cwd: string): { file: string; since: () => string } | null {
  if (env[ONE_WAIT_CHILD]) return null;
  const common = gitCommonDir(cwd);
  if (!common) return null;
  const main = dirname(common);
  const session = callerSession(main, env, cwd);
  if (!session || !isSessionName(session)) return null;
  const since = () =>
    readRecord(env.RISA_SESSIONS_DIR || sessionsDirOf(main), session)?.started ?? new Date().toISOString();
  return { file: heardFile(main, session), since };
}

/**
 * Records that the caller's session listed its passed jobs IDS (RISA-5933). Their ends are still to tell, as a pipe
 * may have hidden the rows, but no longer end its one wait while another job of its runs. Nothing new writes nothing.
 */
export function recordSeen(env: NodeJS.ProcessEnv, cwd: string, ids: string[]): void {
  const caller = ids.length ? callersFile(env, cwd) : null;
  if (!caller) return;
  const known = readHeard(caller.file);
  const news = ids.filter((id) => !(id in (known?.heard ?? {})) && !(id in (known?.seen ?? {})));
  if (news.length) record(caller.file, "seen", news, caller.since(), Date.now());
}

/** Records that the caller's session gave the answer of its own question ID itself: no wait tells it that (RISA-6042). */
export function recordAnswered(env: NodeJS.ProcessEnv, cwd: string, id: string): void {
  const caller = callersFile(env, cwd);
  if (caller) recordHeard(caller.file, [id], caller.since());
}

/**
 * For a `risa job run` or `job wait` in the foreground of the caller's session: given the job's id as
 * the wait starts, it marks the job watched and returns what to call as the wait ends, with whether
 * it saw the job through (not its own timeout): it then records the job heard when it is over (OVER,
 * of its id: the caller reads jobs) and takes the mark away. Null where the caller is no session, or
 * a one wait's own child.
 */
export function foregroundWait(
  env: NodeJS.ProcessEnv,
  cwd: string,
  over: (id: string) => boolean,
): ((id: string) => (sawItThrough: boolean) => void) | null {
  const caller = callersFile(env, cwd);
  if (!caller) return null;
  const { file, since } = caller;
  return (id) => {
    const mark = join(watchingDir(file), `${id}.${process.pid}`);
    mkdirSync(dirname(mark), { recursive: true });
    nameWriter(mark);
    return (sawItThrough) => {
      try {
        if (!sawItThrough || !over(id)) return;
        recordHeard(file, [id], since());
      } finally {
        rmSync(mark, { force: true });
      }
    };
  };
}
