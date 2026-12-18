// RISA-2511: rm run by a topic's own session from inside its worktree, when the row it
// marks done can't be written (RISA-2505's row_left exit), against test-support/rotate-fixture.mjs's
// throwaway repo, with the fixture's backlog tool failing that one `prd set`.
// Tests ./rm.sh
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  backlog,
  env,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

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
| \`rmo\` | — | — | — | landed, its row write works, rm from the main checkout |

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
  const flagsOf = (topic) =>
    JSON.parse(backlog("prd", "list", "--json")).find((r) => r.topic === topic).flags;

  beforeAll(() => {
    for (const [f, text] of Object.entries({
      "plans/backlog.md": REG,
      "plans/rlf-plan.md": plan(MERGED),
      "plans/rlo-plan.md": plan(MERGED),
      "plans/rmf-plan.md": plan(MERGED),
      "plans/rmo-plan.md": plan(MERGED),
    }))
      writeFileSync(join(main, f), text);
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "chore: fixture");
    const exclude = join(
      git(main, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      "info/exclude",
    );
    mkdirSync(join(exclude, ".."), { recursive: true });
    writeFileSync(exclude, "plans/rlf-*.md\nplans/rlo-*.md\nplans/rmf-*.md\nplans/rmo-*.md\n");
    // The injected fault: the fixture's backlog tool fails `prd set rlf|rmf flags=…`, and only that.
    tool = join(main, "backlog/backlog.mjs");
    original = readFileSync(tool, "utf8");
    const fail = `const __a = process.argv.slice(2);\nif (__a[0] === "prd" && __a[1] === "set" && ["rlf", "rmf"].includes(__a[2]) && __a[3]?.startsWith("flags=")) { console.error("injected: row write fails"); process.exit(1); }\n`;
    writeFileSync(tool, fail + original.replace(/^#!.*\n/, ""));
  }, scaledWait(60_000));
  afterAll(() => {
    if (original) writeFileSync(tool, original);
  });

  it("exits non-zero naming the row left not done, leaving its session up", () => {
    const dir = landed("rlf");
    const r = rmFromInside("rlf");
    expect(r.log).toMatch(/^rm [1-9]/m);
    expect(r.log).not.toContain("ended");
    expect(r.stderr).toMatch(/rlf's row isn't marked done/);
    expect(existsSync(dir)).toBe(false);
    expect(flagsOf("rlf")).not.toContain("done");
    // RISA-4435: the branch stays, so the dispatcher's landed guard keeps the topic down.
    expect(git(main, "branch", "--list", "prd/rlf")).not.toBe("");
  });

  it("with the row written, exits zero and ends its session", () => {
    const dir = landed("rlo");
    const r = rmFromInside("rlo");
    expect(r.stderr).toBe("");
    expect(r.log).toContain("ended");
    expect(existsSync(dir)).toBe(false);
    expect(flagsOf("rlo")).toContain("done");
  });

  // RISA-1976: from the main checkout, a row left planned after the removal exits non-zero too.
  it("from the main checkout, exits non-zero naming the row write when it fails, the worktree gone", () => {
    const dir = landed("rmf");
    const r = run("commands/rm.sh", ["rmf"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/prd set rmf flags=done`/);
    expect(existsSync(dir)).toBe(false);
    expect(flagsOf("rmf")).not.toContain("done");
    expect(git(main, "branch", "--list", "prd/rmf")).not.toBe("");
  });

  it("from the main checkout, exits zero with the row written", () => {
    const dir = landed("rmo");
    const r = run("commands/rm.sh", ["rmo"]);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(dir)).toBe(false);
    expect(flagsOf("rmo")).toContain("done");
  });
});
