// The landing journal's record files: one JSON record per branch in the .landing
// folder, read and written atomically. The journal store (journal-store.ts) is the
// only caller; land-journal.ts (the CLI) imports only the type.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type JournalRecord = {
  branch?: string;
  path?: string;
  tip?: string;
  step?: string;
  [key: string]: unknown;
};
/** The record in FILE, or null when there is none or it can't be read. */
export function readRecord(file: string): JournalRecord | null {
  try {
    const r = JSON.parse(readFileSync(file, "utf8"));
    return r && typeof r === "object" && !Array.isArray(r) ? r : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`land-journal: reading ${file} failed: ${(e as Error).message}`);
    return null;
  }
}

/**
 * The record in FILE, or null when there is none; a record there that can't be read
 * throws (the journal store's get: never "no landing").
 */
export function loadRecord(file: string): JournalRecord | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`the landing journal ${file} can't be read (${(e as Error).message})`, { cause: e });
  }
  let r: unknown;
  try {
    r = JSON.parse(text);
  } catch (e) {
    throw new Error(`the landing journal ${file} isn't JSON (${(e as Error).message})`, { cause: e });
  }
  if (!r || typeof r !== "object" || Array.isArray(r))
    throw new Error(`the landing journal ${file} holds no record`);
  return r as JournalRecord;
}

/** NEXT written to FILE atomically (a temp file renamed in). */
function writeRecord(file: string, next: JournalRecord): JournalRecord {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
  renameSync(tmp, file);
  return next;
}

/**
 * Record STEP in FILE, with extra fields, atomically (a temp file renamed in).
 */
export function recordStep(
  file: string,
  step: string,
  fields: { [key: string]: unknown } = {},
  now: Date = new Date(),
): JournalRecord {
  const before = readRecord(file) ?? { started: now.toISOString() };
  return writeRecord(file, { ...before, ...fields, step, at: now.toISOString() });
}

/** Add FIELDS to the record in FILE, its step left as it is, atomically. */
export function noteRecord(
  file: string,
  fields: { [key: string]: unknown },
  now: Date = new Date(),
): JournalRecord {
  return writeRecord(file, { ...(readRecord(file) ?? { started: now.toISOString() }), ...fields });
}

/** Every record in DIR (each *.json), with its file. */
export function listRecords(dir: string): (JournalRecord & { file: string })[] {
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((f: string) => f.endsWith(".json"))
      .sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`land-journal: listing ${dir} failed: ${(e as Error).message}`);
    return [];
  }
  return names.flatMap((f) => {
    const r = readRecord(join(dir, f));
    return r ? [{ ...r, file: join(dir, f) }] : [];
  });
}
