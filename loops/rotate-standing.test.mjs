// `pnpm prd rotate` on a standing topic (RISA-952): its close when nothing
// runnable waits, against test-support/rotate-fixture.mjs's throwaway repo and stub claude.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import {
  git,
  plan,
  MERGED,
  main,
  loops,
  state,
  scripts,
  stubPid,
  run,
  backlog,
  start,
  until,
  liveSession,
  useRotateRepo,
} from "./test-support/rotate-fixture.mjs";

// The limits follow the load as this file starts, not only as the run did (RISA-994).
vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

describe("pnpm prd rotate on a standing topic (RISA-952)", () => {
  const registry = (items = "") => `# Backlog tracker

Intro.

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`fx\` | standing | — | — | a fixes topic |
| \`fy\` | standing | — | — | another fixes topic |
| \`w\` | — | — | — | a PRD |

## Items
${items}`;
  const item = (id, prd, status = "triaged", owner = "", type = "bug") => `
### ${id} · ${type} · Something

- status: ${status}
- prd: ${prd}
${owner ? `- owner: ${owner}\n` : ""}`;
  const fxDir = () => join(loops, "fx");
  const setUp = (items) => {
    writeFileSync(join(main, "plans/backlog.md"), registry(items));
    writeFileSync(join(main, "plans/fx-plan.md"), plan(MERGED));
    git(main, "add", "plans");
    git(main, "commit", "-q", "-m", "chore: registry");
    git(main, "worktree", "add", "-q", "-b", "prd/fx", fxDir(), "dev");
  };
  const fxSession = async () => {
    const s = start(
      "bash",
      [scripts("sessions/session.sh"), "prd-fx", "--", "x"],
      { STUB_MODE: "wait", STUB_NAME: "prd-fx" },
      fxDir(),
    );
    await until(() => existsSync(join(state, "ready")));
    return { s, pid: stubPid() };
  };
  // Two lanes: w's worktree (the other tests') takes one, fx the other.
  const caps = { RISA_MAX_PRDS: "2", RISA_FIXES_MIN: "3" };
  afterEach(() => {
    if (existsSync(fxDir())) git(main, "worktree", "remove", "--force", fxDir());
    if (git(main, "branch", "--list", "prd/fx")) git(main, "branch", "-D", "prd/fx");
    git(main, "rm", "-q", "plans/backlog.md", "plans/fx-plan.md");
    git(main, "commit", "-q", "-m", "chore: no registry");
  });

  it(
    "closes one whose waiting items are all blocked: rm runs, its session ends, none opens",
    async () => {
      // Landed (nothing past dev), one item: under the wave minimum (RISA-1658).
      setUp(idle());
      const { s } = await fxSession();
      const log = join(main, "..", "standing-run-log.jsonl");
      const r = run("commands/cli.ts", ["rotate", "fx"], { ...caps, RISA_RUN_LOG: log });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain(
        "Closing prd-fx instead of rotating: 1 waiting, under the wave minimum of 3",
      );
      expect(r.stdout).toContain("Removed fx");
      expect(r.stdout).not.toContain("Rotating prd-fx");
      expect(r.stdout).not.toContain("sessions/rotate-into.sh");
      expect((await s.done).code).toBe(143);
      expect(existsSync(fxDir())).toBe(false);
      // One rotate event: closed (RISA-1040).
      const events = readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      expect(events.filter((e) => e.kind === "rotate")).toEqual([
        expect.objectContaining({ topic: "fx", name: "prd-fx", outcome: "closed", midWave: false }),
      ]);
      // rm leaves a standing row standing, not done.
      expect(JSON.parse(backlog("prd", "list", "--json")).find((x) => x.topic === "fx").flags).toEqual([
        "standing",
      ]);
    },
    scaledWait(60_000),
  );

  it("rotates one with a runnable item as now", async () => {
    setUp(["B-1", "B-2", "B-3"].map((id) => item(id, "fx")).join(""));
    const { s, pid } = await fxSession();
    const r = run("commands/cli.ts", ["rotate", "fx"], caps);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Rotating prd-fx: pid ${pid} (from its record)`);
    expect(r.stdout).not.toContain("Closing");
    expect(existsSync(fxDir())).toBe(true);
    process.kill(pid, "SIGTERM");
    await s.done;
  });

  it("closes one whose three items are only two fixes and a feature (RISA-2285)", async () => {
    setUp(item("B-1", "fx") + item("B-2", "fx") + item("B-3", "fx", "triaged", "", "feature"));
    const { s } = await fxSession();
    const r = run("commands/cli.ts", ["rotate", "fx"], caps);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Closing prd-fx instead of rotating: 2 waiting");
    expect(r.stdout).toContain("under the wave minimum of 3");
    expect(r.stdout).not.toContain("Rotating prd-fx");
    expect((await s.done).code).toBe(143);
    expect(existsSync(fxDir())).toBe(false);
  });

  it("rotates one below the wave minimum on its go, spends the go and logs who and why (RISA-1658)", async () => {
    setUp(idle());
    const goes = join(loops, ".wave-go");
    mkdirSync(goes, { recursive: true });
    writeFileSync(join(goes, "fx.json"), JSON.stringify({ by: "user", why: "ship it", at: "x" }));
    const { s, pid } = await fxSession();
    const r = run("commands/cli.ts", ["rotate", "fx"], caps);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Rotating prd-fx: pid ${pid} (from its record)`);
    expect(existsSync(join(goes, "fx.json"))).toBe(false);
    expect(readFileSync(join(loops, ".dispatch.log"), "utf8")).toContain(
      "fx: a wave below the wave minimum on the user's go (ship it); the go is spent",
    );
    process.kill(pid, "SIGTERM");
    await s.done;
  });

  /** Nothing runnable: one item, under the wave minimum, while fy (four) waits. */
  const idle = () => item("B-1", "fx") + ["B-2", "B-3", "B-4", "B-5"].map((id) => item(id, "fy")).join("");
  const rotatesAsNow = async (args) => {
    const { s, pid } = await fxSession();
    const r = run("commands/cli.ts", ["rotate", "fx", ...args], caps);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Rotating prd-fx: pid ${pid} (from its record)`);
    expect(r.stdout).not.toContain("Closing");
    expect(existsSync(fxDir())).toBe(true);
    process.kill(pid, "SIGTERM");
    await s.done;
  };

  it("rotates mid-wave as now, though nothing runnable waits", async () => {
    setUp(idle());
    await rotatesAsNow(["--mid-wave", "--reason", "context"]);
  });

  it("rotates as now while the branch has code past its last landing", async () => {
    setUp(idle());
    writeFileSync(join(fxDir(), "fix.mjs"), "export {};\n");
    git(fxDir(), "add", "fix.mjs");
    git(fxDir(), "commit", "-q", "-m", "fix(fx): a slice's merge, not landed");
    await rotatesAsNow([]);
  });

  it("rotates as now while its wave's items are claimed in-progress, though none waits", async () => {
    setUp(item("B-1", "fx", "in-progress", "prd/fx"));
    await rotatesAsNow([]);
  });

  it("rotates a non-standing topic as now, with the registry there", async () => {
    setUp("");
    const { s, pid } = await liveSession();
    const r = run("commands/cli.ts", ["rotate", "w"], caps);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Rotating prd-w: pid ${pid} (from its record)`);
    expect(r.stderr).toBe("");
    process.kill(pid, "SIGTERM");
    await s.done;
  });
});
