// A folder's number counter: the highest number ever handed out there, kept as one empty file per
// number in `.seq.d/`, so a number is never used twice even after its own file is removed. The
// mailboxes, the notice board, the asks queue and the session requests number their files by it.
//
//   readSeq(dir)       the highest number handed out in DIR, 0 for none
//   raiseSeq(dir, n)   raises it to at least N, never lowering it
//   idOf(entry)        the number in an entry's id (`m12`: 12)
//
// `.seq`, a file holding one number, is the old form: read, and removed once passed.
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The number in an ENTRY's id, its one-letter prefix dropped. */
export const idOf = (entry: { id: string }): number => Number(String(entry.id).slice(1));

const SEQ_DIR = ".seq.d";
const LEGACY_SEQ = ".seq";

const errCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
const gone = (file: string): void => {
  try {
    unlinkSync(file);
  } catch (e) {
    if (errCode(e) !== "ENOENT") throw e;
  }
};

const readLegacySeq = (dir: string): number => {
  try {
    return Number(readFileSync(join(dir, LEGACY_SEQ), "utf8").trim()) || 0;
  } catch (e) {
    if (errCode(e) !== "ENOENT" && errCode(e) !== "ENOTDIR")
      console.error(`folder-seq: reading ${join(dir, LEGACY_SEQ)} failed: ${(e as Error).message}`);
    return 0;
  }
};

const seqMarks = (dir: string): number[] => {
  try {
    return readdirSync(join(dir, SEQ_DIR)).flatMap((n: string) => (/^\d+$/.test(n) ? [Number(n)] : []));
  } catch (e) {
    if (errCode(e) === "ENOENT") return [];
    throw e;
  }
};

/** The highest id number ever handed out in DIR (0 for none). */
export const readSeq = (dir: string): number => Math.max(0, readLegacySeq(dir), ...seqMarks(dir));

/**
 * Raise the high-water mark to at least N; never lowers it, whatever other
 * raises run alongside (each deletes only marks below its own, so the highest
 * mark survives).
 */
export function raiseSeq(dir: string, n: number): void {
  const marks = join(dir, SEQ_DIR);
  mkdirSync(marks, { recursive: true });
  writeFileSync(join(marks, String(n)), "");
  for (const m of seqMarks(dir)) if (m < n) gone(join(marks, String(m)));
  const legacy = readLegacySeq(dir);
  if (legacy && legacy <= n) gone(join(dir, LEGACY_SEQ));
}
