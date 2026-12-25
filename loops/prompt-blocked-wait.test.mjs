// The orchestrator's blocked-by-another-PRD wait is declared (RISA-2293): its bullet
// (roles/words/orchestrator.md) names a `job watch --for commit:` telling this topic's
// orchestrator, never a hand-written wait. Rendered on a throwaway sample repo.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { makeRepo } from "./sample-project/repo.mjs";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { removeTemp, tempDir } from "./test-support/test-temp.mjs";
import { childEnv } from "./test-support/test-env.mjs";

const root = realpathSync(tempDir("prompt-blocked-wait-"));
afterAll(() => removeTemp(root));

const main = join(root, "main");
const PLAN = "# Plan: sample\n\n## Slice 1: One\n\nStack: no · Reads: none · Tests: unit\n";
makeRepo(main, {
  files: { "work/plans/sample-plan.md": PLAN, "work/plans/sample-prd.md": "# PRD: sample\n" },
});
// The topic's row is read by backlog/, beside loops/ as in an install.
copyBacklog(main);

describe("the orchestrator's blocked-by-another-PRD bullet", () => {
  it("declares its wait on the commit, telling this topic's orchestrator", () => {
    const r = spawnSync("bash", [join(main, "loops/prompt.sh"), "orchestrator", "sample"], {
      cwd: main,
      encoding: "utf8",
      env: childEnv({
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        RISA_MACHINE_CONFIG: "",
        RISA_JOBS_DIR: join(root, "jobs"),
      }),
    });
    expect(r.status, r.stderr).toBe(0);
    const bullet = r.stdout
      .split("\n")
      .find((l) => l.startsWith("- When a slice is blocked by another PRD's work"));
    expect(bullet).toBeDefined();
    // With its two names (RISA-5239): a bare wait quiets no stuck alarm.
    expect(bullet).toContain("job watch --for commit:<text> --tell orchestrator:sample --blocked");
    expect(bullet).toContain("--meanwhile");
  });
});
