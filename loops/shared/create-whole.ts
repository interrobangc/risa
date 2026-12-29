// A file made whole or not at all, for a lock or a claim that others read while it is taken.
import { linkSync, unlinkSync, writeFileSync } from "node:fs";

/**
 * Creates FILE holding BODY whole, or throws EEXIST when it exists: written to a temp file and
 * linked into place, so a reader never sees it empty and takes it for a dead holder's.
 */
export function createWhole(file: string, body: string): void {
  const tmp = `${file}.${process.pid}.new`;
  writeFileSync(tmp, body);
  try {
    linkSync(tmp, file);
  } finally {
    unlinkSync(tmp);
  }
}
