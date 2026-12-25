// `risa rotate <topic> --park` (./rotate.sh; RISA-5240, RISA-5242): an idle lane gives up its place and keeps its
// work, against test-support/rotate-park-fixture.mjs's topic. Its refusals are rotate-park-refused.test.mjs's.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  git,
  main,
  root,
  run,
  scripts,
  sessions,
  backlog,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";
import { origin, pkDir, setUp, useParkTopic } from "../test-support/rotate-park-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();
useParkTopic();

describe("risa rotate --park", () => {
  it(
    "pushes the branch, removes the worktree keeping the branch, ends the session and logs it",
    async () => {
      const { s, tip } = await setUp();
      const log = join(root, "park-run-log.jsonl");
      const r = run("commands/cli.ts", ["rotate", "pk", "--park", "--reason", "it waits on a9"], {
        RISA_RUN_LOG: log,
      });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("Parking prd-pk: it waits on a9.");
      expect((await s.done).code).toBe(143);
      expect(existsSync(pkDir())).toBe(false);
      // Nothing is lost: the branch is here and on origin, at the commit it had.
      expect(git(main, "rev-parse", "prd/pk")).toBe(tip);
      expect(git(origin(), "rev-parse", "prd/pk")).toBe(tip);
      // Its record goes once it has ended.
      expect(existsSync(join(sessions, "prd-pk.json"))).toBe(false);
      // Not done, and nothing of its row changed: the pick starts it again on the branch.
      const row = JSON.parse(backlog("prd", "list", "--json")).find((x) => x.topic === "pk");
      expect(row.flags).toEqual([]);
      const events = readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      expect(events.filter((e) => e.kind === "rotate")).toEqual([
        expect.objectContaining({ topic: "pk", name: "prd-pk", outcome: "parked", reason: "it waits on a9" }),
      ]);
    },
    scaledWait(60_000),
  );

  it(
    "cut off once the worktree is gone, still ends the session and says what clears the rest",
    async () => {
      const { s, tip } = await setUp();
      // The branch's step, rm's last, fails.
      const step = scripts("commands/rm-fate.ts");
      const kept = readFileSync(step, "utf8");
      writeFileSync(step, "process.exit(3);\n");
      try {
        const r = run("commands/cli.ts", ["rotate", "pk", "--park"]);
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stderr).toContain("pk's worktree is gone, but rm stopped after it");
        expect((await s.done).code).toBe(143);
      } finally {
        writeFileSync(step, kept);
      }
      expect(existsSync(pkDir())).toBe(false);
      expect(git(origin(), "rev-parse", "prd/pk")).toBe(tip);
      expect(git(main, "rev-parse", "prd/pk")).toBe(tip);
      expect(existsSync(join(sessions, "prd-pk.json"))).toBe(false);
    },
    scaledWait(60_000),
  );
});
