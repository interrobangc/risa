// RISA-2511: rm run by a topic's own session from inside its worktree, when the row it
// marks done can't be written (RISA-2505's row_left exit), against test-support/rotate-fixture.mjs's
// throwaway repo, with the fixture's backlog tool failing that one `prd set`.
// Tests ./rm.sh
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import {
  run,
  git,
  plan,
  MERGED,
  root,
  main,
  loops,
  env,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

// Node's own require: the runner must load the command outside Vitest's module runner.
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../../backlog/test-backlog-inproc.mjs");

describe("rm from inside its own topic when its row can't be marked done", () => {
  // A claude stand-in under session.sh: runs rm from its cwd, then notes rm's code.
  const SELF_STUB = `#!/usr/bin/env bash
trap 'echo ended >> "$STUB_STATE/log"; exit 143' TERM
mkdir -p "$STUB_STATE"
bash "$RM_SH" "$RM_NAME" > "$STUB_STATE/rm.out" 2> "$STUB_STATE/rm.err" &
wait $!
echo "rm $?" >> "$STUB_STATE/log"
`;
  const REG = `# Backlog tracker

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`rlf\` | — | — | — | landed, its row write fails |
| \`rlo\` | — | — | — | landed, its row write works |
| \`rmf\` | — | — | — | landed, its row write fails, rm from the main checkout |

## Items
`;
  let tool = "";
  let original = "";
  /** prd/<topic>, merged into dev, with the store's plan file beside its plan, excluded from git. */
  const landed = (topic) => {
    const dir = join(loops, topic);
    git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
    writeFileSync(join(dir, `plans/${topic}-prd.md`), "# PRD\n");
    return dir;
  };
  /** Its session (session.sh prd-<topic>) running rm from inside; the stub's log and rm's output. */
  const rmFromInside = (topic) => {
    const bin = testTempDir("rm-row-left-");
    const stub = join(bin, "claude-stub");
    writeFileSync(stub, SELF_STUB);
    chmodSync(stub, 0o755);
    const state = join(root, "state");
    runGroup("bash", [join(main, "loops/sessions/session.sh"), `prd-${topic}`, "--", "x"], {
      cwd: join(loops, topic),
      encoding: "utf8",
      env: { ...env, RISA_CLAUDE_BIN: stub, RM_SH: join(main, "loops/commands/rm.sh"), RM_NAME: topic },
    });
    const read = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), "utf8") : "");
    return { log: read("log"), stdout: read("rm.out"), stderr: read("rm.err") };
  };
  const flagsOf = async (topic) => {
    const r = await runInProc(tool, ["prd", "list", "--json"], { cwd: main, env });
    expect(r.status, r.err).toBe(0);
    return JSON.parse(r.out).find((row) => row.topic === topic).flags;
  };

  beforeAll(() => {
    for (const [f, text] of Object.entries({
      "plans/backlog.md": REG,
      "plans/rlf-plan.md": plan(MERGED),
      "plans/rlo-plan.md": plan(MERGED),
      "plans/rmf-plan.md": plan(MERGED),
    }))
      writeFileSync(join(main, f), text);
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "chore: fixture");
    const exclude = join(
      git(main, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      "info/exclude",
    );
    mkdirSync(join(exclude, ".."), { recursive: true });
    writeFileSync(exclude, "plans/rlf-*.md\nplans/rlo-*.md\nplans/rmf-*.md\n");
    // The injected fault: the fixture's backlog tool fails `prd set rlf|rmf flags=…`, and only that.
    tool = join(main, "loops/commands/backlog-front.ts");
    original = readFileSync(tool, "utf8");
    const fail = `const __a = process.argv.slice(2);\nif (__a[0] === "prd" && __a[1] === "set" && ["rlf", "rmf"].includes(__a[2]) && __a[3]?.startsWith("flags=")) { console.error("injected: row write fails"); process.exit(1); }\n`;
    writeFileSync(tool, fail + original.replace(/^#!.*\n/, ""));
  }, scaledWait(60_000));
  afterAll(() => {
    if (original) writeFileSync(tool, original);
  });

  it("exits non-zero naming the row left not done, leaving its session up", async () => {
    const dir = landed("rlf");
    const r = rmFromInside("rlf");
    expect(r.log).toMatch(/^rm [1-9]/m);
    expect(r.log).not.toContain("ended");
    expect(r.stderr).toMatch(/rlf's row isn't marked done/);
    expect(existsSync(dir)).toBe(false);
    expect(await flagsOf("rlf")).not.toContain("done");
    // RISA-4435: the branch stays, so the dispatcher's landed guard keeps the topic down.
    expect(git(main, "branch", "--list", "prd/rlf")).not.toBe("");
  });

  it("with the row written, exits zero and ends its session", async () => {
    const dir = landed("rlo");
    const r = rmFromInside("rlo");
    expect(r.stderr).toBe("");
    expect(r.log).toContain("ended");
    expect(existsSync(dir)).toBe(false);
    expect(await flagsOf("rlo")).toContain("done");
  });

  // RISA-1976: from the main checkout, a row left planned after the removal exits non-zero too (written: rm-done.test.mjs).
  it("from the main checkout, exits non-zero naming the row write when it fails, the worktree gone", async () => {
    const dir = landed("rmf");
    const r = run("commands/rm.sh", ["rmf"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/prd set rmf flags=done`/);
    expect(existsSync(dir)).toBe(false);
    expect(await flagsOf("rmf")).not.toContain("done");
    expect(git(main, "branch", "--list", "prd/rmf")).not.toBe("");
  });
});
