// What stops `risa rotate <topic> --park` (./rotate.sh; RISA-5240, RISA-5242): each refusal leaves the worktree
// and its session as they are. The park itself is rotate-park.test.mjs's.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { git, run, scripts, sessions, useRotateRepo } from "../test-support/rotate-fixture.mjs";
import { origin, pkDir, setUp, useParkTopic } from "../test-support/rotate-park-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();
useParkTopic();

describe("risa rotate --park refuses", () => {
  it(
    "on an untracked file, removing and ending nothing",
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
    "when the push fails, the worktree and the session left as they are",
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
    "a topic whose plan names another repo: its side worktrees would go unread",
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

  it(
    "when the session worked since the dispatcher read it",
    async () => {
      const { s, pid } = await setUp();
      const beats = join(dirname(sessions), ".heartbeat", "prd-pk");
      mkdirSync(beats, { recursive: true });
      const last = Date.parse("2027-01-15T03:00:00Z");
      const beat = { session: "prd-pk", pid, running: {}, lastEnd: new Date(last).toISOString() };
      writeFileSync(join(beats, `${pid}.json`), JSON.stringify(beat));
      const r = run("commands/cli.ts", ["rotate", "pk", "--park", "--since", String(last - 1)]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("prd-pk is at work again");
      expect(existsSync(pkDir())).toBe(true);
      process.kill(pid, "SIGTERM");
      await s.done;
    },
    scaledWait(60_000),
  );

  it(
    "in rm's own last look, past the first: the worktree stays and its record isn't marked",
    async () => {
      const { s, pid } = await setUp();
      // Stands in for a file written between the two looks: the second one alone finds it.
      const look = scripts("dispatch/park-look.ts");
      const kept = readFileSync(look, "utf8");
      writeFileSync(
        look,
        'if (process.argv.includes("--pushed")) { console.log("1 uncommitted or untracked file(s)"); process.exitCode = 1; }\n',
      );
      try {
        const r = run("commands/cli.ts", ["rotate", "pk", "--park"]);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("1 uncommitted or untracked file(s)");
        expect(r.stderr).toContain("pk's worktree stays");
      } finally {
        writeFileSync(look, kept);
      }
      expect(existsSync(pkDir())).toBe(true);
      expect(() => process.kill(pid, 0)).not.toThrow();
      expect(JSON.parse(readFileSync(join(sessions, "prd-pk.json"), "utf8")).removing ?? "").toBe("");
      process.kill(pid, "SIGTERM");
      await s.done;
    },
    scaledWait(60_000),
  );

  it("--mid-wave, --self and a --since of its own", () => {
    expect(run("sessions/rotate.sh", ["pk", "--park", "--mid-wave"]).status).not.toBe(0);
    expect(run("sessions/rotate.sh", ["--self", "--park"]).status).not.toBe(0);
    expect(run("sessions/rotate.sh", ["pk", "--since", "5"]).status).not.toBe(0);
  });
});
