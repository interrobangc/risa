// finding-key.mjs: part of `ci` (ci.mjs has the map). A failure's name for itself: its key,
// stable across runs, and the mark that carries it in a backlog item's notes. Filed items hold
// the mark, so neither may change.
import { createHash } from "node:crypto";

/** The stable key of a failing test, a whole file, or a job. */
export const findingKey = (/** @type {{ file?: string | null, name?: string | null, job?: string }} */ f) =>
  f.file
    ? createHash("sha256")
        .update(`${f.file}\0${f.name ?? ""}`)
        .digest("hex")
        .slice(0, 12)
    : `job-${f.job}`;

export const keyMark = (/** @type {string} */ key) => `[ci-key ${key}]`;
