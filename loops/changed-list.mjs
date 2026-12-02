// Vitest's VCS provider for a list of changed files (RISA-1474): check-hook.sh's
// related_tests runs `vitest list --filesOnly --changed <file>
// --experimental.vcsProvider <this file>` for a slice that merged the trunk, whose
// own changes are fewer than the diff since its base. `vitest list` takes no
// --related, so the changed files come through --changed: the path of a file
// holding them, one a line, which this reads, each resolved against Vitest's root
// (Vitest matches absolute module ids, as its own git provider gives them).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export default {
  /** @param {{ root: string, changedSince?: string | boolean }} options */
  findChangedFiles({ root, changedSince }) {
    if (typeof changedSince !== "string") return [];
    return readFileSync(changedSince, "utf8")
      .split("\n")
      .filter((f) => f !== "")
      .map((f) => resolve(root, f));
  },
};
