// The done flag `pnpm prd rm` writes for a finished PRD, against
// rotate-fixture.mjs's throwaway repo.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "./test-limits.mjs";
import { runGroup, spawnGroup, testTempDir } from "./test-temp.mjs";
import {
  git,
  plan,
  MERGED,
  root,
  main,
  loops,
  sessions,
  run,
  backlog,
  env,
  useRotateRepo,
} from "./rotate-fixture.mjs";

// The limits follow the load as this file starts, not only as the run did (RISA-994).
vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

describe("pnpm prd rm marks a finished PRD done", () => {
  const REGISTRY = `# Backlog tracker

Intro.

## PRDs

The registry.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`fin\` | hold | — | — | finished |
| \`open\` | — | — | — | a slice left |
| \`std\` | standing | — | — | standing |
| \`unm\` | — | — | — | not merged |
| \`notable\` | — | — | — | no table |
| \`fixes-x\` | standing, alone | — | \`loops/\`, \`docs/\` | a fixes wave |
| \`busy\` | — | — | \`web/\` | a PRD with hot files |
| \`tailp\` | — | — | — | landed, then its plan's status |
| \`taild\` | — | — | — | landed, then docs |
| \`tailc\` | — | — | — | landed, then code |
| \`itm\` | — | — | — | an item not landed |
| \`ntd\` | — | — | — | no table, landed, then docs |
| \`ntc\` | — | — | — | no table, landed, then code |
| \`gone\` | — | — | — | no worktree, landed, then docs |
| \`gonec\` | — | — | — | no worktree, landed, then code |
| \`pheld\` | design, hold (2026-12-03: waits on the user) | — | — | planned, held |
| \`pbheld\` | design, hold | — | — | planned on a plan branch, held |
| \`pfree\` | design | — | — | planned, not held |
| \`hfree\` | hold | — | \`web/\` | held, started by hand, nothing of its own |
| \`hahead\` | hold | — | — | held, landed, a commit past dev |

## Items

### B-1 · bug · Something

- status: triaged
- prd: std

### B-2 · bug · Still open

- status: triaged
- prd: itm
`;
  const OLD = `# Backlog tracker

Intro.

## PRDs

| PRD | Doc | Depends on | Hot files |
| --- | --- | ---------- | --------- |
| \`pre\` | [plan](pre-plan.md) | — | — |

## Items
`;
  const commitOnDev = (files) => {
    for (const [f, text] of Object.entries(files)) writeFileSync(join(main, f), text);
    git(main, "add", ...Object.keys(files));
    git(main, "commit", "-q", "-m", "chore: fixture");
  };
  /** A prd/<topic> worktree; unmerged gets a commit dev lacks. */
  const prdWorktree = (topic, { merged = true } = {}) => {
    const dir = join(loops, topic);
    git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
    if (!merged) {
      writeFileSync(join(dir, "extra.txt"), "x\n");
      git(dir, "add", "extra.txt");
      git(dir, "commit", "-q", "-m", "feat: extra");
    }
  };
  const flagsOf = (topic) =>
    JSON.parse(backlog("prd", "list", "--json")).find((r) => r.topic === topic).flags;

  it("skips it with the old prose table", () => {
    commitOnDev({ "plans/backlog.md": OLD, "plans/pre-plan.md": plan(MERGED) });
    prdWorktree("pre");
    const r = run("rm.sh", ["pre"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Not marking pre done: .*old prose form/);
    expect(r.stdout).toMatch(/Removed pre and its branch prd\/pre/);
  });

  // One rm.sh is about a second of work alone (a hundred bash lines, six node
  // starts, a test-db drop), so each removal is a test of its own: five in one
  // test took 7 s at load 22 and passed 20 s under load.
  describe("sets done only for a merged branch with no slice left, keeping the other flags, never for standing", () => {
    beforeAll(() => {
      commitOnDev({
        "plans/backlog.md": REGISTRY,
        "plans/fin-plan.md": plan(MERGED),
        "plans/open-plan.md": plan(`${MERGED}\n| 3 | 2 | not started | |`),
        "plans/std-plan.md": plan(MERGED),
        "plans/unm-plan.md": plan(MERGED),
        "plans/notable-plan.md": "# Plan\n\n## Status\n\nAll in.\n",
      });
      for (const t of ["fin", "open", "std", "notable"]) prdWorktree(t);
      prdWorktree("unm", { merged: false });
    }, scaledWait(60_000));

    it("marks a merged branch with no slice left done", () => {
      const r = run("rm.sh", ["fin"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Marked fin done in the PRD registry (flags done)");
      expect(flagsOf("fin")).toEqual(["done"]);
      expect(git(main, "log", "-1", "--format=%s")).toMatch(/^chore\(backlog\): prd set fin: flags=done/);
    });

    // RISA-1248: merged isn't finished; rm refuses a slice left, removing nothing.
    it("refuses a merged branch with a slice left, keeping its worktree and branch", () => {
      const r = run("rm.sh", ["open"]);
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain("Not marking open done: slices 3 are still to run (plans/open-plan.md)");
      expect(r.stderr).toMatch(
        /rm: open isn't done \(slices 3 are still to run\), so nothing was removed: .* rm open --force/,
      );
      expect(existsSync(join(loops, "open"))).toBe(true);
      expect(git(main, "branch", "--list", "prd/open")).not.toBe("");
    });

    it.each([
      ["std", "Not marking std done: std is standing: it never finishes"],
      ["notable", "Not marking notable done: plans/notable-plan.md has no _Status_ slice table"],
    ])("leaves %s undone and says why", (topic, why) => {
      expect(run("rm.sh", [topic]).stdout).toContain(why);
    });

    it("says nothing of done for an unmerged branch, and keeps it", () => {
      const r = run("rm.sh", ["unm"]);
      expect(r.stdout).not.toMatch(/done/);
      expect(r.stdout).toMatch(/kept prd\/unm: it isn't merged/);
    });

    it("left the others' flags as they were", () => {
      const flags = Object.fromEntries(
        JSON.parse(backlog("prd", "list", "--json")).map((r) => [r.topic, r.flags]),
      );
      for (const t of ["open", "std", "notable", "unm"]) expect(flags[t]).not.toContain("done");
      expect(flags.std).toEqual(["standing"]);
    });
  });

  // B-431: the orchestrator's 'landed' commit after the final land left the branch
  // unmerged, so rm kept it and never set done, and the dispatcher started it again.
  describe("a landed branch with a tail past its landing", () => {
    /** prd/<topic>: a commit landed in dev with a merge, then TAIL committed on the branch. */
    const landedWorktree = (topic, tail, { keep = true } = {}) => {
      const dir = join(loops, topic);
      git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
      writeFileSync(join(dir, `${topic}.txt`), "work\n");
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", `feat(${topic}): work`);
      git(main, "merge", "-q", "--no-ff", "-m", `feat(${topic}): land`, `prd/${topic}`);
      for (const [f, text] of Object.entries(tail)) {
        mkdirSync(join(dir, f, ".."), { recursive: true });
        writeFileSync(join(dir, f), text);
      }
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", `docs(${topic}): landed`);
      // An earlier rm that kept the branch for its tail (RISA-1205): the worktree goes, the branch stays.
      if (!keep) git(main, "worktree", "remove", dir);
    };
    const NO_TABLE = "# Plan\n\n## Status\n\nAll in: closed out.\n";
    beforeAll(() => {
      commitOnDev({
        "plans/backlog.md": REGISTRY,
        "plans/tailp-plan.md": plan(MERGED),
        "plans/taild-plan.md": plan(MERGED),
        "plans/tailc-plan.md": plan(MERGED),
        "plans/itm-plan.md": plan(MERGED),
        "plans/ntd-plan.md": NO_TABLE,
        "plans/ntc-plan.md": NO_TABLE,
        "plans/gone-plan.md": plan(MERGED),
        "plans/gonec-plan.md": plan(MERGED),
      });
      landedWorktree("tailp", { "plans/tailp-plan.md": `${plan(MERGED)}\nLanded in dev.\n` });
      landedWorktree("taild", { "docs/tail-notes.md": "# Notes\n" });
      landedWorktree("tailc", { "plans/tailc-plan.md": `${plan(MERGED)}\nLanded.\n`, "code.mjs": "x\n" });
      prdWorktree("itm");
      landedWorktree("ntd", { "docs/ntd-notes.md": "# Notes\n" });
      landedWorktree("ntc", { "ntc-more.mjs": "x\n" });
      landedWorktree("gone", { "docs/gone-notes.md": "# Gone\n" }, { keep: false });
      landedWorktree("gonec", { "gonec-more.mjs": "x\n" }, { keep: false });
    }, scaledWait(60_000));

    it("marks it done when the tail changes only its plan, and drops the tail with the branch", () => {
      const r = run("rm.sh", ["tailp"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Marked tailp done in the PRD registry (flags done)");
      expect(r.stdout).toContain(
        "Removed tailp and its branch prd/tailp, dropping its 1 commit(s) past its last landing in dev (they change only plans/tailp-plan.md)",
      );
      expect(flagsOf("tailp")).toEqual(["done"]);
      expect(git(main, "branch", "--list", "prd/tailp")).toBe("");
    });

    it("marks it done when the tail is other docs, landing them in dev first", () => {
      const r = run("rm.sh", ["taild"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(
        /Landed prd\/taild's 1 docs commit\(s\) past its last landing in dev as [0-9a-f]{7}/,
      );
      expect(r.stdout).toContain("Marked taild done");
      expect(r.stdout).toContain("Removed taild and its branch prd/taild (merged into dev)");
      expect(readFileSync(join(main, "docs/tail-notes.md"), "utf8")).toBe("# Notes\n");
      expect(git(main, "log", "-2", "--format=%s").split("\n")).toEqual([
        "chore(backlog): prd set taild: flags=done",
        "docs(taild): the docs after its last landing",
      ]);
    });

    it("leaves it undone, branch kept, when the tail has code", () => {
      const r = run("rm.sh", ["tailc"]);
      expect(r.stdout).toContain(
        "Not marking tailc done: prd/tailc has 1 commit(s) past its last landing in dev that aren't Markdown only",
      );
      expect(r.stdout).toMatch(/kept prd\/tailc: it isn't merged/);
      expect(flagsOf("tailc")).toEqual([]);
    });

    // RISA-1205: a plan with no slice table reads as landedTopics reads it: finished once a landing brought code.
    it("marks a no-table plan done when only Markdown is past its landing", () => {
      const r = run("rm.sh", ["ntd"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toContain("no _Status_ slice table");
      expect(r.stdout).toContain("Marked ntd done in the PRD registry (flags done)");
      expect(readFileSync(join(main, "docs/ntd-notes.md"), "utf8")).toBe("# Notes\n");
      expect(flagsOf("ntd")).toEqual(["done"]);
    });

    it("leaves a no-table plan undone with code past its landing", () => {
      const r = run("rm.sh", ["ntc"]);
      expect(r.stdout).toContain(
        "Not marking ntc done: prd/ntc has 1 commit(s) past its last landing in dev that aren't Markdown only",
      );
      expect(r.stdout).toMatch(/kept prd\/ntc: it isn't merged/);
      expect(flagsOf("ntc")).toEqual([]);
    });

    it("with its worktree gone, lands the Markdown tail from the branch and marks it done", () => {
      const r = run("rm.sh", ["gone"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(
        /Landed prd\/gone's 1 docs commit\(s\) past its last landing in dev as [0-9a-f]{7}/,
      );
      expect(r.stdout).toContain("Marked gone done in the PRD registry (flags done)");
      expect(r.stdout).toContain(
        "Removed gone (its worktree was already gone) and its branch prd/gone (merged into dev)",
      );
      expect(readFileSync(join(main, "docs/gone-notes.md"), "utf8")).toBe("# Gone\n");
      expect(git(main, "log", "-2", "--format=%s").split("\n")).toEqual([
        "chore(backlog): prd set gone: flags=done",
        "docs(gone): the docs after its last landing",
      ]);
      expect(git(main, "branch", "--list", "prd/gone")).toBe("");
      expect(flagsOf("gone")).toEqual(["done"]);
    });

    it("with its worktree gone and code past its landing, refuses, changes nothing and names what to run", () => {
      const head = git(main, "rev-parse", "HEAD");
      const r = run("rm.sh", ["gonec"]);
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain("Not marking gonec done: prd/gonec has 1 commit(s) past its last landing");
      expect(r.stderr).toMatch(/gonec has no worktree at .* and isn't done .*nothing was changed/);
      expect(r.stderr).toMatch(/run `cd .+ && .+ start gonec` to put it back, .* then `.+ rm gonec`/);
      expect(git(main, "rev-parse", "HEAD")).toBe(head);
      expect(git(main, "branch", "--list", "prd/gonec")).not.toBe("");
      expect(flagsOf("gonec")).toEqual([]);
    });

    // RISA-1248: a merged topic with an item not landed isn't removed without --force.
    it("refuses a merged topic while one of its items isn't landed, keeping its worktree and branch", () => {
      const head = git(main, "rev-parse", "HEAD");
      const r = run("rm.sh", ["itm"]);
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain("Not marking itm done: B-2 aren't landed yet");
      expect(r.stderr).toMatch(
        /rm: itm isn't done \(B-2 aren't landed yet\), so nothing was removed: .* rm itm --force/,
      );
      expect(existsSync(join(loops, "itm"))).toBe(true);
      expect(git(main, "branch", "--list", "prd/itm")).not.toBe("");
      expect(git(main, "rev-parse", "HEAD")).toBe(head);
      expect(flagsOf("itm")).toEqual([]);
    });

    it("with --force removes a merged topic with an item not landed, never marking it done", () => {
      const r = run("rm.sh", ["itm", "--force"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Not marking itm done: B-2 aren't landed yet");
      expect(r.stdout).toContain("Removed itm and its branch prd/itm (merged into dev)");
      expect(existsSync(join(loops, "itm"))).toBe(false);
      expect(git(main, "branch", "--list", "prd/itm")).toBe("");
      expect(flagsOf("itm")).toEqual([]);
    });
  });

  // RISA-1874: a planner's worktree (plan-<topic>) goes with its row as it was: rm owns none of
  // its flags, so a hold (the user's) survives, and so does the state it gives the row.
  describe("removing a plan-<topic> worktree keeps its row's flags", () => {
    const rowOf = (topic) =>
      JSON.parse(
        runGroup("node", [join(main, "backlog/backlog.mjs"), "prd", "list", "--json"], {
          cwd: main,
          encoding: "utf8",
          env,
        }).stdout,
      ).find((r) => r.topic === topic);
    const rmPlan = (topic) =>
      runGroup("bash", [join(main, "loops/rm.sh"), `plan-${topic}`], {
        cwd: main,
        encoding: "utf8",
        env: { ...env, RISA_SESSIONS_DIR: sessions },
      });
    beforeAll(() => {
      const todo = plan(`${MERGED}\n| 3 | 2 | not started | |`);
      commitOnDev({
        "plans/backlog.md": REGISTRY,
        ...Object.fromEntries(["pheld", "pbheld", "pfree"].map((t) => [`plans/${t}-plan.md`, todo])),
      });
      // A store topic's planner checkout, detached at the trunk (new.sh plan), and a plan branch's.
      for (const t of ["pheld", "pfree"])
        git(main, "worktree", "add", "-q", "--detach", join(loops, `plan-${t}`), "dev");
      const prefix = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8")).branches?.prefixes?.plan ?? "plan/";
      git(main, "worktree", "add", "-q", "-b", `${prefix}pbheld`, join(loops, "plan-pbheld"), "dev");
    }, scaledWait(60_000));

    it.each([
      ["pheld", ["design", "hold"], "hold"],
      ["pbheld", ["design", "hold"], "hold"],
      ["pfree", ["design"], "planned"],
    ])("removing plan-%s leaves its flags %j and state %s", (topic, flags, state) => {
      const before = rowOf(topic);
      expect(before).toMatchObject({ flags, state });
      const head = git(main, "rev-parse", "HEAD");
      const r = rmPlan(topic);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, `plan-${topic}`))).toBe(false);
      expect(rowOf(topic)).toEqual(before);
      expect(git(main, "rev-parse", "HEAD")).toBe(head);
    });
  });

  // RISA-2227: a held topic's worktree alone makes it read running (its hot files park
  // standing topics); with nothing of its own on it, plain rm frees it, its hold kept.
  describe("a held topic with nothing of its own", () => {
    beforeAll(() => {
      const todo = plan(`${MERGED}\n| 3 | 2 | not started | |`);
      commitOnDev({
        "plans/backlog.md": REGISTRY,
        "plans/hfree-plan.md": todo,
        "plans/hahead-plan.md": todo,
      });
      prdWorktree("hfree");
      // Landed once, then one plan commit past dev: a commit of its own.
      const dir = join(loops, "hahead");
      git(main, "worktree", "add", "-q", "-b", "prd/hahead", dir, "dev");
      writeFileSync(join(dir, "hahead.txt"), "work\n");
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "feat(hahead): work");
      git(main, "merge", "-q", "--no-ff", "-m", "feat(hahead): land", "prd/hahead");
      writeFileSync(join(dir, "plans/hahead-plan.md"), `${todo}\nLanded slice 2.\n`);
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "docs(hahead): landed");
    }, scaledWait(60_000));

    it("is removed by plain rm with slices left, its hold kept and never marked done", () => {
      const r = run("rm.sh", ["hfree"]);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, "hfree"))).toBe(false);
      expect(flagsOf("hfree")).toEqual(["hold"]);
    });

    it("with a commit past the trunk still refuses, removing nothing", () => {
      const r = run("rm.sh", ["hahead"]);
      expect(r.status).not.toBe(0);
      expect(existsSync(join(loops, "hahead"))).toBe(true);
      expect(flagsOf("hahead")).toEqual(["hold"]);
    });
  });

  it("clears a standing topic's hot files when its worktree goes, keeping its flags; others keep theirs", () => {
    commitOnDev({
      "plans/backlog.md": REGISTRY,
      "plans/fixes-x-plan.md": plan(`${MERGED}\n| 3 | 2 | not started | |`),
      "plans/busy-plan.md": plan(`${MERGED}\n| 3 | 2 | not started | |`),
    });
    prdWorktree("fixes-x", { merged: false });
    prdWorktree("busy");
    const rowOf = (topic) => JSON.parse(backlog("prd", "list", "--json")).find((r) => r.topic === topic);

    let r = run("rm.sh", ["fixes-x", "--force"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Cleared fixes-x's hot files in the PRD registry");
    expect(rowOf("fixes-x")).toMatchObject({ flags: ["standing", "alone"], hot: [] });
    expect(git(main, "log", "-1", "--format=%s")).toMatch(/^chore\(backlog\): prd set fixes-x: hot=—/);

    // Its slice 3 is still to run, so only --force removes it (RISA-1248).
    r = run("rm.sh", ["busy", "--force"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("hot files");
    expect(rowOf("busy").hot).toEqual(["web/"]);
  });

  it("reads the registry once per rm (B-545)", () => {
    commitOnDev({ "plans/backlog.md": REGISTRY, "plans/fin-plan.md": plan(MERGED) });
    for (const b of ["prd/fin"]) if (git(main, "branch", "--list", b)) git(main, "branch", "-D", b);
    prdWorktree("fin");
    const file = join(main, "backlog/backlog.mjs");
    const original = readFileSync(file, "utf8");
    const log = join(root, "registry-reads");
    rmSync(log, { force: true });
    // A counting stub: the real tool, with a line appended per `prd list` call.
    const counter = `import { appendFileSync as __a } from "node:fs";\nif (process.argv.slice(2, 4).join(" ") === "prd list") __a(${JSON.stringify(log)}, "x\\n");\n`;
    writeFileSync(file, counter + original.replace(/^#!.*\n/, ""));
    try {
      const r = run("rm.sh", ["fin"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Marked fin done");
      expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    } finally {
      writeFileSync(file, original);
    }
  });

  it("--no-registry marks nothing done and clears no hot files (the dispatcher's undo, B-452)", () => {
    commitOnDev({ "plans/backlog.md": REGISTRY, "plans/fin-plan.md": plan(MERGED) });
    // The earlier tests' kept branches go: these two start fresh from dev, as new.sh's do.
    for (const b of ["prd/fin", "prd/fixes-x"])
      if (git(main, "branch", "--list", b)) git(main, "branch", "-D", b);
    prdWorktree("fin");
    prdWorktree("fixes-x");
    const head = git(main, "rev-parse", "HEAD");
    for (const t of ["fin", "fixes-x"]) {
      const r = run("rm.sh", [t, "--no-registry", "--force"]);
      expect(r.status).toBe(0);
      expect(r.stdout).not.toMatch(/done|hot files/);
      expect(r.stdout).toContain(`Removed ${t} and its branch prd/${t}`);
    }
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
    const rows = JSON.parse(backlog("prd", "list", "--json"));
    expect(rows.find((r) => r.topic === "fin").flags).toEqual(["hold"]);
    expect(rows.find((r) => r.topic === "fixes-x").hot).toEqual(["loops/", "docs/"]);
  });

  // RISA-1571: rm marks its session record before any teardown, so a session that ends while the
  // worktree is still here (here, a removal git refuses) reads to the dispatcher as closed, not dead.
  it("marks the topic's session record removing before its teardown, kept when the removal stops", () => {
    prdWorktree("lck");
    git(main, "worktree", "lock", join(loops, "lck"));
    mkdirSync(sessions, { recursive: true });
    const record = join(sessions, "prd-lck.json");
    writeFileSync(record, JSON.stringify({ pid: 999_999, started: "2026-01-01T00:00:00Z", managed: true }));
    const r = run("rm.sh", ["lck", "--force"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("locked");
    expect(existsSync(join(loops, "lck"))).toBe(true);
    const after = JSON.parse(readFileSync(record, "utf8"));
    expect(after).toMatchObject({ pid: 999_999, managed: true });
    expect(after.removing).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    git(main, "worktree", "unlock", join(loops, "lck"));
    expect(run("rm.sh", ["lck", "--force"]).status).toBe(0);
    expect(existsSync(record)).toBe(false);
  });
});

// RISA-2505: an orchestrator runs rm from inside its own worktree as its last step, and rm ends
// its session. A topic left undone (--force past its unlanded items) read planned to the
// dispatcher, which started it again on its kept branch, the session never seeing rm's lines.
describe("rm run by the topic's own session from inside its worktree", () => {
  // A claude stand-in under session.sh: runs rm from its cwd, then notes rm's code.
  const SELF_STUB = `#!/usr/bin/env bash
trap 'echo ended >> "$STUB_STATE/log"; exit 143' TERM
mkdir -p "$STUB_STATE"
bash "$RM_SH" "$RM_NAME" \${RM_ARGS:-} > "$STUB_STATE/rm.out" 2> "$STUB_STATE/rm.err" &
wait $!
echo "rm $?" >> "$STUB_STATE/log"
`;
  const REG = `# Backlog tracker

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`ins\` | — | — | — | landed |
| \`inl\` | — | — | — | landed, an item left |

## Items

### B-3 · bug · A follow-up

- status: triaged
- prd: inl
`;
  /** prd/<topic>, merged into dev, with the store's plan files beside its plan, excluded from git. */
  const landed = (topic) => {
    const dir = join(loops, topic);
    git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
    writeFileSync(join(dir, `plans/${topic}-prd.md`), "# PRD\n");
    return dir;
  };
  /** Its session (session.sh prd-<topic>) running rm from inside; the stub's log and rm's output. */
  const rmFromInside = (topic, args = "") => {
    const bin = testTempDir("rm-self-");
    const stub = join(bin, "claude-stub");
    writeFileSync(stub, SELF_STUB);
    chmodSync(stub, 0o755);
    const state = join(root, "state");
    runGroup("bash", [join(main, "loops/session.sh"), `prd-${topic}`, "--", "x"], {
      cwd: join(loops, topic),
      encoding: "utf8",
      env: { ...env, RISA_CLAUDE_BIN: stub, RM_SH: join(main, "loops/rm.sh"), RM_NAME: topic, RM_ARGS: args },
    });
    const read = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), "utf8") : "");
    return { log: read("log"), stdout: read("rm.out"), stderr: read("rm.err") };
  };
  const flagsOf = (topic) =>
    JSON.parse(backlog("prd", "list", "--json")).find((r) => r.topic === topic).flags;
  beforeAll(() => {
    for (const [f, text] of Object.entries({
      "plans/backlog.md": REG,
      "plans/ins-plan.md": plan(MERGED),
      "plans/inl-plan.md": plan(MERGED),
    }))
      writeFileSync(join(main, f), text);
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "chore: fixture");
    const exclude = join(
      git(main, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      "info/exclude",
    );
    mkdirSync(join(exclude, ".."), { recursive: true });
    writeFileSync(exclude, "plans/ins-*.md\nplans/inl-*.md\n");
  }, scaledWait(60_000));

  it("removes a landed topic's worktree and marks its row done before ending the session", () => {
    const dir = landed("ins");
    const r = rmFromInside("ins");
    expect(r.stderr).toBe("");
    expect(existsSync(dir)).toBe(false);
    expect(flagsOf("ins")).toContain("done");
    expect(r.log).toContain("ended");
  });

  it("with an item not landed, --force refuses non-zero naming the row, removing nothing and leaving the session up", () => {
    const dir = landed("inl");
    const r = rmFromInside("inl", "--force");
    expect(r.log).toMatch(/^rm [1-9]/m);
    expect(r.log).not.toContain("ended");
    expect(r.stderr).toMatch(/inl's row not done.*nothing was removed/);
    expect(existsSync(dir)).toBe(true);
    expect(flagsOf("inl")).not.toContain("done");
  });
});

// RISA-2110: a headless slice idles after its hand-off; removing its worktree ends its live session.
describe("removing a slice worktree ends its headless slice session", () => {
  const STOP_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STOP_CALLS"
[[ $1 != stop ]] || exit "\${STOP_CODE:-0}"
`;
  /** A slice/w/<n> worktree with nothing past dev; its session record, when given, live or not. */
  const slice = (n, rec) => {
    git(main, "worktree", "add", "-q", "-b", `slice/w/${n}`, join(loops, `w-${n}`), "dev");
    if (!rec) return;
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, `slice-w-${n}.json`),
      JSON.stringify({ kind: "slice", headless: "true", ...rec }),
    );
  };
  const liveRec = () => {
    const child = spawnGroup("sleep", ["600"], { stdio: "ignore" });
    return { pid: child.pid, started: new Date().toISOString(), bgId: "ab12cd34", configDir: "" };
  };
  const rm = (n, extra = {}) => {
    const dir = testTempDir("rm-slice-stub-");
    const bin = join(dir, "claude-stub");
    writeFileSync(bin, STOP_STUB);
    chmodSync(bin, 0o755);
    const calls = join(dir, "calls");
    const r = runGroup("bash", [join(main, "loops/rm.sh"), `w-${n}`], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, RISA_CLAUDE_BIN: bin, STOP_CALLS: calls, ...extra },
    });
    const stops = existsSync(calls)
      ? readFileSync(calls, "utf8")
          .split("\n")
          .filter((l) => l.startsWith("stop"))
      : [];
    return { ...r, stops };
  };

  it("stops a live record once through claude stop, records its end, and removes the worktree", () => {
    slice(5, liveRec());
    const r = rm(5);
    expect(r.status).toBe(0);
    expect(r.stops).toEqual(["stop ab12cd34"]);
    expect(r.stdout).toContain("rm: ended slice-w-5's session");
    expect(JSON.parse(readFileSync(join(sessions, "slice-w-5.json"), "utf8")).ended).toBeTruthy();
    expect(existsSync(join(loops, "w-5"))).toBe(false);
  });

  it("removes the worktree with no record or a dead one, stopping nothing", () => {
    slice(6);
    slice(7, { pid: 999_999, started: "2026-01-01T00:00:00Z", bgId: "dead0000" });
    for (const n of [6, 7]) {
      const r = rm(n);
      expect(r.status).toBe(0);
      expect(r.stops).toEqual([]);
      expect(existsSync(join(loops, `w-${n}`))).toBe(false);
    }
    expect(JSON.parse(readFileSync(join(sessions, "slice-w-7.json"), "utf8")).ended).toBeUndefined();
  });

  it("removes the worktree when the stop fails, saying so in one line", () => {
    slice(8, liveRec());
    const r = rm(8, { STOP_CODE: "1" });
    expect(r.status).toBe(0);
    expect(r.stops).toEqual(["stop ab12cd34"]);
    expect(r.stderr.split("\n").filter((l) => l.includes("slice-w-8"))).toHaveLength(1);
    expect(existsSync(join(loops, "w-8"))).toBe(false);
  });
});
