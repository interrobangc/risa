// The done flag `pnpm prd rm` writes for a finished PRD, against
// test-support/rotate-fixture.mjs's throwaway repo.
// Tests ./rm.sh (the rm command).
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { storeFor } from "../../backlog/inbox-store.mjs";
import { CLAIMS_FILE, renderClaims } from "../fleet/fleet-claims.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { runGroup } from "../test-support/test-temp.mjs";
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
} from "../test-support/rotate-fixture.mjs";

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
| \`prk\` | — | — | — | landed, only a blocked item left |
| \`prkx\` | — | — | — | landed, only a blocked item left, claims unreadable |
| \`fcl\` | — | — | — | landed and finished, claimed |
| \`urg\` | — | — | — | landed and finished, its registry unreadable |
| \`uit\` | — | — | — | landed and finished, its items unreadable |

## Items

### B-1 · bug · Something

- status: triaged
- prd: std

### B-2 · bug · Still open

- status: triaged
- prd: itm

### B-3 · bug · Waits on another project

- status: blocked
- prd: prk
- waits: RC-11

### B-4 · bug · Waits on another project too

- status: blocked
- prd: prkx
- waits: RC-12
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

  // RISA-1976: a registry it can't read (here the old prose table) refuses; --force removes it.
  it("skips it with the old prose table, removing it only with --force", () => {
    commitOnDev({ "plans/backlog.md": OLD, "plans/pre-plan.md": plan(MERGED) });
    prdWorktree("pre");
    let r = run("commands/rm.sh", ["pre"]);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toMatch(/Not marking pre done: .*old prose form/);
    expect(existsSync(join(loops, "pre"))).toBe(true);
    r = run("commands/rm.sh", ["pre", "--force"]);
    expect(r.status, r.stderr).toBe(0);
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
      const r = run("commands/rm.sh", ["fin"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Marked fin done in the PRD registry (flags done)");
      expect(flagsOf("fin")).toEqual(["done"]);
      expect(git(main, "log", "-1", "--format=%s")).toMatch(/^chore\(backlog\): prd set fin: flags=done/);
    });

    // RISA-1248: merged isn't finished; rm refuses a slice left, removing nothing.
    it("refuses a merged branch with a slice left, keeping its worktree and branch", () => {
      const r = run("commands/rm.sh", ["open"]);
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
      expect(run("commands/rm.sh", [topic]).stdout).toContain(why);
    });

    it("says nothing of done for an unmerged branch, and keeps it", () => {
      const r = run("commands/rm.sh", ["unm"]);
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
      const r = run("commands/rm.sh", ["tailp"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Marked tailp done in the PRD registry (flags done)");
      expect(r.stdout).toContain(
        "Removed tailp and its branch prd/tailp, dropping its 1 commit(s) past its last landing in dev (they change only plans/tailp-plan.md)",
      );
      expect(flagsOf("tailp")).toEqual(["done"]);
      expect(git(main, "branch", "--list", "prd/tailp")).toBe("");
    });

    it("marks it done when the tail is other docs, landing them in dev first", () => {
      const r = run("commands/rm.sh", ["taild"]);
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
      const r = run("commands/rm.sh", ["tailc"]);
      expect(r.stdout).toContain(
        "Not marking tailc done: prd/tailc has 1 commit(s) past its last landing in dev that aren't Markdown only",
      );
      expect(r.stdout).toMatch(/kept prd\/tailc: it isn't merged/);
      expect(flagsOf("tailc")).toEqual([]);
    });

    // RISA-1205: a plan with no slice table reads as landedTopics reads it: finished once a landing brought code.
    it("marks a no-table plan done when only Markdown is past its landing", () => {
      const r = run("commands/rm.sh", ["ntd"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toContain("no _Status_ slice table");
      expect(r.stdout).toContain("Marked ntd done in the PRD registry (flags done)");
      expect(readFileSync(join(main, "docs/ntd-notes.md"), "utf8")).toBe("# Notes\n");
      expect(flagsOf("ntd")).toEqual(["done"]);
    });

    it("leaves a no-table plan undone with code past its landing", () => {
      const r = run("commands/rm.sh", ["ntc"]);
      expect(r.stdout).toContain(
        "Not marking ntc done: prd/ntc has 1 commit(s) past its last landing in dev that aren't Markdown only",
      );
      expect(r.stdout).toMatch(/kept prd\/ntc: it isn't merged/);
      expect(flagsOf("ntc")).toEqual([]);
    });

    it("with its worktree gone, lands the Markdown tail from the branch and marks it done", () => {
      const r = run("commands/rm.sh", ["gone"]);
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
      const r = run("commands/rm.sh", ["gonec"]);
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
      const r = run("commands/rm.sh", ["itm"]);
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
      const r = run("commands/rm.sh", ["itm", "--force"]);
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
      runGroup("bash", [join(main, "loops/commands/rm.sh"), `plan-${topic}`], {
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
      // A store topic's planner checkout, detached at the trunk (commands/new.sh plan), and a plan branch's.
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
      const r = run("commands/rm.sh", ["hfree"]);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, "hfree"))).toBe(false);
      expect(flagsOf("hfree")).toEqual(["hold"]);
    });

    it("with a commit past the trunk still refuses, removing nothing", () => {
      const r = run("commands/rm.sh", ["hahead"]);
      expect(r.status).not.toBe(0);
      expect(existsSync(join(loops, "hahead"))).toBe(true);
      expect(flagsOf("hahead")).toEqual(["hold"]);
    });
  });

  // RISA-1769: a topic closed with only blocked items isn't done, so rm drops this machine's
  // running fleet claim on it; left, the lane step would land it and the home read it done.
  describe("a parked topic's fleet claim", () => {
    const AT = "2026-12-01T09:00:00.000Z";
    const claimOn = (topic, project) => ({
      project,
      topic,
      machine: "galley",
      account: null,
      at: AT,
      renewedAt: AT,
      state: "running",
    });
    let fleet = {};
    let project = "";
    let store;
    /** The claims file as rm leaves it on the store's remote. */
    const claimed = () => JSON.parse(store.read(CLAIMS_FILE)).claims.map((c) => c.topic);
    const setClaims = (text) => store.write(CLAIMS_FILE, () => text, "fixture claims", { log: () => {} });
    beforeAll(() => {
      commitOnDev({
        "plans/backlog.md": REGISTRY,
        ...Object.fromEntries(["prk", "prkx", "fcl"].map((t) => [`plans/${t}-plan.md`, plan(MERGED)])),
      });
      for (const t of ["prk", "prkx", "fcl"]) prdWorktree(t);
      const remote = join(root, "claims-store.git");
      git(root, "init", "-q", "--bare", "-b", "main", remote);
      const raw = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8"));
      project = raw.name;
      const config = join(root, "fleet-risa.json");
      writeFileSync(config, JSON.stringify({ ...raw, inbox: { repo: remote } }));
      // rm's reader and the fixture's writer share one clone: rm reads its last fetched copy.
      fleet = {
        RISA_CONFIG: config,
        RISA_MACHINE_NAME: "galley",
        RISA_INBOX_STORE: join(root, "claims-clones"),
        HOME: join(root, "claims-home"),
      };
      store = storeFor(remote, { env: { ...env, ...fleet } });
    }, scaledWait(60_000));

    it("drops this machine's running claim on a topic closed with only blocked items, never marking it done", () => {
      setClaims(renderClaims({ v: 1, claims: [claimOn("prk", project), claimOn("fcl", project)] }));
      const r = run("commands/rm.sh", ["prk"], fleet);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Not marking prk done: B-3 blocked");
      expect(existsSync(join(loops, "prk"))).toBe(false);
      expect(flagsOf("prk")).toEqual([]);
      expect(claimed()).toEqual(["fcl"]);
    });

    it("keeps the claim of a topic it marks done, for the lane step to land", () => {
      const r = run("commands/rm.sh", ["fcl"], fleet);
      expect(r.status, r.stderr).toBe(0);
      expect(flagsOf("fcl")).toEqual(["done"]);
      expect(claimed()).toEqual(["fcl"]);
    });

    it("removes the topic all the same when the claims can't be read, naming the unreleased claim", () => {
      setClaims("not json\n");
      const r = run("commands/rm.sh", ["prkx"], fleet);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, "prkx"))).toBe(false);
      expect(r.stderr).toContain(`rm: couldn't release ${project}/prkx's claim`);
    });
  });

  // RISA-1976: a close-out that can't read the registry or the topic's items is work left, so
  // the merged branch isn't deleted with the row still planned; --force removes it as before.
  describe("an unreadable registry or item list", () => {
    /** rm with the fixture's backlog tool failing each call whose args start with FAIL. */
    const rmFailing = (fail, args) => {
      const tool = join(main, "backlog/backlog.mjs");
      const original = readFileSync(tool, "utf8");
      const inject = `if (process.argv.slice(2).join(" ").startsWith(${JSON.stringify(fail)})) { console.error("injected: read fails"); process.exit(1); }\n`;
      writeFileSync(tool, inject + original.replace(/^#!.*\n/, ""));
      try {
        return run("commands/rm.sh", args);
      } finally {
        writeFileSync(tool, original);
      }
    };
    beforeAll(() => {
      commitOnDev({
        "plans/backlog.md": REGISTRY,
        "plans/urg-plan.md": plan(MERGED),
        "plans/uit-plan.md": plan(MERGED),
      });
      for (const t of ["urg", "uit"]) prdWorktree(t);
    }, scaledWait(60_000));

    it("refuses when the registry can't be read, keeping worktree and branch; --force removes it, the row untouched", () => {
      let r = rmFailing("prd list", ["urg"]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(
        /urg isn't done \(the PRD registry couldn't be read \(injected: read fails\)\)/,
      );
      expect(existsSync(join(loops, "urg"))).toBe(true);
      expect(git(main, "branch", "--list", "prd/urg")).not.toBe("");
      r = rmFailing("prd list", ["urg", "--force"]);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, "urg"))).toBe(false);
      expect(flagsOf("urg")).toEqual([]);
    });

    it("refuses when its items can't be read, removing nothing", () => {
      const r = rmFailing("list --all", ["uit"]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/uit isn't done \(its items couldn't be read\)/);
      expect(existsSync(join(loops, "uit"))).toBe(true);
      expect(git(main, "branch", "--list", "prd/uit")).not.toBe("");
      expect(flagsOf("uit")).toEqual([]);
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

    let r = run("commands/rm.sh", ["fixes-x", "--force"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Cleared fixes-x's hot files in the PRD registry");
    expect(rowOf("fixes-x")).toMatchObject({ flags: ["standing", "alone"], hot: [] });
    expect(git(main, "log", "-1", "--format=%s")).toMatch(/^chore\(backlog\): prd set fixes-x: hot=—/);

    // Its slice 3 is still to run, so only --force removes it (RISA-1248).
    r = run("commands/rm.sh", ["busy", "--force"]);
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
      const r = run("commands/rm.sh", ["fin"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Marked fin done");
      expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    } finally {
      writeFileSync(file, original);
    }
  });

  it("--no-registry marks nothing done and clears no hot files (the dispatcher's undo, B-452)", () => {
    commitOnDev({ "plans/backlog.md": REGISTRY, "plans/fin-plan.md": plan(MERGED) });
    // The earlier tests' kept branches go: these two start fresh from dev, as commands/new.sh's do.
    for (const b of ["prd/fin", "prd/fixes-x"])
      if (git(main, "branch", "--list", b)) git(main, "branch", "-D", b);
    prdWorktree("fin");
    prdWorktree("fixes-x");
    const head = git(main, "rev-parse", "HEAD");
    for (const t of ["fin", "fixes-x"]) {
      const r = run("commands/rm.sh", [t, "--no-registry", "--force"]);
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
    const r = run("commands/rm.sh", ["lck", "--force"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("locked");
    expect(existsSync(join(loops, "lck"))).toBe(true);
    const after = JSON.parse(readFileSync(record, "utf8"));
    expect(after).toMatchObject({ pid: 999_999, managed: true });
    expect(after.removing).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    git(main, "worktree", "unlock", join(loops, "lck"));
    expect(run("commands/rm.sh", ["lck", "--force"]).status).toBe(0);
    expect(existsSync(record)).toBe(false);
  });
});

// RISA-1958: git deletes the worktree folder, then fails on its admin folder (a stray write
// into `.git/worktrees/<name>`): rm prunes the dangling entry and finishes the removal.
describe("a worktree removal git fails on a leftover admin folder", () => {
  const REAL_GIT = runGroup("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  // A git that runs every call for real but `worktree remove`: that one removes the folder
  // (LEAVE unset) or not (LEAVE=1), then leaves a non-empty admin folder and fails as git does.
  const STUB_GIT = `#!/usr/bin/env bash
