// The landing queue over one JSON file (landing-queue): the test seam of the wait
// (loops/landing/land-queue-wait.ts), for tests that start landings as processes, where a PGlite
// folder is one process's. Never a fallback: only RISA_LAND_QUEUE_FILE selects it, and no
// doc, prompt or config names it.
//
//   fileCall(file) → (op, args) answers as hubCall does for landing.edit, landing.list and
//   notes.add, running loops/landing/land-queue.ts's sweep and edits as loops/store/hub-ops.mjs does,
//   synchronously, under a lock directory beside FILE (`<file>.lock`). The file:
//   { seq, entries, notes }: ids from SEQ, each sweep note and notes.add appended to NOTES
//   ({ id, project, text, at }). A missing file is an empty queue.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { NOTE_MAX } from "../store/hub-ops.mjs";
import { EDITS, capMs, noteText, order, sweep } from "./land-queue.ts";
import type { QueueEntry } from "./land-queue.ts";

/** The file: ids from SEQ, the entries, the notes. */
type QueueFile = {
  seq: number;
  entries: QueueEntry[];
  notes: { id: number; project: string; text: string; at: string }[];
};

/** A lock older than this is a dead holder's, and is taken over. */
const STALE_MS = 30_000;

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Run FN holding FILE's lock directory. */
function locked<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > STALE_MS) rmSync(lock, { recursive: true, force: true });
      } catch {
        // fallback: another process removed the stale lock first (a lost race); try again
      }
      pause(10);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** FILE's state; a missing file is an empty queue. */
function load(file: string): QueueFile {
  let raw: any;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") raw = {};
    else throw e;
  }
  return {
    seq: Number(raw.seq) || 0,
    entries: Array.isArray(raw.entries) ? raw.entries : [],
    notes: Array.isArray(raw.notes) ? raw.notes : [],
  };
}

function save(file: string, state: QueueFile) {
  const tmp = `${file}.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

const projectOf = (name: string, a: any): string => {
  if (typeof a?.project !== "string" || !a.project) throw new Error(`${name}: no project`);
  return a.project;
};
const nowOf = (a: any): number => (a?.now === undefined ? Date.now() : Date.parse(a.now));
const addNote = (state: QueueFile, project: string, text: string, at: number): number => {
  const id = (state.notes.at(-1)?.id ?? 0) + 1;
  state.notes.push({ id, project, text, at: new Date(at).toISOString() });
  return id;
};

/** A call with hubCall's shape over FILE. */
export function fileCall(file: string): (op: string, args?: any) => any {
  return (op: string, args?: any) => {
    if (op === "landing.list") {
      const project = projectOf(op, args);
      const { entries } = load(file);
      const mine = entries.filter((e) => e.project === project);
      return sweep(mine, nowOf(args), { cap: capMs() }).entries;
    }
    if (op === "notes.add") {
      const project = projectOf(op, args);
      const text = String(args?.text ?? "").trim();
      if (!text) throw new Error("notes.add: a note needs a text");
      return locked(file, () => {
        const state = load(file);
        const id = addNote(state, project, text.slice(0, NOTE_MAX), Date.now());
        save(file, state);
        return id;
      });
    }
    if (op !== "landing.edit") throw new Error(`no hub operation ${JSON.stringify(op)} in the queue file`);
    const fn = Object.hasOwn(EDITS, args?.edit) ? EDITS[args.edit as keyof typeof EDITS] : null;
    if (!fn)
      throw new Error(`landing.edit: no edit ${JSON.stringify(args?.edit)} (join, renew, commit, leave)`);
    const project = projectOf(op, args);
    const now = nowOf(args);
    return locked(file, () => {
      const state = load(file);
      const others = state.entries.filter((e) => e.project !== project);
      const swept = sweep(
        state.entries.filter((e) => e.project === project),
        now,
        { cap: capMs() },
      );
      const { entries, result } = fn(swept.entries, { ...args.args, project }, now);
      let id = result?.id ?? null;
      const mine = entries.map((e) => {
        if (e.id != null) return e;
        id = ++state.seq;
        return { ...e, id };
      });
      const next = order(swept.entries)[0] ?? null;
      for (const n of swept.notes)
        addNote(state, project, noteText({ entry: n.entry, why: n.why, next, max: NOTE_MAX }), now);
      state.entries = [...others, ...mine];
      save(file, state);
      return result && "id" in result ? { ...result, id } : result;
    });
  };
}
