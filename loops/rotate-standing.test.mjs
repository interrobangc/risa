// `pnpm prd rotate` on a standing topic (RISA-952): its close when nothing
// runnable waits, against test-support/rotate-fixture.mjs's throwaway repo and stub claude. Which
// facts close one is commands/close-verdict.test.mjs's; a case that rotates stops at the
// rotate-into line it starts (stubStarts), but the builder's, which opens the fresh one.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeRecord } from "./sessions/record.ts";
import { endingOf } from "./sessions/rotate-facts.ts";
import { claimPending, releasePending } from "./sessions/start-claim.ts";
import { processOf } from "./shared/processes.ts";
import { standIn } from "./test-support/stand-in.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import {
  git,
  plan,
  MERGED,
  main,
  loops,
  sessions,
  state,
  scripts,
  stubPid,
  run,
  backlog,
  start,
  record,
  until,
  rotatedInto,
  seededSession,
  stubStarts,
  stopBackground,
  useRotateRepo,
} from "./test-support/rotate-fixture.mjs";

// The hook limit follows the load as this file starts, not only as the run did (RISA-994).
vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

describe("pnpm prd rotate on a standing topic (RISA-952)", () => {
  stubStarts({ prompt: true });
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
  /** prd-fx through session.sh itself: the builder's cases, whose mark that start records. */
  const fxStarted = async () => {
    const s = start(
      "bash",
      [scripts("sessions/session.sh"), "prd-fx", "--", "x"],
      { STUB_MODE: "wait", STUB_NAME: "prd-fx" },
      fxDir(),
    );
    await until(() => existsSync(join(state, "ready")));
    return { s, pid: stubPid() };
  };
  const fxSession = () => seededSession("prd-fx", { kind: "prd", topic: "fx" }, { dir: fxDir() });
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
      // Landed (nothing past dev), while fy (four) waits: three items, only two fixes and a
      // feature, under the wave minimum (RISA-1658, RISA-2285). One close serves both readings.
      setUp(
        item("B-1", "fx") +
          item("B-2", "fx") +
          item("B-3", "fx", "triaged", "", "feature") +
          ["B-4", "B-5", "B-6", "B-7"].map((id) => item(id, "fy")).join(""),
      );
      const { s } = await fxSession();
      const log = join(main, "..", "standing-run-log.jsonl");
      const r = run("commands/cli.ts", ["rotate", "fx"], { ...caps, RISA_RUN_LOG: log });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain(
        "Closing prd-fx instead of rotating: 2 waiting (1 more a feature), under the wave minimum of 3",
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

  describe("a background session (RISA-5723)", () => {
    /** prd-fx as a background session of its program's: a process, its row and its record. */
    const inBackground = () => {
      const { pid } = standIn();
      const sessionId = "0b5e1d2c-4a3f-4e6d-8c7b-9a1f2e3d4c5b";
      const row = { pid, id: "0b5e1d2c", kind: "background", sessionId, status: "idle", state: "waiting" };
      mkdirSync(state, { recursive: true });
      writeFileSync(join(state, "rows.json"), JSON.stringify([row]));
      const started = new Date(/** @type {any} */ (processOf(pid)).startedMs).toISOString();
      const fields = { kind: "prd", topic: "fx", headless: "true", bgId: row.id, sessionId, pid, started };
      writeRecord(sessions, "prd-fx", { ...fields, dir: fxDir() });
      return pid;
    };
    const stops = () =>
      (existsSync(join(state, "calls")) ? readFileSync(join(state, "calls"), "utf8") : "")
        .split("\n")
        .filter((l) => l.startsWith('["stop"'));

    it("is ended by its program's own stop, though the close has dropped its record", async () => {
      setUp(idle());
      const pid = inBackground();
      const r = run("sessions/rotate.sh", ["fx"], caps);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(stops()).toEqual(['["stop","0b5e1d2c"]']);
      expect(r.stderr).not.toContain("by signal");
      await until(() => processOf(pid) === null);
      // The record stays gone: its end isn't written on a new one.
      expect(existsSync(join(sessions, "prd-fx.json"))).toBe(false);
      expect(existsSync(join(sessions, "prd-fx.pending"))).toBe(false);
    });

    it("is never another that took its name while the close was judged", () => {
      setUp(idle());
      const [old, fresh] = [standIn().pid, standIn().pid];
      const started = new Date(/** @type {any} */ (processOf(fresh)).startedMs).toISOString();
      writeRecord(sessions, "prd-fx", { kind: "prd", topic: "fx", pid: fresh, started });
      expect(() => endingOf(sessions, "prd-fx", old)).toThrow(`pid ${old}`);
      expect(endingOf(sessions, "prd-fx", fresh)).toBeNull();
      // Taken during the look, which still finds the old one running.
      writeRecord(sessions, "prd-fx", { pid: old });
      const taken = () => {
        writeRecord(sessions, "prd-fx", { pid: fresh });
        return /** @type {any} */ ({ state: "live", pid: old });
      };
      expect(() => endingOf(sessions, "prd-fx", old, { look: taken })).toThrow(`pid ${old}`);
      expect(() => endingOf(sessions, "prd-none", old)).toThrow(`pid ${old}`);
      // One found by the calling shell had no record: there must still be none that runs.
      const unrecorded = { unrecorded: true };
      expect(endingOf(sessions, "prd-none", old, unrecorded)).toBeNull();
      expect(() => endingOf(sessions, "prd-fx", old, unrecorded)).toThrow(`pid ${old}`);
    });

    it("is left as it is, its worktree too, while another start of the name is under way", () => {
      setUp(idle());
      const pid = inBackground();
      const other = standIn().pid;
      // The session is named, as ps's whole seconds may give it a later start than the other's.
      const began = Date.now();
      const held = claimPending(sessions, "prd-fx", other, processOf, began, undefined, undefined, pid);
      expect(held).toEqual({ ok: true });
      const r = run("sessions/rotate.sh", ["fx"], caps);
      expect(r.status, r.stdout + r.stderr).toBe(1);
      expect(r.stderr).toContain(`(${other}); nothing was closed`);
      expect([existsSync(fxDir()), stops(), processOf(pid) === null]).toEqual([true, [], false]);
      releasePending(sessions, "prd-fx", other);
    });

    it("is left running, and said, when its stop was never asked", () => {
      setUp(idle());
      const pid = inBackground();
      // With no job named, the stop fails before the program is asked.
      writeRecord(sessions, "prd-fx", { bgId: "" });
      const r = run("sessions/rotate.sh", ["fx"], caps);
      expect(r.status, r.stdout + r.stderr).toBe(1);
      expect(r.stderr).toContain(`prd-fx (pid ${pid}) is still running`);
      expect(processOf(pid)).not.toBeNull();
      expect(stops()).toEqual([]);
    });
  });

  it("refuses when the close's rm fails, the session left running", async () => {
    setUp(idle());
    const { s, pid } = await fxSession();
    writeFileSync(join(fxDir(), "stray.txt"), "not committed\n");
    const r = run("sessions/rotate.sh", ["fx"], caps);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("has uncommitted changes");
    expect(r.stderr).toContain("rotate: closing fx failed (above); prd-fx was left running");
    expect(r.stdout).not.toContain("Ending prd-fx");
    expect(existsSync(fxDir())).toBe(true);
    expect(() => process.kill(pid, 0)).not.toThrow();
    process.kill(pid, "SIGTERM");
    await s.done;
  });

  /**
   * A rotation's rotate-into runs detached, past the rotate that started it: its successor's
   * launch writes the stub's state folder (BG_STUB's calls and rows) and leaves a sleeper. So a
   * rotating case waits for it to finish and ends what it started, else the launch lands after
   * the file's teardown and the temp root's removal fails, ENOTEMPTY (RISA-4352).
   */
  const settled = async () => {
    await rotatedInto("prd-fx");
    stopBackground(state);
  };
  /** Nothing runnable: one item, under the wave minimum, while fy (four) waits. */
  const idle = () => item("B-1", "fx") + ["B-2", "B-3", "B-4", "B-5"].map((id) => item(id, "fy")).join("");
  describe("a fix topic's builder, its batch landed (RISA-4689)", () => {
    const PARTS = `# Plan: fx

## Status

| Part | Title | Wave | State | Merge |
| ---- | ----- | ---- | ----- | ----- |
| 1 | The lamp | 1 | landed | |

## Part 1: The lamp (B-1)
`;
    /** The row marked, its one builder's session live, B-1 built and landed as a landing merges it. */
    const landed = async (/** @type {string} */ items, opened = fxStarted) => {
      setUp(item("B-1", "fx", "landed") + items);
      backlog("prd", "set", "fx", "flags+=builder");
      const session = await opened();
      writeFileSync(join(fxDir(), "lamp.txt"), "lit\n");
      writeFileSync(join(fxDir(), "plans/fx-plan.md"), PARTS);
      git(fxDir(), "add", "lamp.txt", "plans/fx-plan.md");
      git(fxDir(), "commit", "-q", "-m", "fix: the lamp (B-1)");
      git(main, "merge", "-q", "--no-ff", "-m", "fix(fx): the lamp (B-1)", "prd/fx");
      return session;
    };

    it("closes with nothing waiting, its row still standing and marked", async () => {
      const { s } = await landed("", fxSession);
      const r = run("sessions/rotate.sh", ["fx"], caps);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("Closing prd-fx instead of rotating: no waiting items");
      expect((await s.done).code).toBe(143);
      expect(existsSync(fxDir())).toBe(false);
      const row = JSON.parse(backlog("prd", "list", "--json")).find((x) => x.topic === "fx");
      expect(row.flags).toEqual(["standing", "builder"]);
    });

    it("opens a fresh builder for the next batch with the minimum waiting", async () => {
      const { s, pid } = await landed(["B-2", "B-3", "B-4"].map((id) => item(id, "fx")).join(""));
      expect(record("prd-fx")).toMatchObject({ builder: true });
      const r = run("sessions/rotate.sh", ["fx"], caps);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain(`Rotating prd-fx: pid ${pid} (from its record)`);
      await s.done;
      await rotatedInto("prd-fx");
      expect(record("prd-fx")).toMatchObject({ builder: true });
      expect(record("prd-fx").pid).not.toBe(pid);
      await settled();
    });
  });

  describe("rotates as usual", () => {
    stubStarts({ into: true });

    it("rotates one below the wave minimum on its go, spends the go and logs who and why (RISA-1658)", async () => {
      setUp(idle());
      const goes = join(loops, ".wave-go");
      mkdirSync(goes, { recursive: true });
      writeFileSync(join(goes, "fx.json"), JSON.stringify({ by: "user", why: "ship it", at: "x" }));
      const { pid } = await fxSession();
      const r = run("sessions/rotate.sh", ["fx"], caps);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain(`Rotating prd-fx: pid ${pid} (from its record)`);
      expect(existsSync(join(goes, "fx.json"))).toBe(false);
      expect(readFileSync(join(loops, ".dispatch.log"), "utf8")).toContain(
        "fx: a wave below the wave minimum on the user's go (ship it); the go is spent",
      );
      expect(await rotatedInto("prd-fx")).toContain(` prd-fx ${pid}\n`);
    });

    it("warns and rotates when the verdict can't be read", async () => {
      setUp(idle());
      const { pid } = await fxSession();
      const dispatcher = join(main, "loops/dispatch/gather-here.ts");
      const saved = readFileSync(dispatcher, "utf8");
      writeFileSync(dispatcher, 'throw new Error("the dispatcher broke");\n');
      try {
        const r = run("sessions/rotate.sh", ["fx"], caps);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stderr).toContain(
          "rotate: couldn't tell whether fx has anything runnable (the dispatcher broke): rotating as usual",
        );
        expect(r.stdout).toContain(`Rotating prd-fx: pid ${pid} (from its record)`);
        expect(await rotatedInto("prd-fx")).toContain(` prd-fx ${pid}\n`);
      } finally {
        writeFileSync(dispatcher, saved);
      }
    });

    it("while its wave's items are claimed in-progress, though none waits", async () => {
      setUp(item("B-1", "fx", "in-progress", "prd/fx"));
      const { pid } = await fxSession();
      const r = run("sessions/rotate.sh", ["fx"], caps);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(`Rotating prd-fx: pid ${pid} (from its record)`);
      expect(r.stdout).not.toContain("Closing");
      expect(existsSync(fxDir())).toBe(true);
      expect(await rotatedInto("prd-fx")).toContain(` prd-fx ${pid}\n`);
    });
  });
});
