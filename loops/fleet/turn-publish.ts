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
//   so a restarted tender, its cursors fresh, sends nothing twice. New turns go to `turns.append`
//   as one call per read; the cursor moves only after it succeeds, so a failed call sends them
//   again at the next scan. A file shorter than its cursor is read afresh. Cursors of sources no
//   row names are dropped. A source's failure is told to LOG and leaves the rest going. Returns
//   { sent: turns sent, failed: sources that failed }.
import { statSync } from "node:fs";
import { join } from "node:path";
import { codexTurnsFile } from "../sessions/codex-driver-files.ts";
import { isCodex } from "../sessions/headless.ts";
import { transcriptTurns } from "../sessions/transcript-tail.ts";
import type { RunTurn } from "../sessions/transcript-tail.ts";

/** A source's place: the offset read to and each run's next n and highest n already stored. */
export type Cursor = { offset: number; runs: Map<string, { next: number; stored: number }> };

type Call = (op: string, args: any) => Promise<any>;

/** A row's turn source: its file and format, or null when it has none. */
function sourceOf(row: any, sessions: string | undefined) {
  if (isCodex(row)) {
    if (!sessions || typeof row.name !== "string") return null;
    return { file: codexTurnsFile(join(sessions, ".headless"), row.name), format: "codex" as const };
  }
  if (typeof row?.transcript !== "string" || !row.transcript) return null;
  return { file: row.transcript, format: "claude" as const };
}

/** One source's new turns sent; the cursor (in CURSORS at KEY) moved after each good append. */
async function publishOne(
  {
    key,
    file,
    format,
    project,
    session,
  }: { key: string; file: string; format: "claude" | "codex"; project: string; session: string },
  {
    machine,
    cursors,
    call,
    read,
    log,
  }: {
    machine: string;
    cursors: Map<string, Cursor>;
    call: Call;
    read: typeof transcriptTurns;
    log: (line: string) => void;
  },
): Promise<number> {
  let sent = 0;
  for (;;) {
    let cursor = cursors.get(key) ?? { offset: 0, runs: new Map() };
    let got = read(file, { from: cursor.offset, format, log });
    if (got.end === cursor.offset && cursor.offset > 0 && shrunk(file, cursor.offset)) {
      // The file was replaced by a shorter one: read it afresh, its stored turns skipped.
      cursor = { offset: 0, runs: new Map() };
      got = read(file, { from: 0, format, log });
    }
    if (got.end === cursor.offset) return sent;
    const runs = new Map([...cursor.runs].map(([r, v]) => [r, { ...v }]));
    const turns: (RunTurn & { n: number })[] = [];
    for (const t of got.turns) {
      let run = runs.get(t.run);
      if (!run) {
        const stored = Number(await call("turns.last", { machine, project, session, run: t.run }));
        run = { next: 0, stored };
        runs.set(t.run, run);
      }
      const n = run.next++;
      if (n > run.stored) turns.push({ ...t, n });
    }
    if (turns.length)
      await call("turns.append", {
        machine,
        turns: turns.map(({ run, n, role, text, at }) => ({ project, session, run, n, role, text, at })),
      });
    cursors.set(key, { offset: got.end, runs });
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

/** Each scanned row's new turns sent to the hub's turn log; never throws. */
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
  const seen = new Set<string>();
  let sent = 0;
  let failed = 0;
  for (const [project, rows] of scanned)
    for (const row of rows) {
      const source = sourceOf(row, dirs.get(project));
      if (!source) continue;
      const key = `${project}\u0000${row.name}\u0000${source.file}`;
      seen.add(key);
      try {
        sent += await publishOne(
          { key, ...source, project, session: row.name },
          { machine, cursors, call, read, log },
        );
      } catch (e) {
        failed++;
        log(
          `turns of ${project}/${row.name} (${source.file}) not sent, tried again next scan: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  for (const key of [...cursors.keys()]) if (!seen.has(key)) cursors.delete(key);
  return { sent, failed };
}
