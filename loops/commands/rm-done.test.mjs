// The done flag `pnpm prd rm` writes for a finished PRD, against
// test-support/rotate-fixture.mjs's throwaway repo.
// Tests ./rm.sh (the rm command).
// One rm.sh is about a second and a half of node starts alone, so the cases run concurrently,
// each on its own copy of the fixture built once, setting up only the topics it removes
// (RISA-3998): run one after another they took 114 s in CI.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { CLAIMS_FILE, renderClaims } from "../scheduling/claim-rules.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyFixture, removeTemp, runGroup, spawnGroup } from "../test-support/test-temp.mjs";
import {
  env as fixtureEnv,
  git,
  MERGED,
  plan,
  root as fixtureRoot,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";

// The limits follow the load as this file starts, not only as the run did (RISA-994). A case
// gets three times the base, as land-gate-fixture.mjs's concurrent landings (RISA-3862): it shares
// the cores with the four others Vitest runs beside it, and at a load of 12-14 on an 8-core Mac its
// one or two rm.sh runs took 48-71 s (RISA-4416).
vi.setConfig({
  testTimeout: scaledWait(3 * BASE.testTimeout),
  hookTimeout: scaledWait(BASE.hookTimeout),
});
useRotateRepo();

/** @typedef {{ onTestFinished: (fn: () => void) => void }} Context */
/** @typedef {{ status: number | null, stdout: string, stderr: string }} Ran */

/**
 * A case's own copy of the fixture (`root`, its repo `main` with `loops` and `sessions`, its
 * `env`), removed when the case ends, and the commands run in it, each spawned so cases run
 * side by side: `run` (a loops/ script), `node` (a command in the repo), `backlog` (the
 * repo's backlog tool's output), `flagsOf` and `rowOf` (a registry row's flags, the row), and
 * the setups `commitOnDev` and `prdWorktree`.
 */
const box = (/** @type {Context} */ { onTestFinished }) => {
  const root = copyFixture(fixtureRoot, "rm-done-", ["repo"]);
  onTestFinished(() => removeTemp(root));
  const moved = (/** @type {string} */ text) => text.replaceAll(fixtureRoot, root);
  const main = join(root, "repo");
  // The fixture's prd/w worktree: its two links name the fixture's paths.
  for (const f of [join(main, ".loops/w/.git"), join(main, ".git/worktrees/w/gitdir")])
    writeFileSync(f, moved(readFileSync(f, "utf8")));
  const env = Object.fromEntries(Object.entries(fixtureEnv).map(([k, v]) => [k, moved(String(v))]));
  const loops = join(main, ".loops");
  const sessions = join(loops, ".sessions");
  /** CMD ARGS from the repo with EXTRA in its env, in a process group the case's end kills. */
  const node = (/** @type {string} */ cmd, /** @type {string[]} */ args, extra = {}) =>
    /** @type {Promise<Ran>} */ (
      new Promise((resolve, reject) => {
        const child = spawnGroup(cmd, args, {
          cwd: main,
          env: { ...env, ...extra },
          stdio: ["ignore", "pipe", "pipe"],
          onFinished: onTestFinished,
        });
        let stdout = "";
        let stderr = "";
        child.stdout?.setEncoding("utf8");
        child.stderr?.setEncoding("utf8");
        child.stdout?.on("data", (d) => (stdout += d));
        child.stderr?.on("data", (d) => (stderr += d));
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      })
    );
  const run = (/** @type {string} */ script, /** @type {string[]} */ args, extra = {}) =>
    node("bash", [join(main, "loops", script), ...args], extra);
  const backlog = async (/** @type {string[]} */ ...args) => {
    const r = await node("node", [join(main, "loops/commands/backlog-front.ts"), ...args]);
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  const rowOf = async (/** @type {string} */ topic) =>
    JSON.parse(await backlog("prd", "list", "--json")).find((r) => r.topic === topic);
  const flagsOf = async (/** @type {string} */ topic) => (await rowOf(topic)).flags;
  const commitOnDev = (/** @type {Record<string, string>} */ files) => {
    for (const [f, text] of Object.entries(files)) writeFileSync(join(main, f), text);
    git(main, "add", ...Object.keys(files));
    git(main, "commit", "-q", "-m", "chore: fixture");
  };
  /** A prd/<topic> worktree; unmerged gets a commit dev lacks. */
  const prdWorktree = (/** @type {string} */ topic, { merged = true } = {}) => {
    const dir = join(loops, topic);
    git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
    if (!merged) {
      writeFileSync(join(dir, "extra.txt"), "x\n");
      git(dir, "add", "extra.txt");
      git(dir, "commit", "-q", "-m", "feat: extra");
    }
  };
  return { root, main, loops, sessions, env, node, run, backlog, rowOf, flagsOf, commitOnDev, prdWorktree };
};

/** SOURCE with LINE put first in the body of its exported function FN. */
const inBody = (/** @type {string} */ source, /** @type {string} */ fn, /** @type {string} */ line) => {
  const at = source.indexOf(`export function ${fn}(`);
  const body = source.indexOf(") {\n", at);
  expect(at, fn).toBeGreaterThan(-1);
  return `${source.slice(0, body + 4)}${line}\n${source.slice(body + 4)}`;
};

describe.concurrent("pnpm prd rm marks a finished PRD done", () => {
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
| \`ptri\` | — | — | — | landed, only a triaged follow-up left |

## Items

### B-1 · bug · Something

- status: triaged
- prd: std

### B-2 · bug · Still open

- status: inbox
- prd: itm

### B-3 · bug · Waits on another project

- status: blocked
- prd: prk
- waits: RC-11

### B-4 · bug · Waits on another project too

- status: blocked
- prd: prkx
- waits: RC-12

### B-5 · bug · A follow-up filed during the run

- status: triaged
- prd: ptri
`;
  const OLD = `# Backlog tracker

Intro.

## PRDs

| PRD | Doc | Depends on | Hot files |
| --- | --- | ---------- | --------- |
| \`pre\` | [plan](pre-plan.md) | — | — |

## Items
`;
  const TODO = plan(`${MERGED}\n| 3 | 2 | not started | |`);

  // RISA-1976: a registry it can't read (here the old prose table) refuses; --force removes it.
  it("skips it with the old prose table, removing it only with --force", async (context) => {
    const { loops, run, commitOnDev, prdWorktree } = box(context);
    commitOnDev({ "plans/backlog.md": OLD, "plans/pre-plan.md": plan(MERGED) });
    prdWorktree("pre");
    let r = await run("commands/rm.sh", ["pre"]);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toMatch(/Not marking pre done: .*old prose form/);
    expect(existsSync(join(loops, "pre"))).toBe(true);
    r = await run("commands/rm.sh", ["pre", "--force"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Removed pre and its branch prd\/pre/);
  });

  describe("sets done only for a merged branch with no slice left, keeping the other flags, never for standing", () => {
    /** A case's copy with the registry, TOPIC's plan (PLAN) and its worktree. */
    const withTopic = (
      /** @type {Context} */ context,
      /** @type {string} */ topic,
      text = plan(MERGED),
      merged = true,
    ) => {
      const b = box(context);
      b.commitOnDev({ "plans/backlog.md": REGISTRY, [`plans/${topic}-plan.md`]: text });
      b.prdWorktree(topic, { merged });
      return b;
    };

    it("marks a merged branch with no slice left done", async (context) => {
      const { main, run, flagsOf } = withTopic(context, "fin");
      const r = await run("commands/rm.sh", ["fin"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Marked fin done in the PRD registry (flags done)");
      expect(await flagsOf("fin")).toEqual(["done"]);
      expect(git(main, "log", "-1", "--format=%s")).toMatch(/^chore\(backlog\): prd set fin: flags=done/);
    });

    // RISA-1248: merged isn't finished; rm refuses a slice left, removing nothing.
    it("refuses a merged branch with a slice left, keeping its worktree and branch", async (context) => {
      const { main, loops, run, flagsOf } = withTopic(context, "open", TODO);
      const r = await run("commands/rm.sh", ["open"]);
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain("Not marking open done: slices 3 are still to run (plans/open-plan.md)");
      expect(r.stderr).toMatch(
        /rm: open isn't done \(slices 3 are still to run\), so nothing was removed: .* rm open --force/,
      );
      expect(existsSync(join(loops, "open"))).toBe(true);
      expect(git(main, "branch", "--list", "prd/open")).not.toBe("");
      // its flags as they were
      expect(await flagsOf("open")).not.toContain("done");
    });

    it.for([
      ["std", "Not marking std done: std is standing: it never finishes", plan(MERGED), ["standing"]],
      [
        "notable",
        "Not marking notable done: plans/notable-plan.md has no _Status_ slice table",
        "# Plan\n\n## Status\n\nAll in.\n",
        [],
      ],
    ])("leaves %s undone and says why", async ([topic, why, text, flags], context) => {
      const { run, flagsOf } = withTopic(context, topic, text);
      expect((await run("commands/rm.sh", [topic])).stdout).toContain(why);
      // its flags as they were: never done, standing kept
      expect(await flagsOf(topic)).toEqual(flags);
    });

    it("says nothing of done for an unmerged branch, and keeps it", async (context) => {
      const { run, flagsOf } = withTopic(context, "unm", plan(MERGED), false);
      const r = await run("commands/rm.sh", ["unm"]);
      expect(r.stdout).not.toMatch(/done/);
      expect(r.stdout).toMatch(/kept prd\/unm: it isn't merged/);
      expect(await flagsOf("unm")).not.toContain("done");
    });
  });

  // B-431: the orchestrator's 'landed' commit after the final land left the branch
  // unmerged, so rm kept it and never set done, and the dispatcher started it again.
  describe("a landed branch with a tail past its landing", () => {
    const NO_TABLE = "# Plan\n\n## Status\n\nAll in: closed out.\n";
    /**
     * A case's copy with the registry and TOPIC's plan (TEXT), its prd/<topic> a commit landed in
     * dev with a merge, then TAIL committed on the branch; KEEP false removes its worktree, as an
     * earlier rm that kept the branch for its tail did (RISA-1205).
     */
    const landed = (
      /** @type {Context} */ context,
      /** @type {string} */ topic,
      /** @type {Record<string, string>} */ tail,
      { text = plan(MERGED), keep = true } = {},
    ) => {
      const b = box(context);
      const { main, loops } = b;
      b.commitOnDev({ "plans/backlog.md": REGISTRY, [`plans/${topic}-plan.md`]: text });
      const dir = join(loops, topic);
      git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
      writeFileSync(join(dir, `${topic}.txt`), "work\n");
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", `feat(${topic}): work`);
      git(main, "merge", "-q", "--no-ff", "-m", `feat(${topic}): land`, `prd/${topic}`);
      for (const [f, body] of Object.entries(tail)) {
        mkdirSync(join(dir, f, ".."), { recursive: true });
        writeFileSync(join(dir, f), body);
      }
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", `docs(${topic}): landed`);
      if (!keep) git(main, "worktree", "remove", dir);
      return b;
    };

    it("marks it done when the tail changes only its plan, and drops the tail with the branch", async (context) => {
      const { main, run, flagsOf } = landed(context, "tailp", {
        "plans/tailp-plan.md": `${plan(MERGED)}\nLanded in dev.\n`,
      });
      const r = await run("commands/rm.sh", ["tailp"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Marked tailp done in the PRD registry (flags done)");
      expect(r.stdout).toContain(
        "Removed tailp and its branch prd/tailp, dropping its 1 commit(s) past its last landing in dev (they change only plans/tailp-plan.md)",
      );
      expect(await flagsOf("tailp")).toEqual(["done"]);
      expect(git(main, "branch", "--list", "prd/tailp")).toBe("");
    });

    it("marks it done when the tail is other docs, landing them in dev first", async (context) => {
      const { main, run } = landed(context, "taild", { "docs/tail-notes.md": "# Notes\n" });
      const r = await run("commands/rm.sh", ["taild"]);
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

    it("leaves it undone, branch kept, when the tail has code", async (context) => {
      const { run, flagsOf } = landed(context, "tailc", {
        "plans/tailc-plan.md": `${plan(MERGED)}\nLanded.\n`,
        "code.mjs": "x\n",
      });
      const r = await run("commands/rm.sh", ["tailc"]);
      expect(r.stdout).toContain(
        "Not marking tailc done: prd/tailc has 1 commit(s) past its last landing in dev that aren't Markdown only",
      );
      expect(r.stdout).toMatch(/kept prd\/tailc: it isn't merged/);
      expect(await flagsOf("tailc")).toEqual([]);
    });

    // RISA-1205: a plan with no slice table reads as landedTopics reads it: finished once a landing brought code.
    it("marks a no-table plan done when only Markdown is past its landing", async (context) => {
      const { main, run, flagsOf } = landed(
        context,
        "ntd",
        { "docs/ntd-notes.md": "# Notes\n" },
        { text: NO_TABLE },
      );
      const r = await run("commands/rm.sh", ["ntd"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toContain("no _Status_ slice table");
      expect(r.stdout).toContain("Marked ntd done in the PRD registry (flags done)");
      expect(readFileSync(join(main, "docs/ntd-notes.md"), "utf8")).toBe("# Notes\n");
      expect(await flagsOf("ntd")).toEqual(["done"]);
    });

    it("leaves a no-table plan undone with code past its landing", async (context) => {
      const { run, flagsOf } = landed(context, "ntc", { "ntc-more.mjs": "x\n" }, { text: NO_TABLE });
      const r = await run("commands/rm.sh", ["ntc"]);
      expect(r.stdout).toContain(
        "Not marking ntc done: prd/ntc has 1 commit(s) past its last landing in dev that aren't Markdown only",
      );
      expect(r.stdout).toMatch(/kept prd\/ntc: it isn't merged/);
      expect(await flagsOf("ntc")).toEqual([]);
    });

    it("with its worktree gone, lands the Markdown tail from the branch and marks it done", async (context) => {
      const { main, run, flagsOf } = landed(
        context,
        "gone",
        { "docs/gone-notes.md": "# Gone\n" },
        { keep: false },
      );
      const r = await run("commands/rm.sh", ["gone"]);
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
      expect(await flagsOf("gone")).toEqual(["done"]);
    });

    it("with its worktree gone and code past its landing, refuses, changes nothing and names what to run", async (context) => {
      const { main, run, flagsOf } = landed(context, "gonec", { "gonec-more.mjs": "x\n" }, { keep: false });
      const head = git(main, "rev-parse", "HEAD");
      const r = await run("commands/rm.sh", ["gonec"]);
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain("Not marking gonec done: prd/gonec has 1 commit(s) past its last landing");
      expect(r.stderr).toMatch(/gonec has no worktree at .* and isn't done .*nothing was changed/);
      expect(r.stderr).toMatch(/run `cd .+ && .+ start gonec` to put it back, .* then `.+ rm gonec`/);
      expect(git(main, "rev-parse", "HEAD")).toBe(head);
      expect(git(main, "branch", "--list", "prd/gonec")).not.toBe("");
      expect(await flagsOf("gonec")).toEqual([]);
    });

    // RISA-4141: rm parked a landed topic with only triaged follow-ups and deleted its branch, so the
    // dispatcher's landed guard (it reads the branch) no longer saw the landing and started the
    // planned row again every tick. The branch stays, and the guard still holds the topic.
    it("parks a landed topic with only a triaged follow-up, keeping its branch for the landed guard", async (context) => {
      const { main, loops, node, run, flagsOf } = landed(context, "ptri", {
        "plans/ptri-plan.md": `${plan(MERGED)}\nLanded in dev.\n`,
      });
      const r = await run("commands/rm.sh", ["ptri"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Not marking ptri done: B-5 triaged");
      expect(r.stdout).toContain("Removed ptri (branch prd/ptri kept: it marks ptri landed");
      expect(existsSync(join(loops, "ptri"))).toBe(false);
      expect(git(main, "branch", "--list", "prd/ptri")).not.toBe("");
      expect(await flagsOf("ptri")).toEqual([]);
      // The guard's read (rule 8; its triaged items it leaves to rm's park: landed-now.ts withItemsLanded).
      const guard = await node("node", [
        "--input-type=module",
        "-e",
        `const { landedTopics } = await import(${JSON.stringify(join(import.meta.dirname, "../landing/landed-items.ts"))});
console.log(JSON.stringify(Object.keys(landedTopics(process.cwd(), ["ptri"], "dev"))));`,
      ]);
      expect(guard.status, guard.stderr).toBe(0);
      expect(JSON.parse(guard.stdout.trim().split("\n").at(-1) ?? "")).toEqual(["ptri"]);
    });

    /** A case's copy with the registry, itm's plan and its merged worktree. */
    const withItem = (/** @type {Context} */ context) => {
      const b = box(context);
      b.commitOnDev({ "plans/backlog.md": REGISTRY, "plans/itm-plan.md": plan(MERGED) });
      b.prdWorktree("itm");
      return b;
    };

    // RISA-1248: a merged topic with an item not landed isn't removed without --force.
    it("refuses a merged topic while one of its items isn't landed, keeping its worktree and branch", async (context) => {
      const { main, loops, run, flagsOf } = withItem(context);
      const head = git(main, "rev-parse", "HEAD");
      const r = await run("commands/rm.sh", ["itm"]);
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain("Not marking itm done: B-2 aren't landed yet");
      expect(r.stderr).toMatch(
        /rm: itm isn't done \(B-2 aren't landed yet\), so nothing was removed: .* rm itm --force/,
      );
      expect(existsSync(join(loops, "itm"))).toBe(true);
      expect(git(main, "branch", "--list", "prd/itm")).not.toBe("");
      expect(git(main, "rev-parse", "HEAD")).toBe(head);
      expect(await flagsOf("itm")).toEqual([]);
    });

    it("with --force removes a merged topic with an item not landed, never marking it done", async (context) => {
      const { main, loops, run, flagsOf } = withItem(context);
      const r = await run("commands/rm.sh", ["itm", "--force"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Not marking itm done: B-2 aren't landed yet");
      expect(r.stdout).toContain("Removed itm and its branch prd/itm (merged into dev)");
      expect(existsSync(join(loops, "itm"))).toBe(false);
      expect(git(main, "branch", "--list", "prd/itm")).toBe("");
      expect(await flagsOf("itm")).toEqual([]);
    });
  });

  // RISA-1874: a planner's worktree (plan-<topic>) goes with its row as it was: rm owns none of
  // its flags, so a hold (the user's) survives, and so does the state it gives the row.
  describe("removing a plan-<topic> worktree keeps its row's flags", () => {
    it.for([
      ["pheld", ["design", "hold"], "hold"],
      ["pbheld", ["design", "hold"], "hold"],
      ["pfree", ["design"], "planned"],
    ])("removing plan-%s leaves its flags %j and state %s", async ([topic, flags, state], context) => {
      const { main, loops, sessions, env, run, rowOf, commitOnDev } = box(context);
      commitOnDev({ "plans/backlog.md": REGISTRY, [`plans/${topic}-plan.md`]: TODO });
      if (topic === "pbheld") {
        // A plan branch's planner checkout.
        const prefix = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8")).branches?.prefixes?.plan ?? "plan/";
        git(main, "worktree", "add", "-q", "-b", `${prefix}${topic}`, join(loops, `plan-${topic}`), "dev");
      } else {
        // A store topic's planner checkout, detached at the trunk (commands/new.sh plan).
        git(main, "worktree", "add", "-q", "--detach", join(loops, `plan-${topic}`), "dev");
      }
      const before = await rowOf(topic);
      expect(before).toMatchObject({ flags, state });
      const head = git(main, "rev-parse", "HEAD");
      const r = await run("commands/rm.sh", [`plan-${topic}`], { RISA_SESSIONS_DIR: sessions });
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, `plan-${topic}`))).toBe(false);
      expect(await rowOf(topic)).toEqual(before);
      expect(git(main, "rev-parse", "HEAD")).toBe(head);
    });
  });

  // RISA-2227: a held topic's worktree alone makes it read running (its hot files park
  // standing topics); with nothing of its own on it, plain rm frees it, its hold kept.
  describe("a held topic with nothing of its own", () => {
    it("is removed by plain rm with slices left, its hold kept and never marked done", async (context) => {
      const { loops, run, flagsOf, commitOnDev, prdWorktree } = box(context);
      commitOnDev({ "plans/backlog.md": REGISTRY, "plans/hfree-plan.md": TODO });
      prdWorktree("hfree");
      const r = await run("commands/rm.sh", ["hfree"]);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, "hfree"))).toBe(false);
      expect(await flagsOf("hfree")).toEqual(["hold"]);
    });

    it("with a commit past the trunk still refuses, removing nothing", async (context) => {
      const { main, loops, run, flagsOf, commitOnDev } = box(context);
      commitOnDev({ "plans/backlog.md": REGISTRY, "plans/hahead-plan.md": TODO });
      // Landed once, then one plan commit past dev: a commit of its own.
      const dir = join(loops, "hahead");
      git(main, "worktree", "add", "-q", "-b", "prd/hahead", dir, "dev");
      writeFileSync(join(dir, "hahead.txt"), "work\n");
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "feat(hahead): work");
      git(main, "merge", "-q", "--no-ff", "-m", "feat(hahead): land", "prd/hahead");
      writeFileSync(join(dir, "plans/hahead-plan.md"), `${TODO}\nLanded slice 2.\n`);
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "docs(hahead): landed");
      const r = await run("commands/rm.sh", ["hahead"]);
      expect(r.status).not.toBe(0);
      expect(existsSync(join(loops, "hahead"))).toBe(true);
      expect(await flagsOf("hahead")).toEqual(["hold"]);
    });
  });

  // RISA-1769: a topic closed with only blocked items isn't done, so rm drops this machine's
  // running fleet claim on it; left, the lane step would land it and the home read it done.
  describe("a parked topic's fleet claim", () => {
    const AT = "2026-12-01T09:00:00.000Z";
    const claimOn = (/** @type {string} */ topic, /** @type {string} */ project) => ({
      project,
      topic,
      machine: "galley",
      account: null,
      at: AT,
      renewedAt: AT,
      state: "running",
    });
    /**
     * A case's copy with TOPIC's merged worktree and a claims store: `fleet`, rm's env for it,
     * `project`, `setClaims` and `claimed` (the claims file as rm leaves it on the store's remote).
     */
    const claims = (/** @type {Context} */ context, /** @type {string} */ topic) => {
      const b = box(context);
      b.commitOnDev({ "plans/backlog.md": REGISTRY, [`plans/${topic}-plan.md`]: plan(MERGED) });
      b.prdWorktree(topic);
      const remote = join(b.root, "claims-store.git");
      git(b.root, "init", "-q", "--bare", "-b", "main", remote);
      const raw = JSON.parse(readFileSync(b.env.RISA_CONFIG, "utf8"));
      const config = join(b.root, "fleet-risa.json");
      writeFileSync(config, JSON.stringify({ ...raw, inbox: { repo: remote } }));
      // rm's reader and the fixture's writer share one clone: rm reads its last fetched copy.
      const fleet = {
        RISA_CONFIG: config,
        RISA_MACHINE_NAME: "galley",
        RISA_INBOX_STORE: join(b.root, "claims-clones"),
        HOME: join(b.root, "claims-home"),
      };
      const store = storeFor(remote, { env: { ...b.env, ...fleet } });
      return {
        ...b,
        fleet,
        project: raw.name,
        setClaims: (/** @type {string} */ text) =>
          store.write(CLAIMS_FILE, () => text, "fixture claims", { log: () => {} }),
        claimed: () => JSON.parse(store.read(CLAIMS_FILE)).claims.map((c) => c.topic),
      };
    };

    it("drops this machine's running claim on a topic closed with only blocked items, never marking it done", async (context) => {
      const { loops, run, flagsOf, fleet, project, setClaims, claimed } = claims(context, "prk");
      setClaims(renderClaims({ v: 1, claims: [claimOn("prk", project), claimOn("fcl", project)] }));
      const r = await run("commands/rm.sh", ["prk"], fleet);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Not marking prk done: B-3 blocked");
      expect(existsSync(join(loops, "prk"))).toBe(false);
      expect(await flagsOf("prk")).toEqual([]);
      expect(claimed()).toEqual(["fcl"]);
    });

    it("keeps the claim of a topic it marks done, for the lane step to land", async (context) => {
      const { run, flagsOf, fleet, project, setClaims, claimed } = claims(context, "fcl");
      setClaims(renderClaims({ v: 1, claims: [claimOn("fcl", project)] }));
      const r = await run("commands/rm.sh", ["fcl"], fleet);
      expect(r.status, r.stderr).toBe(0);
      expect(await flagsOf("fcl")).toEqual(["done"]);
      expect(claimed()).toEqual(["fcl"]);
    });

    it("drops a planner's claim with its plan worktree, and keeps it while the topic's own worktree is here", async (context) => {
      const { main, loops, sessions, run, fleet, project, setClaims, claimed } = claims(context, "fcl");
      const planner = (/** @type {string} */ topic) =>
        git(main, "worktree", "add", "-q", "--detach", join(loops, `plan-${topic}`), "dev");
      setClaims(renderClaims({ v: 1, claims: [claimOn("pfree", project), claimOn("fcl", project)] }));
      for (const topic of ["pfree", "fcl"]) {
        planner(topic);
        const r = await run("commands/rm.sh", [`plan-${topic}`], { ...fleet, RISA_SESSIONS_DIR: sessions });
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(join(loops, `plan-${topic}`))).toBe(false);
      }
      // fcl's lane is still here (its prd worktree): its claim stays the lane's.
      expect(claimed()).toEqual(["fcl"]);
    });

    it("removes the topic all the same when the claims can't be read, naming the unreleased claim", async (context) => {
      const { loops, run, fleet, project, setClaims } = claims(context, "prkx");
      setClaims("not json\n");
      const r = await run("commands/rm.sh", ["prkx"], fleet);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, "prkx"))).toBe(false);
      expect(r.stderr).toContain(`rm: couldn't release ${project}/prkx's claim`);
    });
  });

  // RISA-1976: a close-out that can't read the registry or the topic's items is work left, so
  // the merged branch isn't deleted with the row still planned; --force removes it as before.
  describe("an unreadable registry or item list", () => {
    /**
     * A case's copy with TOPIC's merged worktree, its backlog failing each call of FN, a function
     * of the backlog/ file MODULE, and `rmFailing`, rm with it, which `flagsOf` reads past.
     */
    const failing = (
      /** @type {Context} */ context,
      /** @type {string} */ topic,
      /** @type {string} */ module,
      /** @type {string} */ fn,
    ) => {
      const b = box(context);
      b.commitOnDev({ "plans/backlog.md": REGISTRY, [`plans/${topic}-plan.md`]: plan(MERGED) });
      b.prdWorktree(topic);
      const tool = join(b.main, "backlog", module);
      const original = readFileSync(tool, "utf8");
      const broken = inBody(original, fn, 'throw new Error("injected: read fails");');
      const rmFailing = async (/** @type {string[]} */ args) => {
        writeFileSync(tool, broken);
        try {
          return await b.run("commands/rm.sh", args);
        } finally {
          writeFileSync(tool, original);
        }
      };
      return { ...b, rmFailing };
    };

    it("refuses when the registry can't be read, keeping worktree and branch; --force removes it, the row untouched", async (context) => {
      const { main, loops, flagsOf, rmFailing } = failing(context, "urg", "topic-facts.ts", "listRows");
      let r = await rmFailing(["urg"]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(
        /urg isn't done \(the PRD registry couldn't be read \(backlog: injected: read fails\)\)/,
      );
      expect(existsSync(join(loops, "urg"))).toBe(true);
      expect(git(main, "branch", "--list", "prd/urg")).not.toBe("");
      r = await rmFailing(["urg", "--force"]);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, "urg"))).toBe(false);
      expect(await flagsOf("urg")).toEqual([]);
    });

    it("refuses when its items can't be read, removing nothing", async (context) => {
      const { main, loops, flagsOf, rmFailing } = failing(context, "uit", "command-items.ts", "listedItems");
      const r = await rmFailing(["uit"]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/uit isn't done \(its items couldn't be read\)/);
      expect(existsSync(join(loops, "uit"))).toBe(true);
      expect(git(main, "branch", "--list", "prd/uit")).not.toBe("");
      expect(await flagsOf("uit")).toEqual([]);
    });
  });

  it("clears a standing topic's hot files when its worktree goes, keeping its flags; others keep theirs", async (context) => {
    const { main, run, rowOf, commitOnDev, prdWorktree } = box(context);
    commitOnDev({
      "plans/backlog.md": REGISTRY,
      "plans/fixes-x-plan.md": TODO,
      "plans/busy-plan.md": TODO,
    });
    prdWorktree("fixes-x", { merged: false });
    prdWorktree("busy");

    let r = await run("commands/rm.sh", ["fixes-x", "--force"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Cleared fixes-x's hot files in the PRD registry");
    expect(await rowOf("fixes-x")).toMatchObject({ flags: ["standing", "alone"], hot: [] });
    expect(git(main, "log", "-1", "--format=%s")).toMatch(/^chore\(backlog\): prd set fixes-x: hot=—/);

    // Its slice 3 is still to run, so only --force removes it (RISA-1248).
    r = await run("commands/rm.sh", ["busy", "--force"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("hot files");
    expect((await rowOf("busy")).hot).toEqual(["web/"]);
  });

  it("reads the registry once per rm (B-545)", async (context) => {
    const { root, main, run, commitOnDev, prdWorktree } = box(context);
    commitOnDev({ "plans/backlog.md": REGISTRY, "plans/fin-plan.md": plan(MERGED) });
    prdWorktree("fin");
    const file = join(main, "backlog/topic-facts.ts");
    const log = join(root, "registry-reads");
    // A counting stub: the real read, with a line appended per call.
    const count = `process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(log)}, "x\\n");`;
    writeFileSync(file, inBody(readFileSync(file, "utf8"), "listRows", count));
    const r = await run("commands/rm.sh", ["fin"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Marked fin done");
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("--no-registry marks nothing done and clears no hot files (the dispatcher's undo, B-452)", async (context) => {
    const { main, run, backlog, commitOnDev, prdWorktree } = box(context);
    commitOnDev({ "plans/backlog.md": REGISTRY, "plans/fin-plan.md": plan(MERGED) });
    prdWorktree("fin");
    prdWorktree("fixes-x");
    const head = git(main, "rev-parse", "HEAD");
    for (const t of ["fin", "fixes-x"]) {
      const r = await run("commands/rm.sh", [t, "--no-registry", "--force"]);
      expect(r.status).toBe(0);
      expect(r.stdout).not.toMatch(/done|hot files/);
      expect(r.stdout).toContain(`Removed ${t} and its branch prd/${t}`);
    }
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
    const rows = JSON.parse(await backlog("prd", "list", "--json"));
    expect(rows.find((r) => r.topic === "fin").flags).toEqual(["hold"]);
    expect(rows.find((r) => r.topic === "fixes-x").hot).toEqual(["loops/", "docs/"]);
  });

  // RISA-1571: rm marks its session record before any teardown, so a session that ends while the
  // worktree is still here (here, a removal git refuses) reads to the dispatcher as closed, not dead.
  it("marks the topic's session record removing before its teardown, kept when the removal stops", async (context) => {
    const { main, loops, sessions, run, prdWorktree } = box(context);
    prdWorktree("lck");
    git(main, "worktree", "lock", join(loops, "lck"));
    mkdirSync(sessions, { recursive: true });
    const record = join(sessions, "prd-lck.json");
    writeFileSync(record, JSON.stringify({ pid: 999_999, started: "2026-01-01T00:00:00Z", managed: true }));
    const r = await run("commands/rm.sh", ["lck", "--force"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("locked");
    expect(existsSync(join(loops, "lck"))).toBe(true);
    const after = JSON.parse(readFileSync(record, "utf8"));
    expect(after).toMatchObject({ pid: 999_999, managed: true });
    expect(after.removing).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    // A record that won't parse is marked as well, and rm says it couldn't be read; with none, none is made.
    writeFileSync(record, "{");
    const torn = await run("commands/rm.sh", ["lck", "--force"]);
    expect(torn.stderr).toContain("reading prd-lck's record failed");
    expect(Object.keys(JSON.parse(readFileSync(record, "utf8")))).toEqual(["removing"]);
    rmSync(record);
    await run("commands/rm.sh", ["lck", "--force"]);
    expect(existsSync(record)).toBe(false);
    git(main, "worktree", "unlock", join(loops, "lck"));
    expect((await run("commands/rm.sh", ["lck", "--force"])).status).toBe(0);
    expect(existsSync(record)).toBe(false);
  });
});

// RISA-4610: an rm killed inside git's removal left its record marked removing and tracked files gone.
describe.concurrent("an earlier removal cut off part way", () => {
  /** A plan worktree CUT that lost tracked files, its record marked removing unless MARKED is false. */
  const cut = (/** @type {Context} */ context, { marked = true } = {}) => {
    const b = box(context);
    const dir = join(b.loops, "plan-cut");
    git(b.main, "worktree", "add", "-q", "-b", "plan/cut", dir, "dev");
    const tracked = git(dir, "ls-files").split("\n");
    for (const f of tracked.slice(0, 3)) rmSync(join(dir, f));
    mkdirSync(b.sessions, { recursive: true });
    const record = join(b.sessions, "plan-cut.json");
    const mark = marked ? { removing: "2026-01-01T00:00:00Z" } : {};
    writeFileSync(record, JSON.stringify({ kind: "plan", topic: "cut", managed: true, ...mark }));
    return { ...b, dir, record, kept: /** @type {string} */ (tracked.at(-1)) };
  };

  it("is finished without --force, its own .git link gone too", async (context) => {
    const { run, dir, record } = cut(context);
    rmSync(join(dir, ".git"));
    const r = await run("commands/rm.sh", ["plan-cut", "--no-registry"]);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(record)).toBe(false);
  });

  it("past the folder, still gives its slot back", async (context) => {
    const { run, main, loops, dir } = cut(context);
    git(main, "worktree", "remove", "--force", dir);
    const slot = join(loops, ".slots", "7");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, "name"), "plan-cut\n");
    const r = await run("commands/rm.sh", ["plan-cut", "--no-registry"]);
    expect(r.stderr).toContain("no worktree");
    expect(existsSync(slot)).toBe(false);
  });

  it.for(
    /** @type {[string, (b: any) => void, { marked?: boolean }][]} */ ([
      ["an edit", (/** @type {any} */ b) => writeFileSync(join(b.dir, b.kept), "mine\n"), {}],
      ["a new file", (/** @type {any} */ b) => writeFileSync(join(b.dir, "mine.txt"), "mine\n"), {}],
      [
        "a new file git's config hides",
        (/** @type {any} */ b) => {
          git(b.main, "config", "status.showUntrackedFiles", "no");
          writeFileSync(join(b.dir, "mine.txt"), "mine\n");
        },
        {},
      ],
      ["no earlier removal", () => {}, { marked: false }],
    ]),
  )("refuses with %s, removing nothing", async ([, work, opts], context) => {
    const b = cut(context, opts);
    work(b);
    const before = git(b.dir, "status", "--porcelain");
    const r = await b.run("commands/rm.sh", ["plan-cut", "--no-registry"]);
    expect(r.status).not.toBe(0);
    expect(git(b.dir, "status", "--porcelain")).toBe(before);
  });
});

// RISA-1958: git deletes the worktree folder, then fails on its admin folder (a stray write
// into `.git/worktrees/<name>`): rm prunes the dangling entry and finishes the removal.
describe.concurrent("a worktree removal git fails on a leftover admin folder", () => {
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
  const rmWith = async (/** @type {Context} */ context, /** @type {number} */ n, extra = {}) => {
    const b = box(context);
    const { root, main, loops, sessions, env, run } = b;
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
    const r = await run("commands/rm.sh", [name], { PATH: `${bin}:${env.PATH}`, ADMIN: admin, ...extra });
    return { ...b, r, name, admin };
  };

  it("prunes the leftover and finishes: worktree unlisted, branch deleted, slot released", async (context) => {
    const { main, loops, r, name, admin } = await rmWith(context, 71);
    expect(r.status, r.stderr).toBe(0);
    expect(git(main, "worktree", "list", "--porcelain")).not.toContain(join(loops, name));
    expect(existsSync(admin)).toBe(false);
    expect(git(main, "branch", "--list", "slice/w/71")).toBe("");
    expect(existsSync(join(loops, ".slots", "71"))).toBe(false);
  });

  it("with the folder still there (a real refusal), fails with git's message, keeping branch and record", async (context) => {
    const { main, loops, sessions, r, name } = await rmWith(context, 72, { LEAVE: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Directory not empty");
    expect(existsSync(join(loops, name))).toBe(true);
    expect(git(main, "branch", "--list", "slice/w/72")).not.toBe("");
    expect(existsSync(join(sessions, `slice-${name}.json`))).toBe(true);
  });
});

// RISA-4430, RISA-4360: a rm of a slice worktree took 10-20 s, most of it Node starts (one per
// step after the removal) and two machine-wide lsof scans. Counted through stubs on PATH: a
// node that logs each start and runs the real one, an lsof that logs each call and finds nothing.
describe.concurrent("rm's Node starts and lsof scans", () => {
  const REGISTRY_FIN = `# Backlog tracker

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`fin\` | — | — | — | finished |

## Items
`;
  /** A case's copy with slice worktrees w-N (from prd/w), and `rmCounted`: rm with ARGS and the counts. */
  const counted = (/** @type {Context} */ context, /** @type {number[]} */ ns) => {
    const b = box(context);
    for (const n of ns)
      git(b.main, "worktree", "add", "-q", "-b", `slice/w/${n}`, join(b.loops, `w-${n}`), "prd/w");
    const bin = join(b.root, "count-bin");
    mkdirSync(bin);
    const log = join(b.root, "starts");
    writeFileSync(log, "");
    writeFileSync(
      join(bin, "node"),
      `#!/usr/bin/env bash\necho node >> "${log}"\nexec "${process.execPath}" "$@"\n`,
    );
    writeFileSync(join(bin, "lsof"), `#!/usr/bin/env bash\necho lsof >> "${log}"\n`);
    for (const f of ["node", "lsof"]) chmodSync(join(bin, f), 0o755);
    const rmCounted = async (/** @type {string[]} */ args) => {
      const r = await b.run("commands/rm.sh", args, { PATH: `${bin}:${b.env.PATH}` });
      const lines = readFileSync(log, "utf8").split("\n");
      return {
        r,
        node: lines.filter((l) => l === "node").length,
        lsof: lines.filter((l) => l === "lsof").length,
      };
    };
    return { ...b, rmCounted };
  };

  // Four since rewrite-workshop-20's part 4: every refusal is asked of rm-checks.ts, a slice's too, where the
  // shell decided a slice's own; the other three are lib.sh's two reads and rm-steps.ts.
  it("rm of one slice worktree starts at most four Node children", async (context) => {
    const { loops, rmCounted } = counted(context, [81]);
    const { r, node } = await rmCounted(["w-81"]);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(loops, "w-81"))).toBe(false);
    expect(node).toBeLessThanOrEqual(4);
  });

  // Its slot's release is a step of rm-steps.ts, no start of its own.
  it("rm of a slice worktree that holds a slot starts no more, and releases the slot", async (context) => {
    const { loops, rmCounted } = counted(context, [84]);
    mkdirSync(join(loops, ".slots/3"), { recursive: true });
    writeFileSync(join(loops, ".slots/3/name"), "w-84\n");
    const { r, node } = await rmCounted(["w-84"]);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(loops, "w-84"))).toBe(false);
    expect(existsSync(join(loops, ".slots/3"))).toBe(false);
    expect(node).toBeLessThanOrEqual(4);
  });

  // RISA-4577: the registry step was a Node per question. Every Node process is logged from inside
  // (a preload), so one started by its full path counts too; a worker thread isn't a process.
  it("a plain rm of a finished topic starts at most three Nodes for its registry step", async (context) => {
    const { root, main, run, flagsOf, commitOnDev, prdWorktree } = box(context);
    commitOnDev({ "plans/backlog.md": REGISTRY_FIN, "plans/fin-plan.md": plan(MERGED) });
    prdWorktree("fin");
    const log = join(root, "node-starts");
    const preload = join(root, "log-start.cjs");
    writeFileSync(
      preload,
      `if (require("worker_threads").isMainThread) require("fs").appendFileSync(${JSON.stringify(log)}, process.argv.slice(1).join(" ") + "\\n");\n`,
    );
    const r = await run("commands/rm.sh", ["fin"], { NODE_OPTIONS: `--require ${preload}` });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(main, ".loops/fin"))).toBe(false);
    const starts = readFileSync(log, "utf8").trim().split("\n");
    const step = starts.filter((l) =>
      /rm-checks|landed\.ts|backlog-front\.ts|rotate\.ts|cross\.ts|hub-check/.test(l),
    );
    expect(step.length, starts.join("\n")).toBeGreaterThan(0);
    expect(step.length, starts.join("\n")).toBeLessThanOrEqual(3);
    expect(await flagsOf("fin")).toEqual(["done"]);
  });

  it("rm of two worktrees in one command removes both, with at most one lsof each", async (context) => {
    const { main, loops, rmCounted } = counted(context, [82, 83]);
    const { r, lsof } = await rmCounted(["w-82", "w-83"]);
    expect(r.status, r.stderr).toBe(0);
    for (const n of [82, 83]) {
      expect(existsSync(join(loops, `w-${n}`))).toBe(false);
      expect(git(main, "branch", "--list", `slice/w/${n}`)).toBe("");
    }
    expect(lsof).toBeGreaterThan(0);
    expect(lsof).toBeLessThanOrEqual(2);
  });
});
