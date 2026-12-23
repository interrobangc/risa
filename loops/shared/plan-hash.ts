// The hash of a plan's text a design review's go is bound to. Rows written by every release hold it, so
// its bytes never change.
import { createHash } from "node:crypto";

/** The first 12 hex digits of TEXT's sha256. */
export const planHash = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 12);
