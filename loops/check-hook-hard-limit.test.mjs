// check-hook.sh's changed tests past the check's hard limit (RISA-4640): those that fit run, the
// rest are named as left to the wave's CI run. The cases run concurrently, each on its own copy of
// the sample repo built once, as check-hook-cap's do.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { sampleData } from "./sample-project/repo.mjs";
import { makeTemplate, named, packRepo, useHookCases } from "./test-support/check-hook-fixture.ts";
import { runShort } from "./test-support/test-temp.mjs";

const { root, lane, warm } = useHookCases("check-hook.sh");

describe.concurrent("changed tests estimated past the hard limit (RISA-4640)", () => {
  // Slice 1 changes seven tests; its Check field names an eighth, and src/z.test.mjs is affected too.
  const CHECK = "src/c.test.mjs";
  const FAR = "src/z.test.mjs";
  const CHANGED = Array.from({ length: 7 }, (_, i) => `src/t${i}.test.mjs`);
  const PICKED = [CHECK, ...CHANGED, FAR];
  const PLAN = `# T plan\n\n## Slice 1: many changed tests\n\nStack: no · Reads: a · Tests: unit · Check: ${CHECK}\n`;
  // Stands in for `vitest related`: its `list --changed` prints $STUB_LIST, a plain `list` a test of
  // each file it is given, and a run echoes its files.
  const RELATED = [
    "#!/bin/sh",
    'if [ "$2" = list ] && [ "$4" != --changed ]; then shift 2; for f; do echo "[tools:unit] $f > a test"; done; exit 0; fi',
    'if [ "$2" = list ]; then echo "$STUB_LIST" | tr , "\\n" | sed "s/^/[tools:unit] /"; exit 0; fi',
    "shift 3",
    'echo "affected: $*"',
    "",
  ].join("\n");
  // Five passing runs of ten files in 600 s at a load of 10: a file takes 60 s, so the Check file
  // and the seven changed tests 480 s, past the time gate's cutoff (360 s).
  const LOG =
    "2026-11-01T10:00:00Z\twt\tpart/x/1\tslice\t\t600\t10\t10\t0\t10\t\t\t\t\t\t\tok\tstatic:0,unit:600\n";
  let base;
  const env = (limit) => ({
    STUB_LIST: PICKED.join(","),
    RISA_CHECK_LOG: join(root, "check-log"),
    RISA_CHECK_LIMIT: limit,
    RISA_CHECK_BUDGET_LOAD: "10",
  });

  beforeAll(() => {
    const repo = join(root, "repo");
    const git = (...a) => {
      const r = runShort("git", ["-C", repo, ...a], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
      return r.stdout.trim();
    };
    makeTemplate(repo, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": PLAN,
        "related.sh": RELATED,
        ...Object.fromEntries(PICKED.map((f) => [f, "// a test\n"])),
      },
    });
    const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
    Object.assign(cfg.commands, {
      staticCheck: "true",
      testFile: "echo test file:",
      affectedTests: "sh related.sh vitest related --run",
    });
    writeFileSync(join(repo, "risa.json"), JSON.stringify(cfg));
    git("commit", "-qam", "config");
    base = git("rev-parse", "HEAD");
    git("checkout", "-q", "-B", "part/t/1");
    for (const f of CHANGED) writeFileSync(join(repo, f), "// a test, changed\n");
    git("commit", "-qam", "the slice");
    packRepo(repo);
    writeFileSync(join(root, "check-log"), LOG.repeat(5));
    warm(root, ["slice", base, "0"], { branch: "part/t/1", env: env("300") });
  });

  it.for([
    // 60 s for the Check file, then four changed tests
    ["runs those that fit and names the rest, capped", "300", CHANGED.slice(0, 4)],
    ["runs the Check file though it doesn't fit, and no changed test", "50", []],
    ["runs them all past the cutoff but within the hard limit", "1200", CHANGED],
  ])("%s", async ([_what, limit, kept], context) => {
    const { dir, state, on } = lane(context, root);
    const counts = join(dir, "counts");
    const r = await on("part/t/1", ["slice", base, "0"], {
      ...env(limit),
      RISA_CHECK_CAPPED: join(dir, "capped"),
      RISA_CHECK_FILES: "9",
      RISA_CHECK_COUNTS: counts,
    });
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toEqual([CHECK, ...kept]);
    const told = named(readFileSync(join(state, "notes"), "utf8"));
    expect(PICKED.filter((f) => told.includes(f))).toEqual([
      ...CHANGED.filter((f) => !kept.includes(f)),
      FAR,
    ]);
    expect(existsSync(join(dir, "capped"))).toBe(true);
    expect(readFileSync(counts, "utf8")).toBe(`${1 + kept.length}\n`);
  });
});
