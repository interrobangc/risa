// The turn publisher (offload-hub-turns-2, RISA-4085): each live session's turns to the hub's
// turn log (hub-turns.ts), called by the state tender each scan with the activity rows its
// facts scan made.
//
// - publishTurns({ scanned, dirs, unread, at, machine, cursors, refused, call, log }): for each row of each
//   project in SCANNED ([project, rows][], as the tender's repoRows gives), its turn source: the
//   file its program says (providers' door `turnsFile`): for one that writes its turns itself (Codex), its turns
//   file in DIRS's sessions folder of the project, `.headless/`; any other row's `transcript`. Each source
//   has a cursor in CURSORS, keyed by project, session and file: the byte offset read to and, per
//   run, the next n (turns numbered from 0 in the file's order within their run). A run first
//   met asks `turns.stored` (CALL, as hub-ops.ts OPS takes it) and skips the turns whose n is stored, and one
//   from before the days the hub keeps, below its highest: that one was trimmed (RISA-6070). So a restarted
//   tender, its cursors fresh, sends nothing twice. A Codex turn takes its line's own n (the driver's,
//   offload-hub-turns-3) and the run's next n moves past it; only an older, unnumbered line is numbered by
//   its place. New turns go to `turns.append`
//   as one call per read; the cursor moves only after it succeeds, so a failed call sends them
//   again at the next scan. A file shorter than its cursor is read afresh. A cursor of a project
//   missing from SCANNED (its scan failed) is neither live nor gone (RISA-4304). A source no row
//   names in its scanned project (its session gone, RISA-4231) is read once more from its cursor, which keeps the
//   source beside it, and its cursor dropped only after that send succeeds. A gone Codex
//   source's turns file is first renamed aside (`<name>.codex.turns.kept-<stamp>.jsonl`), so a
//   line the driver appends after it lands in a fresh turns file, its cursor, with its sent draft, moved to the
//   aside file and its draft file removed (tried again each scan, and never a new session's, RISA-6130), before
//   any hub call. A project the
//   machine config no longer names (DIRS lacks it) counts as scanned for this: its sources go the
//   gone way, a missing file read as no turns, so its cursors end (RISA-4370);
//   a project in UNREAD (its config failed to load, so SCANNED and DIRS may call it by its folder's
//   name) is left out of both, and a cursor whose sessions folder is its is neither live nor gone
//   until a scan reads the config (RISA-4431);
//   each scan, before the live sources, every aside file in DIRS's `.headless` folders (and
//   any a cursor names) is read from its cursor, its sent or unknown draft cleared (`text: null`)
//   unless a live source holds its session, and removed after both succeed, kept for the next scan
//   otherwise (RISA-4223, RISA-4307). Only a live Codex source holds a session's name: a live
//   Claude one sends no drafts, so the old draft is cleared; when a live Codex source of the name
//   has a known-none draft, it is made unknown, so its own draft step clears or overwrites the
//   row the same scan (RISA-4371). A plain turns file no row names and no cursor knows (a
//   session that ended unseen, RISA-4303) gets a cursor and goes the gone way, unless it was
//   written after AT (the rows' time, now by default; compared with the start of AT's second, for a
//   whole-second file system, RISA-4402): a session launched after the rows were
//   made (RISA-4387). Each project's folder is read in its own attempt (RISA-4388). A line the driver had begun writing into the file at the
//   rename is still read: the read goes on until the file stops growing. A source's failure is
//   told to LOG and leaves the rest going. Returns { sent: turns sent, failed: sources that
//   failed }.
//
// - What fails for ten minutes on end for a reason of its own is told through TELLSTUCK, once a day (turn-stuck.ts,
//   RISA-6070). A file set aside that does holds back no later one from then on. STUCK is the caller's as CURSORS is.
// - An older release's tender on this machine takes a turn below its run's highest for sent. So a file set aside has a
//   name it doesn't know, and one it set aside gets that name when it is found, before anything is sent (RISA-6070).
//
// - Drafts (offload-hub-turns-3, RISA-4208): each scan, after a live Codex source's turns and in
//   an attempt of its own (RISA-4308), its draft file (`turnFiles.draft`) is read; a text differing
//   from the cursor's draft goes to `turns.draft` and is remembered. The cursor's draft is unknown
//   (undefined: a cursor this tender run made, so the hub may hold one from before a restart),
//   null (none) or the sent draft; with no draft file, an unknown or sent draft sends one
//   `text: null` (a clear deletes by machine, project and session, so any run and n 0 do) and
//   becomes null (RISA-4309). The aside pass clears an unknown draft the same way. A draft file
//   that doesn't parse or isn't a draft reads as none, logged once per its size and mtime. A failed
//   send is logged and tried again next scan; a clear the hub refuses as HubOld (no drafts table)
//   counts as done, the hub holding no draft (RISA-4401), logged once per session in REFUSED, which
//   the caller keeps as long as CURSORS (RISA-4448). Claude sources send no drafts.
import { readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { adapterFor, adapters, unknownProgram } from "../providers/door.ts";
import type { RunTurn } from "../providers/door.ts";
import { HubOld } from "../store/hub-db.ts";
import { KEEP_MS } from "./hub-turns.ts";
import { stuckNotes } from "./turn-stuck.ts";
import type { Stuck, StuckTurns } from "./turn-stuck.ts";

type Draft = { run: string; n: number; text: string };

/**
 * Where a source's turns are: its file and the program that wrote it, the session they are published for, and its
 * project's sessions folder, which names the repo when its config can't be read.
 */
export type Source = {
  file: string;
  cli: string;
  project: string;
  session: string;
  sessions?: string;
};

/** The ns of a run that are stored, and the highest (-1: none). */
type Stored = { stored: Set<number>; last: number };

/**
 * A source's place: the offset read to and each run's next n and the ns stored when it was first met, and
 * the source itself, so it can be read once more when its row is gone.
 */
export type Cursor = {
  offset: number;
  runs: Map<string, Stored & { next: number }>;
  /** The draft last sent to the hub; null when none is there; undefined, unknown (RISA-4309). */
  draft?: Draft | null;
  /** The size and mtime of a draft file last logged as not a draft, so it is logged once. */
  badDraft?: string;
  /** The ended session's draft file, still to be removed, by its mark: a new session's isn't touched (RISA-6130). */
  leftDraft?: { file: string; mark: string };
  source?: Source & { aside?: boolean };
};

type Call = (op: string, args: any) => Promise<any>;
type Deps = {
  machine: string;
  cursors: Map<string, Cursor>;
  refused: Set<string>;
  call: Call;
  log: (line: string) => void;
};

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const keyOf = (s: Source) => `${s.project}\u0000${s.session}\u0000${s.file}`;

/** A row's turn source, or null when it has none; a program this release doesn't know has none, logged once (in REFUSED). */
function sourceOf(
  row: any,
  project: string,
  sessions: string | undefined,
  { refused, log }: Pick<Deps, "refused" | "log">,
): Source | null {
  if (typeof row?.name !== "string") return null;
  const session = row.name;
  const odd = unknownProgram(row);
  if (odd) {
    const said = `${project}/${session}'s turns are not sent: ${odd}`;
    if (!refused.has(said)) log(said);
    refused.add(said);
    return null;
  }
  const { id: cli, wrote } = adapterFor(row);
  const files = sessions && join(sessions, ".headless");
  const file = wrote.turnsFile({ name: session, files, transcript: row.transcript });
  return file ? { file, cli, project, session, sessions } : null;
}

/** The files a SOURCE's program writes its turns to itself, or null: its turns are in a log of its own. */
const turnFilesOf = (source: Source) => adapterFor(source).wrote.turnFiles;

/** Those files, of a source that is known to have them. */
const ownFiles = (source: Source) => turnFilesOf(source) as NonNullable<ReturnType<typeof turnFilesOf>>;

/**
 * Whether turn N in a run with those STORED, LAST the highest, is on the hub, or was: one below LAST from before
 * the days the hub keeps was trimmed, and sent again it would come back as the newest. AT gives the turn's time, or, with
 * none, that of the next one.
 */
function isStored(n: number, at: () => string | null, { stored, last }: Stored): boolean {
  if (stored.has(n)) return true;
  if (n >= last) return false;
  const said = at();
  return said !== null && Date.parse(said) < Date.now() - KEEP_MS;
}

/** What one read of a source's file gave: its turns, and the offset it ended at. */
type Read = { turns: RunTurn[]; end: number };

/** SOURCE's file from the offset FROM to its end, a read at a time. */
function* readsFrom(source: Source, from = 0): Generator<Read> {
  const { wrote } = adapterFor(source);
  for (;;) {
    const got: Read = wrote.turns(source.file, { from, log: () => {} });
    if (got.end === from) return;
    yield got;
    from = got.end;
  }
}

/** The first time a turn of SOURCE's file has from the offset FROM on; null: none has one (RISA-6129). */
function timeAfter(source: Source, from: number): string | null {
  for (const { turns } of readsFrom(source, from)) {
    const at = turns.find((t) => t.at)?.at;
    if (at) return at;
  }
  return null;
}

/**
 * Those of GOT, read from SOURCE's file, that the hub lacks, each with its number: its line's own, else its place in
 * its run. RUNS is each run's place, moved past them; PLACEOF gives that of a run first met here. The one rule for
 * what is sent and for what is still owed (RISA-6132, RISA-6133).
 */
async function lacking<P extends Stored & { next: number }>(
  source: Source,
  got: Read,
  runs: Map<string, P>,
  placeOf: (run: string) => Promise<P>,
): Promise<(RunTurn & { n: number })[]> {
  const turns: (RunTurn & { n: number })[] = [];
  /** By when each turn had been said: its own time, else the next one's, past this read's end too. */
  const saidBy: (string | null)[] = [];
  for (const [i, t] of [...got.turns.entries()].reverse()) saidBy[i] = t.at ?? saidBy[i + 1] ?? null;
  let later: string | null | undefined;
  for (const [i, t] of got.turns.entries()) {
    let run = runs.get(t.run);
    if (!run) {
      run = await placeOf(t.run);
      runs.set(t.run, run);
    }
    const n = t.n ?? run.next;
    run.next = n + 1;
    const at = () => saidBy[i] ?? (later === undefined ? (later = timeAfter(source, got.end)) : later);
    if (!isStored(n, at, run)) turns.push({ ...t, n });
  }
  return turns;
}

/** What the hub has of SOURCE's run RUN. */
async function storedOf(source: Source, run: string, { machine, call }: Pick<Deps, "machine" | "call">) {
  const { project, session } = source;
  const ns: number[] = await call("turns.stored", { machine, project, session, run });
  return { stored: new Set(ns), last: ns.at(-1) ?? -1 };
}

/** One source's new turns sent; its cursor (in CURSORS at its key) moved after each good append. */
async function publishOne(source: Source & { aside?: boolean }, deps: Deps): Promise<number> {
  const { machine, cursors, call, log } = deps;
  const { file, project, session } = source;
  const { wrote } = adapterFor(source);
  const key = keyOf(source);
  let sent = 0;
  for (;;) {
    let cursor = cursors.get(key) ?? { offset: 0, runs: new Map() };
    let got = wrote.turns(file, { from: cursor.offset, log });
    if (got.end === cursor.offset && cursor.offset > 0 && shrunk(file, cursor.offset)) {
      // The file was replaced by a shorter one: read it afresh, its stored turns skipped.
      cursor = { offset: 0, runs: new Map() };
      got = wrote.turns(file, { from: 0, log });
    }
    const { draft, badDraft, leftDraft } = cursors.get(key) ?? {};
    const kept = { draft, badDraft, leftDraft, source };
    if (got.end === cursor.offset) {
      // Kept even with nothing read, so a source whose first turn comes just before it goes is read once more.
      cursors.set(key, { ...cursor, ...kept });
      return sent;
    }
    const runs = new Map([...cursor.runs].map(([r, v]) => [r, { ...v }]));
    const placeOf = async (run: string) => ({ next: 0, ...(await storedOf(source, run, deps)) });
    const turns = await lacking(source, got, runs, placeOf);
    if (turns.length)
      await call("turns.append", {
        machine,
        turns: turns.map(({ run, n, role, text, at }) => ({ project, session, run, n, role, text, at })),
      });
    cursors.set(key, { offset: got.end, runs, ...kept });
    sent += turns.length;
  }
}

/**
 * The draft file's content, or null when there is none; a file that doesn't parse or isn't a draft
 * reads as none, logged once per its size and mtime (remembered on CURSOR). Another read error throws.
 */
function readDraft(file: string, cursor: Cursor, log: (line: string) => void): Draft | null {
  let raw: string;
  let mark: string;
  try {
    const st = statSync(file);
    mark = `${st.size} ${st.mtimeMs}`;
    raw = readFileSync(file, "utf8");
  } catch (e) {
    // fallback: no draft file is no draft
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  let d: any;
  try {
    d = JSON.parse(raw);
  } catch {
    // fallback: a torn or broken draft file is no draft; logged below
    d = null;
  }
  if (typeof d?.run === "string" && Number.isSafeInteger(d.n) && typeof d.text === "string")
    return { run: d.run, n: d.n, text: d.text };
  if (cursor.badDraft !== mark) log(`draft file ${file} is not a draft: read as none`);
  cursor.badDraft = mark;
  return null;
}

/**
 * A clear's run: the cursor's last-added run, else the session's name. A null text deletes by
 * machine, project and session, so any non-empty run does.
 */
function anyRun(cursor: Cursor, session: string): string {
  return [...cursor.runs.keys()].at(-1) || session;
}

/**
 * The draft clear (`text: null`) for SOURCE's session, its run and n the sent draft's, or, with
 * the draft unknown, any. The caller sets the cursor's draft to null after it succeeds.
 */
async function clearDraft(
  source: Source,
  cursor: Cursor,
  { machine, call, refused, log }: Deps,
): Promise<void> {
  const sent = cursor.draft;
  const { project, session } = source;
  try {
    await call("turns.draft", {
      machine,
      project,
      session,
      run: sent?.run ?? anyRun(cursor, session),
      n: sent?.n ?? 0,
      text: null,
    });
  } catch (e) {
    // fallback: a hub without the drafts table holds no draft, so the clear is done (RISA-4401)
    if (!(e instanceof HubOld)) throw e;
    const key = `${project}\u0000${session}`;
    if (!refused.has(key))
      log(`the hub refused ${project}/${session}'s draft clear, taken as done: ${e.message}`);
    refused.add(key);
  }
}

/**
 * A live Codex source's draft sent when it changed, and cleared (`text: null`) when its file is
 * gone and the cursor's draft is sent or unknown. The cursor remembers a draft only after a good send.
 */
async function publishDraft(source: Source, deps: Deps): Promise<void> {
  const { machine, cursors, call, log } = deps;
  const cursor = cursors.get(keyOf(source));
  if (!cursor) return;
  const now = readDraft(ownFiles(source).draft(dirname(source.file), source.session), cursor, log);
  const sent = cursor.draft;
  const { project, session } = source;
  if (now) {
    if (sent && sent.run === now.run && sent.n === now.n && sent.text === now.text) return;
    await call("turns.draft", { machine, project, session, run: now.run, n: now.n, text: now.text });
    cursor.draft = now;
  } else if (sent !== null) {
    await clearDraft(source, cursor, deps);
    cursor.draft = null;
  }
}

/** Whether FILE is now shorter than OFFSET (a missing file isn't: it may come back); any other stat error throws. */
function shrunk(file: string, offset: number): boolean {
  try {
    return statSync(file).size < offset;
  } catch (e) {
    // fallback: a missing file leaves the cursor; the source's failure is logged by the caller otherwise
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

/** A path beside FILE no file has yet, for SESSION's turns set aside, at STAMP. */
function asidePath(source: Source, stamp = String(Date.now())): string {
  const { file, session } = source;
  for (let i = 0; ; i++) {
    const path = ownFiles(source).aside(dirname(file), session, `${stamp}${i ? `-${i}` : ""}`);
    try {
      statSync(path);
    } catch (e) {
      // fallback: no file there, so the path is free
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return path;
      throw e;
    }
  }
}

/** Which file is at FILE now, so that another put in its place is told from it, and when it was written; null: none. */
function markOf(file: string): { text: string; mtimeMs: number } | null {
  try {
    const { ino, mtimeMs } = statSync(file);
    return { text: `${ino} ${mtimeMs}`, mtimeMs };
  } catch (e) {
    // fallback: no file there has no mark
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** The ended session's draft file CURSOR still names removed, unless a new session has written its own there since. */
function dropLeftDraft(cursor: Cursor): void {
  const left = cursor.leftDraft;
  if (left && markOf(left.file)?.text === left.mark) rmSync(left.file, { force: true });
  cursor.leftDraft = undefined;
}

/**
 * A gone Codex session's turns file renamed aside, its cursor (with its sent draft, and its draft file, for the
 * caller to remove) moved with it; a missing turns file leaves only the cursor to drop, or, with a draft sent or
 * on file, to move. Nothing is left under KEY: a new session's file of the name is met as any other (RISA-6130).
 * MOVEDTO is told the source it is from then on. No hub call. A draft file written after AT, the rows' time, may be a
 * session's that began since: nothing is moved, and the next scan's rows tell whose it is (RISA-6224).
 */
function setAside(
  key: string,
  cursor: Cursor,
  { cursors, at }: { cursors: Map<string, Cursor>; at: number },
  movedTo: (to: Source) => void,
): void {
  const source = cursor.source!;
  const aside = asidePath(source);
  const draftFile = ownFiles(source).draft(dirname(source.file), source.session);
  const mark = markOf(draftFile);
  if (mark !== null && Math.floor(mark.mtimeMs) > at) return;
  const leftDraft = mark === null ? undefined : { file: draftFile, mark: mark.text };
  let moved = true;
  try {
    renameSync(source.file, aside);
  } catch (e) {
    // fallback: no turns file (never written, or already set aside) leaves nothing to read
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    moved = false;
  }
  cursors.delete(key);
  // With no file, a draft sent, unknown or on file still needs its clear: the cursor names the aside path for the aside pass.
  if (moved || cursor.draft !== null || leftDraft) {
    const asideSource = { ...source, file: aside, aside: true };
    cursors.set(keyOf(asideSource), { ...cursor, leftDraft, source: asideSource });
    movedTo(asideSource);
  }
}

/** A file set aside; OLDSTAMP: by an older release, under a name it is to lose before anything is sent. */
type Aside = Source & { aside: true; oldStamp?: string };

/**
 * One project's aside files, added to FOUND; a plain turns file no row names and no cursor knows,
 * written before AT, gets a cursor for the gone pass (a session that ended unseen, RISA-4303).
 */
function discoverTurns(
  project: string,
  sessions: string,
  {
    scanned,
    at,
    live,
    cursors,
    found,
  }: {
    scanned: boolean;
    at: number;
    live: Map<string, Source>;
    cursors: Map<string, Cursor>;
    found: Map<string, Aside>;
  },
): void {
  const headless = join(sessions, ".headless");
  let names: string[];
  try {
    names = readdirSync(headless);
  } catch (e) {
    // fallback: a project with no headless folder has no turns files
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  for (const name of names.sort()) {
    const of = programOf(name);
    if (!of) continue;
    const source = { file: join(headless, name), cli: of.cli, project, session: of.session, sessions };
    if (!of.aside) {
      if (!scanned) continue;
      const key = keyOf(source);
      if (live.has(key) || cursors.has(key) || writtenAfter(source.file, at)) continue;
      cursors.set(key, { offset: 0, runs: new Map(), source });
      continue;
    }
    found.set(keyOf(source), { ...source, aside: true, oldStamp: of.oldStamp });
  }
}

/** The program whose turns file has the base name NAME, and the session; ASIDE when it was set aside, OLDSTAMP by an older release. Null: no turns file. */
function programOf(name: string): { cli: string; session: string; aside: boolean; oldStamp?: string } | null {
  for (const { id: cli, wrote } of adapters()) {
    const plain = wrote.turnFiles?.session(name) ?? null;
    if (plain !== null) return { cli, session: plain, aside: false };
    const session = wrote.turnFiles?.asideSession(name) ?? null;
    if (session !== null) return { cli, session, aside: true };
    const old = wrote.turnFiles?.oldAside(name) ?? null;
    if (old) return { cli, session: old.session, aside: true, oldStamp: old.stamp };
  }
  return null;
}

/** Whether FILE was written after AT (a missing file was not: it has nothing to read). */
function writtenAfter(file: string, at: number): boolean {
  try {
    // The rows' time on a whole-second file system: a file written in AT's second shows the
    // second's start, so it counts as written after the rows (RISA-4402).
    return statSync(file).mtimeMs >= Math.floor(at / 1000) * 1000;
  } catch (e) {
    // fallback: a file gone since the folder was read is left to the next scan's read
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw e;
  }
}

/** Each scanned row's new turns sent to the hub's turn log, gone sources read once more; never throws. */
export async function publishTurns({
  scanned: allScanned,
  dirs: allDirs,
  unread = new Set(),
  at = Date.now(),
  now = Date.now(),
  machine,
  cursors,
  refused = new Set(),
  stuck = new Map(),
  tellStuck = async () => true,
  call,
  log = (line: string) => console.error(line),
}: {
  scanned: [string, any[]][];
  dirs: Map<string, string>;
  /** The projects, as SCANNED and DIRS name them, whose config failed to load this scan. */
  unread?: Set<string>;
  at?: number;
  /** The clock now: AT stands still while the rows can't be made afresh. */
  now?: number;
  machine: string;
  cursors: Map<string, Cursor>;
  /** The sessions whose refused draft clear or unknown program was logged, kept by the caller as CURSORS is. */
  refused?: Set<string>;
  /** What fails on end, by its name in the log, kept by the caller as CURSORS is. */
  stuck?: Map<string, Stuck>;
  /** Tells the project of one, and answers whether it did; never throws. Not waited for. */
  tellStuck?: (what: StuckTurns) => Promise<boolean>;
  call: Call;
  log?: (line: string) => void;
}): Promise<{ sent: number; failed: number }> {
  const deps: Deps = { machine, cursors, refused, call, log };
  let sent = 0;
  let failed = 0;
  const notes = stuckNotes({ stuck, tell: tellStuck, now });
  /** WHAT run, its failure counted and logged as WHO's, which goes on: `turns of <project>/<session> (<file>)`. Whether it went well. */
  const attempt = async (what: () => Promise<number>, who: string, verb = "not sent") => {
    try {
      sent += await what();
      return true;
    } catch (e) {
      failed++;
      log(`${who} ${verb}, tried again next scan: ${messageOf(e)}`);
      return false;
    }
  };
  const turnsOf = (s: Source) => `turns of ${s.project}/${s.session} (${s.file})`;
  /** WHAT's answer, a failure of it noted as what keeps S's turns from the hub. */
  const noting = <T>(s: Source, what: () => Promise<T> | T) =>
    notes.noting(turnsOf(s), { project: s.project, session: s.session, file: s.file }, what);

  // An unread project's name may be only its folder's: nothing is sent or settled under it, and its
  // sources are known by their sessions folder (RISA-4431).
  const scanned = allScanned.filter(([project]) => !unread.has(project));
  const dirs = new Map([...allDirs].filter(([project]) => !unread.has(project)));
  const unreadDirs = new Set([...allDirs].filter(([project]) => unread.has(project)).map(([, d]) => d));

  // A project missing from SCANNED (its scan failed) is neither live nor gone this round (RISA-4304).
  const projects = new Set(scanned.map(([project]) => project));
  // Settled: scanned, or no longer named by the machine config (its repo removed, RISA-4370).
  const settled = ({ project, sessions }: Source) =>
    projects.has(project) || (!dirs.has(project) && !(sessions && unreadDirs.has(sessions)));
  const live = new Map<string, Source>();
  for (const [project, rows] of scanned)
    for (const row of rows) {
      const source = sourceOf(row, project, dirs.get(project), deps);
      if (source) live.set(keyOf(source), source);
    }

  // Gone sources: a Codex one's turns file set aside, a Claude one's kept to read once more.
  const asides = new Map<string, Aside>();
  // A thread's turns go in the order they were written, as a reader shows them in the order they came (RISA-6043); one
  // that comes late is stored all the same. A later file waits here for the next scan: every one of a project whose
  // files couldn't be listed, and one with a run of a file that failed (BEHIND, by session; null: which runs that has
  // can't be read). None waits for a file that is stuck (RISA-6070).
  const unlisted = new Set<string>();
  const behind = new Map<string, Set<string> | null>();
  const sessionOf = (s: Source) => `${s.project}\u0000${s.session}`;
  /** The runs of SOURCE's turns not yet sent; null where they can't be read. */
  const runsOf = (source: Source) => {
    try {
      const from = cursors.get(keyOf(source))?.offset ?? 0;
      const runs = new Set<string>();
      for (const { turns } of readsFrom(source, from)) for (const t of turns) runs.add(t.run);
      return runs;
    } catch {
      // fallback: any run may be in it; the read that sends it says why it failed
      return null;
    }
  };
  /** Whether the hub has a turn of SOURCE's file by its own number: it went past those before it already (RISA-6120). */
  const hasBegun = async (source: Source) => {
    try {
      const { turns } = adapterFor(source).wrote.turns(source.file, { log: () => {} });
      for (const run of new Set(turns.map((t) => t.run))) {
        const { stored } = await storedOf(source, run, deps);
        if (turns.some((t) => t.run === run && t.n !== undefined && stored.has(t.n))) return true;
      }
    } catch (e) {
      log(`whether ${turnsOf(source)} went ahead before can't be told, so they wait: ${messageOf(e)}`);
    }
    return false;
  };
  const mustWait = async (source: Source) => {
    const before = behind.get(sessionOf(source));
    if (before === undefined) return false;
    if (before === null) return !(await hasBegun(source));
    const runs = runsOf(source);
    return !runs || [...runs].some((run) => before.has(run));
  };
  /**
   * The runs SOURCE still owes turns of, from its cursor to its end, but those the hub has a later turn of than one
   * owed: their order is past keeping, a restart of the tender or not.
   */
  const owedInOrder = async (source: Source) => {
    const cursor = cursors.get(keyOf(source));
    const places = new Map<string, Stored & { next: number }>();
    const placeOf = async (run: string) => ({
      next: cursor?.runs.get(run)?.next ?? 0,
      ...(await storedOf(source, run, deps)),
    });
    const owed = new Set<string>();
    const passed = new Set<string>();
    for (const got of readsFrom(source, cursor?.offset))
      for (const t of await lacking(source, got, places, placeOf)) {
        owed.add(t.run);
        if (t.n < (places.get(t.run)?.last ?? -1)) passed.add(t.run);
      }
    return new Set([...owed].filter((run) => !passed.has(run)));
  };
  /** SOURCE's send failed: what else has a run it still owes turns of waits, unless it is stuck or was passed already. */
  const holdBack = async (source: Source) => {
    if (notes.isStuck(turnsOf(source))) return;
    let runs = runsOf(source);
    if (runs)
      try {
        runs = await owedInOrder(source);
      } catch (e) {
        // Of its own cause, maybe: the send's failure needn't be the hub's (RISA-6134).
        log(`whether later turns went past ${turnsOf(source)} can't be told, so they wait: ${messageOf(e)}`);
      }
    leaveBehind(source, runs);
  };
  /** SOURCE's turns stay unsent: what else has one of RUNS, those of them, waits too. */
  const leaveBehind = (source: Source, runs = runsOf(source)) => {
    const before = behind.get(sessionOf(source));
    behind.set(sessionOf(source), before === null || !runs ? null : new Set([...(before ?? []), ...runs]));
  };
  /** SOURCE under the name a file set aside has now; null where it can't be renamed: its thread's later turns wait (RISA-6124). */
  const renamed = async (source: Aside): Promise<Aside | null> => {
    const { oldStamp, ...now } = source;
    if (oldStamp === undefined) return source;
    const isRenamed = await attempt(async () => {
      await noting(source, () => {
        now.file = asidePath(source, oldStamp);
        renameSync(source.file, now.file);
      });
      return 0;
    }, turnsOf(source));
    if (isRenamed) return now;
    await holdBack(source);
    return null;
  };
  for (const [project, sessions] of dirs) {
    const file = join(sessions, ".headless");
    const who = `turns files of ${project} (${file})`;
    const list = () => {
      const scanned = projects.has(project);
      discoverTurns(project, sessions, { scanned, at, live, cursors, found: asides });
      return 0;
    };
    const isListed = await attempt(() => notes.noting(who, { project, file }, list), who, "not read");
    if (!isListed) unlisted.add(project);
  }
  const gone: Source[] = [];
  for (const [key, cursor] of [...cursors]) {
    if (live.has(key) || cursor.source?.aside) continue;
    const source = cursor.source;
    if (source && !settled(source)) continue;
    if (!source) cursors.delete(key);
    else if (!turnFilesOf(source)) gone.push(source);
    else
      await attempt(async () => {
        const had = notes.of(turnsOf(source));
        await noting(source, () =>
          setAside(key, cursor, { cursors, at }, (to) =>
            notes.move(turnsOf(source), { to: turnsOf(to), file: to.file, had }),
          ),
        );
        return 0;
      }, turnsOf(source));
  }
  // Tried again each scan; the file set aside, with its cursor, stays until it is done.
  for (const cursor of cursors.values())
    if (cursor.leftDraft && cursor.source)
      await attempt(
        async () => {
          dropLeftDraft(cursor);
          return 0;
        },
        `draft of ${cursor.source.project}/${cursor.source.session} (${cursor.leftDraft.file})`,
        "not removed",
      );

  // Each aside file's turns sent, then its sent draft cleared unless a live session holds its name
  // (the hub keeps one draft per session); a failure at either keeps the file and cursor (RISA-4307).
  // Only a live Codex source holds a name: a Claude one sends no drafts (RISA-4371).
  const liveSessions = new Map<string, Source>();
  for (const s of live.values()) if (turnFilesOf(s)) liveSessions.set(sessionOf(s), s);
  // Include newly renamed files and asides only a cursor names, after older files on disk.
  for (const [key, cursor] of cursors)
    if (cursor.source?.aside && !asides.has(key)) asides.set(key, { ...cursor.source, aside: true });
  for (const found of asides.values()) {
    // An older file may be in a folder that couldn't be listed.
    if (unlisted.has(found.project)) {
      leaveBehind(found);
      continue;
    }
    const source = await renamed(found);
    if (!source) continue;
    if (await mustWait(source)) {
      leaveBehind(source);
      continue;
    }
    await attempt(async () => {
      let n: number;
      try {
        n = await noting(source, () => publishOne(source, deps));
      } catch (e) {
        await holdBack(source);
        throw e;
      }
      const cursor = cursors.get(keyOf(source))!;
      // A sent or unknown draft (a cursor this run made: the hub may hold one) is cleared once.
      if (cursor.draft !== null) {
        // An unscanned project's live sessions are unknown: its draft waits for a scan.
        if (!settled(source)) return n;
        const holder = liveSessions.get(sessionOf(source));
        if (!holder) await clearDraft(source, cursor, deps);
        else {
          // The live session's own draft step, later this scan, clears the row or overwrites it (RISA-4371).
          const liveCursor = cursors.get(keyOf(holder));
          if (liveCursor && liveCursor.draft === null) liveCursor.draft = undefined;
        }
        cursor.draft = null;
      }
      if (cursor.leftDraft) return n;
      rmSync(source.file, { force: true });
      cursors.delete(keyOf(source));
      return n;
    }, turnsOf(source));
  }

  for (const source of gone)
    await attempt(async () => {
      const n = await noting(source, () => publishOne(source, deps));
      cursors.delete(keyOf(source));
      return n;
    }, turnsOf(source));

  for (const source of live.values()) {
    if (turnFilesOf(source) && (unlisted.has(source.project) || (await mustWait(source)))) continue;
    await attempt(() => noting(source, () => publishOne(source, deps)), turnsOf(source));
    if (turnFilesOf(source))
      await attempt(
        async () => {
          await publishDraft(source, deps);
          return 0;
        },
        `draft of ${source.project}/${source.session} (${ownFiles(source).draft(dirname(source.file), source.session)})`,
      );
  }
  notes.tellDue();
  return { sent, failed };
}
