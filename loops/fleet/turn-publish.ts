// The turn publisher (offload-hub-turns-2, RISA-4085): each live session's turns to the hub's
// turn log (store/hub-turns.ts), called by the state tender each scan with the activity rows its
// facts scan made.
//
// - publishTurns({ scanned, dirs, machine, cursors, call, read, log }): for each row of each
//   project in SCANNED ([project, rows][], as the tender's repoRows gives), its turn source: a
//   Codex row's (its `cli` codex) turns file, codexTurnsFile(join(DIRS's sessions folder of the
//   project, ".headless"), name), never its transcript; any other row's `transcript`. Each source
//   has a cursor in CURSORS, keyed by project, session and file: the byte offset read to and, per
//   run, the next n (turns numbered from 0 in the file's order within their run). A run first
//   met asks `turns.last` (CALL, as hub-ops.ts OPS takes it) and skips the turns already stored,
//   A Codex turn takes its line's own n (the driver's, offload-hub-turns-3) and the run's next n
//   moves past it; only an older, unnumbered line is numbered by its place.
//   so a restarted tender, its cursors fresh, sends nothing twice. New turns go to `turns.append`
//   as one call per read; the cursor moves only after it succeeds, so a failed call sends them
//   again at the next scan. A file shorter than its cursor is read afresh. A source no row names
//   this scan (its session gone, RISA-4231) is read once more from its cursor, which keeps the
//   source beside it, and its cursor dropped only after that send succeeds. A gone Codex
//   source's turns file is first renamed aside (`<name>.codex.turns.aside-<stamp>.jsonl`), so a
//   line the driver appends after it lands in a fresh turns file, and its draft file removed;
//   each scan, before the live sources, every aside file in DIRS's `.headless` folders (and
//   any a cursor names) is read from its cursor and removed after a good send, kept for the
//   next scan otherwise (RISA-4223). A line the driver had begun writing into the file at the
//   rename is still read: the read goes on until the file stops growing. A source's failure is
//   told to LOG and leaves the rest going. Returns { sent: turns sent, failed: sources that
//   failed }.
import { readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { codexFileOf, codexTurnsFile } from "../sessions/codex-driver-files.ts";
import { isCodex } from "../sessions/headless.ts";
import { transcriptTurns } from "../sessions/transcript-tail.ts";
import type { RunTurn } from "../sessions/transcript-tail.ts";

/** Where a source's turns are: its file and format, and the session they are published for. */
export type Source = { file: string; format: "claude" | "codex"; project: string; session: string };

/**
 * A source's place: the offset read to and each run's next n and highest n already stored, and
 * the source itself, so it can be read once more when its row is gone.
 */
export type Cursor = {
  offset: number;
  runs: Map<string, { next: number; stored: number }>;
  source?: Source & { aside?: boolean };
};

type Call = (op: string, args: any) => Promise<any>;
type Deps = {
  machine: string;
  cursors: Map<string, Cursor>;
  call: Call;
  read: typeof transcriptTurns;
  log: (line: string) => void;
};

/** What an aside turns file's name adds after the session's name. */
const ASIDE = ".codex.turns.aside-";

const keyOf = (s: Source) => `${s.project}\u0000${s.session}\u0000${s.file}`;

/** A row's turn source, or null when it has none. */
function sourceOf(row: any, project: string, sessions: string | undefined): Source | null {
  if (typeof row?.name !== "string") return null;
  const session = row.name;
  if (isCodex(row)) {
    if (!sessions) return null;
    return { file: codexTurnsFile(join(sessions, ".headless"), session), format: "codex", project, session };
  }
  if (typeof row?.transcript !== "string" || !row.transcript) return null;
  return { file: row.transcript, format: "claude", project, session };
}

/** One source's new turns sent; its cursor (in CURSORS at its key) moved after each good append. */
async function publishOne(
  source: Source & { aside?: boolean },
  { machine, cursors, call, read, log }: Deps,
): Promise<number> {
  const { file, format, project, session } = source;
  const key = keyOf(source);
  let sent = 0;
  for (;;) {
    let cursor = cursors.get(key) ?? { offset: 0, runs: new Map() };
    let got = read(file, { from: cursor.offset, format, log });
    if (got.end === cursor.offset && cursor.offset > 0 && shrunk(file, cursor.offset)) {
      // The file was replaced by a shorter one: read it afresh, its stored turns skipped.
      cursor = { offset: 0, runs: new Map() };
      got = read(file, { from: 0, format, log });
    }
    if (got.end === cursor.offset) {
      // Kept even with nothing read, so a source whose first turn comes just before it goes is read once more.
      cursors.set(key, { ...cursor, source });
      return sent;
    }
    const runs = new Map([...cursor.runs].map(([r, v]) => [r, { ...v }]));
    const turns: (RunTurn & { n: number })[] = [];
    for (const t of got.turns) {
      let run = runs.get(t.run);
      if (!run) {
        const stored = Number(await call("turns.last", { machine, project, session, run: t.run }));
        run = { next: 0, stored };
        runs.set(t.run, run);
      }
      const n = t.n ?? run.next;
      run.next = n + 1;
      if (n > run.stored) turns.push({ ...t, n });
    }
    if (turns.length)
      await call("turns.append", {
        machine,
        turns: turns.map(({ run, n, role, text, at }) => ({ project, session, run, n, role, text, at })),
      });
    cursors.set(key, { offset: got.end, runs, source });
    sent += turns.length;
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

/** A path beside FILE no file has yet, for SESSION's turns set aside. */
function asidePath(file: string, session: string): string {
  const stamp = String(Date.now());
  for (let i = 0; ; i++) {
    const path = codexFileOf(dirname(file), session, `turns.aside-${stamp}${i ? `-${i}` : ""}.jsonl`);
    try {
      statSync(path);
    } catch (e) {
      // fallback: no file there, so the path is free
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return path;
      throw e;
    }
  }
}

/**
 * A gone Codex session's turns file renamed aside, its cursor moved with it, and its draft file
 * removed; a missing turns file leaves only the cursor to drop.
 */
function setAside(key: string, cursor: Cursor, cursors: Map<string, Cursor>): void {
  const source = cursor.source!;
  const aside = asidePath(source.file, source.session);
  let moved = true;
  try {
    renameSync(source.file, aside);
  } catch (e) {
    // fallback: no turns file (never written, or already set aside) leaves nothing to read
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    moved = false;
  }
  rmSync(codexFileOf(dirname(source.file), source.session, "draft.json"), { force: true });
  cursors.delete(key);
  if (moved) {
    const asideSource = { ...source, file: aside, aside: true };
    cursors.set(keyOf(asideSource), { ...cursor, source: asideSource });
  }
}

/** Every aside turns file: those in DIRS's `.headless` folders, oldest first, then any only a cursor names. */
function asides(dirs: Map<string, string>, cursors: Map<string, Cursor>): (Source & { aside: true })[] {
  const found = new Map<string, Source & { aside: true }>();
  for (const [project, sessions] of dirs) {
    const headless = join(sessions, ".headless");
    let names: string[];
    try {
      names = readdirSync(headless);
    } catch (e) {
      // fallback: a project with no headless folder has no aside files
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    for (const name of names.filter((n) => n.includes(ASIDE) && n.endsWith(".jsonl")).sort()) {
      const source = {
        file: join(headless, name),
        format: "codex" as const,
        project,
        session: name.slice(0, name.lastIndexOf(ASIDE)),
        aside: true as const,
      };
      found.set(keyOf(source), source);
    }
  }
  for (const [key, cursor] of cursors)
    if (cursor.source?.aside && !found.has(key)) found.set(key, { ...cursor.source, aside: true });
  return [...found.values()];
}

/** Each scanned row's new turns sent to the hub's turn log, gone sources read once more; never throws. */
export async function publishTurns({
  scanned,
  dirs,
  machine,
  cursors,
  call,
  read = transcriptTurns,
  log = (line: string) => console.error(line),
}: {
  scanned: [string, any[]][];
  dirs: Map<string, string>;
  machine: string;
  cursors: Map<string, Cursor>;
  call: Call;
  read?: typeof transcriptTurns;
  log?: (line: string) => void;
}): Promise<{ sent: number; failed: number }> {
  const deps: Deps = { machine, cursors, call, read, log };
  let sent = 0;
  let failed = 0;
  const attempt = async (source: Source, what: () => Promise<number>) => {
    try {
      sent += await what();
    } catch (e) {
      failed++;
      log(
        `turns of ${source.project}/${source.session} (${source.file}) not sent, tried again next scan: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  const live = new Map<string, Source>();
  for (const [project, rows] of scanned)
    for (const row of rows) {
      const source = sourceOf(row, project, dirs.get(project));
      if (source) live.set(keyOf(source), source);
    }

  // Gone sources: a Codex one's turns file set aside, a Claude one's kept to read once more.
  const gone: Source[] = [];
  for (const [key, cursor] of [...cursors]) {
    if (live.has(key) || cursor.source?.aside) continue;
    const source = cursor.source;
    if (!source) cursors.delete(key);
    else if (source.format === "claude") gone.push(source);
    else
      await attempt(source, async () => {
        setAside(key, cursor, cursors);
        return 0;
      });
  }

  for (const source of asides(dirs, cursors))
    await attempt(source, async () => {
      const n = await publishOne(source, deps);
      rmSync(source.file, { force: true });
      cursors.delete(keyOf(source));
      return n;
    });

  for (const source of gone)
    await attempt(source, async () => {
      const n = await publishOne(source, deps);
      cursors.delete(keyOf(source));
      return n;
    });

  for (const source of live.values()) await attempt(source, () => publishOne(source, deps));
  return { sent, failed };
}
