// Files read over and over by one process that lives long (the state tender, RISA-6106): what a file held is kept
// by its stamp, so it is opened again only once it has changed. Every look still stats each file.
import { statSync } from "node:fs";
import { join } from "node:path";

/**
 * How old a write must be before its stamp is kept: one within the same tick of the disk's clock could leave
 * the same stamp, so a file just written is read until no later write can share its time.
 */
const SETTLED_MS = 5_000;

/** What changes with every write of the file F, whichever release writes it, and whether the last is settled. */
export const stampOf = (f: string): { stamp: string; settled: boolean } => {
  const { ino, mtimeMs, size } = statSync(f);
  return { stamp: `${ino}:${mtimeMs}:${size}`, settled: Date.now() - mtimeMs > SETTLED_MS };
};

/** What each of FILES in DIR holds, by READ, null for none: asked of READ only for one that changed since the last look. */
export type KeptFolder<T extends object> = (
  dir: string,
  files: string[],
  read: (file: string) => T | null,
) => (T | null)[];

/**
 * A reader that keeps what it read for its caller's life, folder by folder; a file a look doesn't name is forgotten.
 * What it gives is shared by every look, so it is frozen: a caller that changes it makes its own copy.
 */
export function keptFolder<T extends object>(): KeptFolder<T> {
  const folders = new Map<string, Map<string, { stamp: string; value: T }>>();
  return (dir, files, read) => {
    const before = folders.get(dir);
    const kept: NonNullable<typeof before> = new Map();
    folders.set(dir, kept);
    return files.map((file) => {
      let seen: ReturnType<typeof stampOf> | null = null;
      try {
        // Stamped before it is read: one written meanwhile is read again next time.
        seen = stampOf(join(dir, file));
      } catch {
        // fallback: READ meets the same fault, or finds no file, and says so in its own words
      }
      const known = before?.get(file);
      if (known && known.stamp === seen?.stamp) {
        kept.set(file, known);
        return known.value;
      }
      const value = read(file);
      if (value && seen?.settled) kept.set(file, { stamp: seen.stamp, value: Object.freeze(value) });
      return value;
    });
  };
}