if [[ " $* " == *" worktree remove "* ]]; then
  [[ -n \${LEAVE:-} ]] || "${REAL_GIT}" "$@" || exit
  mkdir -p "$ADMIN" && echo x > "$ADMIN/stray"
  echo "error: failed to delete '$ADMIN': Directory not empty" >&2
  exit 1
fi
exec "${REAL_GIT}" "$@"
`;
  const rmWith = (n, extra = {}) => {
    const name = `w-${n}`;
    git(main, "worktree", "add", "-q", "-b", `slice/w/${n}`, join(loops, name), "prd/w");
    mkdirSync(join(loops, ".slots", `${n}`), { recursive: true });
    writeFileSync(join(loops, ".slots", `${n}`, "name"), `${name}\n`);
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, `slice-${name}.json`), JSON.stringify({ kind: "slice", pid: 999_999 }));
    const bin = join(root, `git-stub-${n}`);
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), STUB_GIT);
    chmodSync(join(bin, "git"), 0o755);
    const admin = join(main, ".git/worktrees", name);
    const r = run("commands/rm.sh", [name], { PATH: `${bin}:${env.PATH}`, ADMIN: admin, ...extra });
    return { r, name, admin };
  };

  it("prunes the leftover and finishes: worktree unlisted, branch deleted, slot released", () => {
    const { r, name, admin } = rmWith(71);
    expect(r.status, r.stderr).toBe(0);
    expect(git(main, "worktree", "list", "--porcelain")).not.toContain(join(loops, name));
    expect(existsSync(admin)).toBe(false);
    expect(git(main, "branch", "--list", "slice/w/71")).toBe("");
    expect(existsSync(join(loops, ".slots", "71"))).toBe(false);
  });

  it("with the folder still there (a real refusal), fails with git's message, keeping branch and record", () => {
    const { r, name } = rmWith(72, { LEAVE: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Directory not empty");
    expect(existsSync(join(loops, name))).toBe(true);
    expect(git(main, "branch", "--list", "slice/w/72")).not.toBe("");
    expect(existsSync(join(sessions, `slice-${name}.json`))).toBe(true);
  });
});
