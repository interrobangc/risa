// `pnpm prd rotate` on a standing topic (RISA-952): its close when nothing
// runnable waits, against test-support/rotate-fixture.mjs's throwaway repo and stub claude. Which
// facts close one is commands/close-verdict.test.mjs's; a case that rotates stops at the
// rotate-into line it starts (stubStarts), but the builder's, which opens the fresh one.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { lineWith } from "./test-support/line-with.ts";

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
| \`fixes-9\` | — | — | — | numbered fixes |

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
      expect(r.stdout).toEqual(lineWith("Closing prd-fx", /\b2 waiting\b/, /\b1 more\b/, "minimum of 3"));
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

    // One topic, its close stopped at each point in turn.
    it("is left running, its worktree too, when the close's rm fails or another start of its name is under way, and said when its stop was never asked", () => {
      setUp(idle());
      const pid = inBackground();
      const refused = (/** @type {string} */ why) => {
        const r = run("sessions/rotate.sh", ["fx"], caps);
        expect(r.status, r.stdout + r.stderr).toBe(1);
        expect(r.stderr).toContain(why);
        expect([stops(), processOf(pid) === null]).toEqual([[], false]);
        return r;
      };
      const stray = join(fxDir(), "stray.txt");
      writeFileSync(stray, "not committed\n");
      const failed = refused("rotate: closing fx failed (above); prd-fx was left running");
      expect(failed.stderr).toContain("has uncommitted changes");
      expect(failed.stdout).not.toContain("Ending prd-fx");
      expect(existsSync(fxDir())).toBe(true);
      rmSync(stray);

      const other = standIn().pid;
      // The session is named, as ps's whole seconds may give it a later start than the other's.
      const began = Date.now();
      const held = claimPending(sessions, "prd-fx", other, processOf, began, undefined, undefined, pid);
      expect(held).toEqual({ ok: true });
      refused(`(${other}); nothing was closed`);
      expect(existsSync(fxDir())).toBe(true);
      releasePending(sessions, "prd-fx", other);

      // With no job named, the stop fails before the program is asked.
      writeRecord(sessions, "prd-fx", { bgId: "" });
      refused(`prd-fx (pid ${pid}) is still running`);
    });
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
    const landed = async (
      /** @type {string} */ items,
      /** @type {() => Promise<any>} */ opened = fxStarted,
    ) => {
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

    it("closes with nothing waiting, its row still standing and marked, a background session ended by its program's own stop though the close has dropped its record (RISA-5723)", async () => {
      const pid = await landed("", async () => inBackground());
      const r = run("sessions/rotate.sh", ["fx"], caps);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toEqual(lineWith(/^Closing prd-fx\b/));
      expect(stops()).toEqual(['["stop","0b5e1d2c"]']);
      expect(r.stderr).not.toContain("by signal");
      await until(() => processOf(pid) === null);
      // The record stays gone: its end isn't written on a new one.
      expect(existsSync(join(sessions, "prd-fx.json"))).toBe(false);
      expect(existsSync(join(sessions, "prd-fx.pending"))).toBe(false);
      expect(existsSync(fxDir())).toBe(false);
      const row = JSON.parse(backlog("prd", "list", "--json")).find((x) => x.topic === "fx");
      expect(row.flags).toEqual(["standing", "builder"]);
    });

    it("closes too where its fresh branch holds only a parked commit and its revert (RISA-5580)", () => {
      setUp(idle());
      const pid = inBackground();
      writeFileSync(join(fxDir(), "parked.txt"), "later\n");
      git(fxDir(), "add", "parked.txt");
      git(fxDir(), "commit", "-q", "-m", "fix: parked");
      git(fxDir(), "revert", "--no-edit", "HEAD");
      const r = run("sessions/rotate.sh", ["fx"], caps);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toEqual(lineWith(/^Closing prd-fx\b/));
      expect(existsSync(fxDir())).toBe(false);
      expect(processOf(pid)).toBeNull();
    });

    it("opens a fresh builder for the next batch with the minimum waiting", async () => {
      const { s, pid } = await landed(["B-2", "B-3", "B-4"].map((id) => item(id, "fx")).join(""));
      expect(record("prd-fx")).toMatchObject({ builder: true });
      const r = run("sessions/rotate.sh", ["fx"], caps);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toEqual(lineWith("Rotating prd-fx", `pid ${pid}`));
      await s.done;
      await rotatedInto("prd-fx");
      expect(record("prd-fx")).toMatchObject({ builder: true });
      expect(record("prd-fx").pid).not.toBe(pid);
      await settled();
    });
  });

  describe("a numbered fix topic, its row not standing (RISA-6277)", () => {
    afterEach(() => {
      const dir = join(loops, "fixes-9");
      if (existsSync(dir)) git(main, "worktree", "remove", "--force", dir);
      if (git(main, "branch", "--list", "prd/fixes-9")) git(main, "branch", "-D", "prd/fixes-9");
      git(main, "rm", "-q", "plans/fixes-9-plan.md");
    });

    it("closes once it landed whole with only blocked items left, its row neither done nor started again; before that says why it goes on", () => {
      const dir = join(loops, "fixes-9");
      setUp(item("B-1", "fixes-9"));
      git(main, "worktree", "add", "-q", "-b", "prd/fixes-9", dir, "dev");
      writeFileSync(join(dir, "lamp.txt"), "lit\n");
      writeFileSync(join(dir, "plans/fixes-9-plan.md"), plan(MERGED));
      git(dir, "add", "lamp.txt", "plans/fixes-9-plan.md");
      git(dir, "commit", "-q", "-m", "fix: the lamp");
      git(main, "merge", "-q", "--no-ff", "-m", "fix(fixes-9): the lamp", "prd/fixes-9");
      const verdict = () =>
        run("commands/close-verdict.ts", ["closes", "fixes-9", main, "dev", "prd/fixes-9"], caps);
      const goesOn = (/** @type {string} */ why) => {
        const r = verdict();
        expect(r.status, r.stdout + r.stderr).toBe(1);
        expect(r.stdout).toEqual(lineWith(/^why\t/, why));
      };
      goesOn("B-1");
      // A hotfix's claim: no owner, and rm would land the item.
      backlog("set", "B-1", "status=in-progress");
      goesOn("B-1");
      backlog("set", "B-1", "status=triaged");
      backlog("set", "B-1", "waits=RC-1");
      backlog("prd", "set", "fixes-9", "flags+=hold");
      goesOn("on hold");
      backlog("prd", "set", "fixes-9", "flags-=hold");
      const { pid } = standIn();
      const started = new Date(/** @type {any} */ (processOf(pid)).startedMs).toISOString();
      writeRecord(sessions, "prd-fixes-9", { kind: "prd", topic: "fixes-9", pid, started, dir });
      const r = run("sessions/rotate.sh", ["fixes-9"], caps);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toEqual(lineWith("Closing prd-fixes-9", "only blocked items", "isn't standing"));
      expect(existsSync(dir)).toBe(false);
      const row = JSON.parse(backlog("prd", "list", "--json")).find((x) => x.topic === "fixes-9");
      expect(row.flags).toEqual([]);
    });
  });

  describe("rotates as usual", () => {
    stubStarts({ into: true });

    // One session, which the stubbed rotate-into leaves running, rotated three times.
    it("when the verdict can't be read, with a warning; below the wave minimum on its go, spent and logged with who and why (RISA-1658); and while its wave's items are claimed in-progress, though none waits", async () => {
      setUp(idle());
      const { pid } = await fxSession();
      const rotates = async () => {
        rmSync(join(sessions, "prd-fx.rotate.log"), { force: true });
        const r = run("sessions/rotate.sh", ["fx"], caps);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toEqual(lineWith("Rotating prd-fx", `pid ${pid}`));
        expect(r.stdout).not.toContain("Closing");
        expect(await rotatedInto("prd-fx")).toContain(` prd-fx ${pid}\n`);
        return r;
      };
      const dispatcher = join(main, "loops/dispatch/gather-here.ts");
      const saved = readFileSync(dispatcher, "utf8");
      writeFileSync(dispatcher, 'throw new Error("the dispatcher broke");\n');
      try {
        expect((await rotates()).stderr).toEqual(
          lineWith("rotate: ", /\bfx\b/, "the dispatcher broke", /\brotating\b/),
        );
      } finally {
        writeFileSync(dispatcher, saved);
      }

      const goes = join(loops, ".wave-go");
      mkdirSync(goes, { recursive: true });
      writeFileSync(join(goes, "fx.json"), JSON.stringify({ by: "user", why: "ship it", at: "x" }));
      await rotates();
      expect(existsSync(join(goes, "fx.json"))).toBe(false);
      expect(readFileSync(join(loops, ".dispatch.log"), "utf8")).toEqual(
        lineWith(/\bfx: /, "(ship it)", "spent"),
      );

      writeFileSync(join(main, "plans/backlog.md"), registry(item("B-1", "fx", "in-progress", "prd/fx")));
      git(main, "commit", "-q", "-am", "chore: claimed");
      await rotates();
      expect(existsSync(fxDir())).toBe(true);
    });
  });
});
