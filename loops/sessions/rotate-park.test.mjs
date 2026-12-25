// `risa rotate <topic> --park` (./rotate.sh; RISA-5240, RISA-5242): an idle lane gives up its place and keeps its
// work, against test-support/rotate-fixture.mjs's throwaway repo and stub claude. Every topic is made up.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import {
  git,
  plan,
  MERGED,
  main,
  loops,
  root,
  state,
  scripts,
  stubPid,
  run,
  backlog,
  start,
  until,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

describe("risa rotate --park", () => {
  const registry = `# Backlog tracker

Intro.

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`pk\` | — | — | — | a PRD |
| \`w\` | — | — | — | a PRD |

## Items

### B-1 · feature · Something

- status: triaged
- prd: pk
`;
  const pkDir = () => join(loops, "pk");
  const origin = () => join(root, "origin.git");
  /** A topic with a commit of its own not landed, its session live, and an origin to push to. */
  const setUp = async () => {
    writeFileSync(join(main, "plans/backlog.md"), registry);
    writeFileSync(join(main, "plans/pk-plan.md"), plan(MERGED));
    git(main, "add", "plans");
    git(main, "commit", "-q", "-m", "chore: registry");
    git(root, "init", "-q", "--bare", origin());
    git(main, "remote", "add", "origin", origin());
    git(main, "worktree", "add", "-q", "-b", "prd/pk", pkDir(), "dev");
    writeFileSync(join(pkDir(), "lamp.txt"), "lit\n");
    git(pkDir(), "add", "lamp.txt");
    git(pkDir(), "commit", "-q", "-m", "feat: the lamp (B-1)");
    const s = start(
      "bash",
      [scripts("sessions/session.sh"), "prd-pk", "--", "x"],
      { STUB_MODE: "wait", STUB_NAME: "prd-pk" },
      pkDir(),
    );
    await until(() => existsSync(join(state, "ready")));
    return { s, pid: stubPid(), tip: git(pkDir(), "rev-parse", "HEAD") };
  };
  afterEach(() => {
    if (existsSync(pkDir())) git(main, "worktree", "remove", "--force", pkDir());
    if (git(main, "branch", "--list", "prd/pk")) git(main, "branch", "-D", "prd/pk");
    if (git(main, "remote").includes("origin")) git(main, "remote", "remove", "origin");
    rmSync(origin(), { recursive: true, force: true });
    git(main, "rm", "-q", "plans/backlog.md", "plans/pk-plan.md");
    git(main, "commit", "-q", "-m", "chore: no registry");
  });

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
    "refuses on an untracked file, removing and ending nothing",
    async () => {
      const { s, pid } = await setUp();
      writeFileSync(join(pkDir(), "stray.txt"), "not committed\n");
      const r = run("commands/cli.ts", ["rotate", "pk", "--park"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("1 uncommitted or untracked file(s)");
      expect(r.stderr).toContain("nothing was removed");
      expect(existsSync(join(pkDir(), "stray.txt"))).toBe(true);
      expect(() => process.kill(pid, 0)).not.toThrow();
      expect(() => git(origin(), "rev-parse", "--verify", "--quiet", "prd/pk")).toThrow();
      process.kill(pid, "SIGTERM");
      await s.done;
    },
    scaledWait(60_000),
  );

  it(
    "refuses when the push fails, the worktree and the session left as they are",
    async () => {
      const { s, pid } = await setUp();
      // An origin that takes no push.
      const hook = join(origin(), "hooks", "pre-receive");
      writeFileSync(hook, "#!/bin/sh\necho 'pushes are closed' >&2\nexit 1\n");
      chmodSync(hook, 0o755);
      const r = run("commands/cli.ts", ["rotate", "pk", "--park"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("rotate --park: pushing prd/pk failed");
      expect(existsSync(pkDir())).toBe(true);
      expect(() => process.kill(pid, 0)).not.toThrow();
      process.kill(pid, "SIGTERM");
      await s.done;
    },
    scaledWait(60_000),
  );

  it(
    "refuses a topic whose plan names another repo: its side worktrees would go unread",
    async () => {
      const { s, pid } = await setUp();
      const p = join(pkDir(), "plans/pk-plan.md");
      writeFileSync(p, readFileSync(p, "utf8").replace("Tests: unit\n", "Tests: unit · Repo: side\n"));
      git(pkDir(), "commit", "-q", "-am", "chore: a side");
      const r = run("commands/cli.ts", ["rotate", "pk", "--park"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("pk also works in side");
      expect(existsSync(pkDir())).toBe(true);
      expect(() => process.kill(pid, 0)).not.toThrow();
      process.kill(pid, "SIGTERM");
      await s.done;
    },
    scaledWait(60_000),
  );

  it("takes no --mid-wave and no --self", async () => {
    expect(run("sessions/rotate.sh", ["pk", "--park", "--mid-wave"]).status).not.toBe(0);
    expect(run("sessions/rotate.sh", ["--self", "--park"]).status).not.toBe(0);
    // afterEach's tidy needs the registry it removes.
    writeFileSync(join(main, "plans/backlog.md"), registry);
    writeFileSync(join(main, "plans/pk-plan.md"), plan(MERGED));
    git(main, "add", "plans");
    git(main, "commit", "-q", "-m", "chore: registry");
  });
});
