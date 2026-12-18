// A quick check gives its verdict on the commit it names, never on a tree that moved while it ran
// (RISA-4452): the lint and tests read the working tree, so an edit made while the check waited
// for its lease once failed it, reported as failed on the clean commit. Each case runs `risa check
// --quick` through the front door in a temp project (test-support/arms-record.ts), its lease a stub
// that edits or commits in the worktree before it ends; the case checks the exit code and the
// record left (where ./lib.sh's checked_file puts it, and its check_base the base it names), as
// data. No output is compared as text.
// Tests ../commands/arms-checkout.ts
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SAMPLE, gitDir, runs } from "../test-support/arms-record.ts";
import { scaledWait } from "../test-support/test-limits.mjs";

/** @typedef {import("../test-support/arms-record.ts").Case} Case */
/** @typedef {import("../test-support/arms-record.ts").Project} Project */

/** The record check writes in the topic's worktree, null when there is none. */
const record = (/** @type {Project} */ f) => {
  const file = join(gitDir(join(f.repo, ".loops/t")), `${SAMPLE.name}-checked`);
  return JSON.stringify(existsSync(file) ? readFileSync(file, "utf8").trim() : null);
};

/** A quick check in the topic's worktree, its lease stub run as STUB_LEASE says. */
const quick = (/** @type {string} */ name, /** @type {string} */ lease) =>
  /** @type {[string, Case]} */ ([
    "check",
    {
      name,
      args: ["check", "--quick", "a why"],
      at: "wt",
      frontOnly: true,
      env: () => ({ STUB_LEASE: lease }),
      after: record,
    },
  ]);

describe("a quick check whose tree moves while it runs", () => {
  it(
    "records nothing and refuses rather than failing the named commit; an unmoved tree records it",
    async () => {
      const { seen } = await runs([
        quick("an edit, the tests failing", "edit-3"),
        quick("an edit, the tests passing", "edit-0"),
        quick("a commit, the tests passing", "commit-0"),
        quick("no move", "0"),
      ]);
      const got = seen.map((s) => [s.code, JSON.parse(s.after)]);
      expect(got).toEqual([
        [1, null],
        [1, null],
        [1, null],
        [0, "<topic> quick <trunk> a why"],
      ]);
    },
    scaledWait(60_000),
  );
});
