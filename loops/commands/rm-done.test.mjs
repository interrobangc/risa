// The done flag `pnpm prd rm` writes for a finished PRD, against
// test-support/rotate-fixture.mjs's throwaway repo.
// Tests ./rm.sh (the rm command).
// One rm.sh is about a second and a half of node starts alone, so the cases run concurrently,
// each on its own copy of the fixture built once, setting up only the topics it removes
// (RISA-3998): run one after another they took 114 s in CI. What rm decides is build/rm-rules.test.mjs's and
// rm-registry.test.mjs's, on values. What its checks answer on a real repo is asked of rm-checks.ts, many
// topics in one Node (`checked`, RISA-6004); a case that removes is one whole rm, asked all it can answer.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { freshHub, setClaims } from "../test-support/test-hub.ts";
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
 * repo's backlog tool's output), `flagsOf` and `hotOf` (a registry row's flags and hot files, read from
 * its table), `rowsBy` (the rows by topic as the backlog tool gives them, their states too), and the setups `commitOnDev` and `prdWorktree`.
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
  const rowsBy = async () =>
    Object.fromEntries(JSON.parse(await backlog("prd", "list", "--json")).map((r) => [r.topic, r]));
  /** Cell N of TOPIC's row in the registry's table, its comma-separated names (a note in brackets left out). */
  const cell = (/** @type {string} */ topic, /** @type {number} */ n) => {
    const row = readFileSync(join(main, "plans/backlog.md"), "utf8")
      .split("\n")
      .find((l) => l.startsWith(`| \`${topic}\` |`));
    if (!row) throw new Error(`no row ${topic}`);
    const text = /** @type {string} */ (row.split("|")[n]).replace(/\(.*?\)/g, "").replaceAll("`", "");
    return text.split(",").flatMap((f) => (f.trim() === "—" ? [] : [f.trim()]));
  };
  const flagsOf = (/** @type {string} */ topic) => cell(topic, 2);
  const hotOf = (/** @type {string} */ topic) => cell(topic, 4);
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
  /**
   * What rm-checks.ts answers rm.sh for each of ASKED (a worktree's name and rm's flags), in one Node: its
   * facts, or its refusal, on which rm.sh removes nothing, and what it said. WRITE: a file, written just before.
   */
  const checked = async (
    /** @type {{ name: string, force?: boolean, registry?: boolean, write?: [string, string] }[]} */ asked,
  ) => {
    const steps = asked.map(({ name, force = false, registry = true, write }) => ({
      ...{ name, write },
      args: Object.entries({
        ...{ main, loops, dir: join(loops, name), name, project: "sample", trunk: "dev", sessions },
        prefixes: "prd/ slice/ plan/ hotfix/",
        ...(force ? { force: "1" } : {}),
        ...(registry ? { registry: "1" } : {}),
      }).flatMap(([k, v]) => [`--${k}`, v]),
    }));
    const r = await node("node", [
      "--input-type=module",
      "-e",
      `import { writeFileSync } from "node:fs";
const { parseAsked, runChecks } = await import(${JSON.stringify(join(main, "loops/commands/rm-checks.ts"))});
const print = console.log;
const told = {};
for (const { name, args, write } of JSON.parse(process.argv[1])) {
  if (write) writeFileSync(...write);
  const said = [];
  console.log = console.error = (...words) => void said.push(words.join(" "));
  const answer = await runChecks(parseAsked(args), ${JSON.stringify(main)}).then(
    (facts) => ({ facts, refused: "" }),
    (e) => ({ facts: [], refused: e.message }),
  );
  told[name] = { ...answer, said: said.join("\\n") };
}
print(JSON.stringify(told));`,
      JSON.stringify(steps),
    ]);
    expect(r.status, r.stderr).toBe(0);
    return /** @type {Record<string, { facts: string[], refused: string, said: string }>} */ (
      JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "")
    );
  };
  return {
    ...{ root, main, loops, sessions, env, node, run, checked },
    ...{ rowsBy, flagsOf, hotOf, commitOnDev, prdWorktree },
  };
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
| \`unm\` | — | — | — | not merged |
| \`fixes-x\` | standing, alone | — | \`loops/\`, \`docs/\` | a fixes wave |
| \`busy\` | — | — | \`web/\` | a PRD with hot files |
| \`tailp\` | — | — | — | landed, then its plan's status |
| \`taild\` | — | — | — | landed, then docs |
| \`tailc\` | — | — | — | landed, then code |
| \`itm\` | — | — | — | an item not landed |
| \`ntd\` | — | — | — | no table, landed, then docs |
| \`gone\` | — | — | — | no worktree, landed, then docs |
| \`gonec\` | — | — | — | no worktree, landed, then code |
| \`pheld\` | design, hold (2026-12-03: waits on the user) | — | — | planned, held |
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

  describe("sets done only for a merged branch with no slice left, keeping the rest as it was", () => {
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

    // Its Nodes and its registry reads are counted too: the registry step was a Node per question
    // (RISA-4577), and read the registry more than once (B-545). Every Node process is logged from inside
    // (a preload), so one started by its full path counts too; a worker thread isn't a process.
    it("marks a merged branch with no slice left done, with one read of the registry and at most three Nodes for its registry step", async (context) => {
      const { root, main, loops, run, flagsOf } = withTopic(context, "fin");
      const append = (/** @type {string} */ log, /** @type {string} */ line) =>
        `process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(log)}, ${line});`;
      // A counting stub: the real read, with a line appended per call.
      const file = join(main, "backlog/topic-facts.ts");
      const reads = join(root, "registry-reads");
      writeFileSync(file, inBody(readFileSync(file, "utf8"), "listRows", append(reads, '"x\\n"')));
      const log = join(root, "node-starts");
      const preload = join(root, "log-start.cjs");
      writeFileSync(
        preload,
        `if (require("worker_threads").isMainThread) ${append(log, 'process.argv.slice(1).join(" ") + "\\n"')}\n`,
      );
      const r = await run("commands/rm.sh", ["fin"], { NODE_OPTIONS: `--require ${preload}` });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Marked fin done in the PRD registry (flags done)");
      expect(existsSync(join(loops, "fin"))).toBe(false);
      expect(flagsOf("fin")).toEqual(["done"]);
      expect(git(main, "log", "-1", "--format=%s")).toMatch(/^chore\(backlog\): prd set fin: flags=done/);

      expect(readFileSync(reads, "utf8").trim().split("\n")).toHaveLength(1);
      const starts = readFileSync(log, "utf8").trim().split("\n");
      const step = starts.filter((l) =>
        /rm-checks|landed\.ts|backlog-front\.ts|rotate\.ts|cross\.ts|hub-check/.test(l),
      );
      expect(step.length, starts.join("\n")).toBeGreaterThan(0);
      expect(step.length, starts.join("\n")).toBeLessThanOrEqual(3);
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
      expect(flagsOf("open")).not.toContain("done");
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
      { text = plan(MERGED), keep = true, b = box(context) } = {},
    ) => {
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
      expect(r.stdout).toMatch(/Removed tailp .*prd\/tailp, dropping its 1 commit.*plans\/tailp-plan\.md/);
      expect(flagsOf("tailp")).toEqual(["done"]);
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
      expect(r.stdout).toMatch(/Not marking tailc done: prd\/tailc has 1 commit.*Markdown/);
      expect(r.stdout).toMatch(/kept prd\/tailc: it isn't merged/);
      expect(flagsOf("tailc")).toEqual([]);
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
      expect(flagsOf("gone")).toEqual(["done"]);
    });

    // What the checks answer on one repo, the shell's part of each answer in the whole runs around this case.
    it("answers each topic: work left, an unmerged branch, code past the landing or a registry it can't read is never marked done, and what a plain rm must keep is refused", async (context) => {
      const { checked, ...b } = box(context);
      const { main, loops, commitOnDev, prdWorktree } = b;
      commitOnDev({
        "plans/backlog.md": REGISTRY,
        "plans/unm-plan.md": plan(MERGED),
        "plans/itm-plan.md": plan(MERGED),
        "plans/hfree-plan.md": TODO,
        "plans/busy-plan.md": TODO,
        "plans/pre-plan.md": plan(MERGED),
      });
      prdWorktree("unm", { merged: false });
      for (const topic of ["itm", "hfree", "busy", "fixes-x", "pre"]) prdWorktree(topic);
      // RISA-1205: a plan with no slice table reads as landedTopics reads it: finished once a landing brought code.
      landed(context, "ntd", { "docs/ntd-notes.md": "# Notes\n" }, { text: NO_TABLE, b });
      landed(context, "gonec", { "gonec-more.mjs": "x\n" }, { keep: false, b });
      // Landed once, then one plan commit past dev: a commit of its own.
      landed(context, "hahead", { "plans/hahead-plan.md": `${TODO}\nLanded slice 2.\n` }, { text: TODO, b });
      const head = git(main, "rev-parse", "HEAD");
      const told = await checked([
        { name: "unm" },
        { name: "itm" },
        { name: "hfree" },
        { name: "hahead" },
        { name: "ntd" },
        { name: "gonec" },
        { name: "busy", force: true },
        { name: "fixes-x", registry: false },
        { name: "pre", write: [join(main, "plans/backlog.md"), OLD] },
      ]);
      const of = (/** @type {string} */ topic) => {
        const { facts, refused, said } = told[topic] ?? { facts: [], refused: "not asked", said: "" };
        return { refused, said, facts, done: facts.filter((f) => f.startsWith("done=")) };
      };
      // An unmerged branch: nothing said of done; rm keeps the branch as it does the code tail's above.
      expect(of("unm")).toMatchObject({ refused: "", done: [] });
      expect(of("unm").said).not.toMatch(/done/);
      // RISA-1248: a merged topic with an item not landed.
      expect(of("itm").said).toContain("Not marking itm done: B-2 aren't landed yet");
      expect(of("itm").refused).toMatch(
        /rm: itm isn't done \(B-2 aren't landed yet\), so nothing was removed: .* rm itm --force/,
      );
      // RISA-2227: a held topic's worktree alone makes it read running (its hot files park standing topics); with
      // nothing of its own on it, plain rm frees it, its hold kept; with a commit past the trunk it refuses.
      expect(of("hfree")).toMatchObject({ refused: "", done: [] });
      expect(of("hfree").facts).toContain("held_free=hfree");
      expect(of("hahead").refused).toMatch(/^rm: hahead isn't done \(/);
      expect(of("ntd")).toMatchObject({ refused: "", done: ["done=ntd"] });
      expect(of("ntd").facts).toEqual(expect.arrayContaining(["flags=done", "tail_act=land"]));
      expect(of("ntd").said).not.toContain("no _Status_ slice table");
      expect(of("gonec").said).toContain(
        "Not marking gonec done: prd/gonec has 1 commit(s) past its last landing",
      );
      expect(of("gonec").refused).toMatch(/gonec has no worktree at .* and isn't done .*nothing was changed/);
      expect(of("gonec").refused).toMatch(
        /run `cd .+ && .+ start gonec` to put it back, .* then `.+ rm gonec`/,
      );
      // Only a standing topic's hot files go with its worktree, and with --no-registry none do.
      for (const topic of ["busy", "fixes-x"]) {
        expect(of(topic)).toMatchObject({ refused: "", done: [] });
        expect(of(topic).facts.join("\n")).not.toContain("clear_hot=");
      }
      // RISA-1976: a registry it can't read, here the old prose table.
      expect(of("pre").said).toMatch(/Not marking pre done: .*old prose form/);
      expect(of("pre").refused).toMatch(/^rm: pre isn't done \(/);
      // The checks alone changed nothing.
      expect(git(main, "rev-parse", "HEAD")).toBe(head);
      expect(existsSync(join(loops, "hfree"))).toBe(true);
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
      expect(flagsOf("ptri")).toEqual([]);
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
  });

  // RISA-1874: a planner's worktree (plan-<topic>) goes with its row as it was: rm owns none of
  // its flags, so a hold (the user's) survives, and so does the state it gives the row.
  it("removing a plan-<topic> worktree, on its plan branch or detached, keeps its row's flags, a hold too", async (context) => {
    const { main, loops, sessions, env, run, rowsBy, commitOnDev } = box(context);
    commitOnDev({
      "plans/backlog.md": REGISTRY,
      "plans/pfree-plan.md": TODO,
      "plans/pheld-plan.md": TODO,
    });
    // A plan branch's planner checkout, and a store topic's, detached at the trunk (commands/new.sh plan).
    const prefix = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8")).branches?.prefixes?.plan ?? "plan/";
    git(main, "worktree", "add", "-q", "-b", `${prefix}pfree`, join(loops, "plan-pfree"), "dev");
    git(main, "worktree", "add", "-q", "--detach", join(loops, "plan-pheld"), "dev");
    const head = git(main, "rev-parse", "HEAD");
    for (const topic of ["pfree", "pheld"]) {
      const r = await run("commands/rm.sh", [`plan-${topic}`], { RISA_SESSIONS_DIR: sessions });
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, `plan-${topic}`))).toBe(false);
    }
    // Nothing is written, and each row reads as its flags say with the worktree gone.
    const rows = await rowsBy();
    expect(rows.pheld).toMatchObject({ flags: ["design", "hold"], state: "hold" });
    expect(rows.pfree).toMatchObject({ flags: ["design"], state: "planned" });
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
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
     * A case's copy with TOPICS' merged worktrees, a store and a hub of its own holding CLAIMED's claims (by topic):
     * `fleet`, rm's env for it, `project` and `claimed` (the hub's claims as rm leaves them).
     */
    const claims = async (
      /** @type {Context} */ context,
      /** @type {string[]} */ topics,
      /** @type {string[]} */ claimedTopics,
    ) => {
      const b = box(context);
      b.commitOnDev({
        "plans/backlog.md": REGISTRY,
        ...Object.fromEntries(topics.map((t) => [`plans/${t}-plan.md`, plan(MERGED)])),
      });
      for (const topic of topics) b.prdWorktree(topic);
      // The hub's client and migrations, for the copy's own hub calls.
      for (const dir of ["node_modules", "db"]) symlinkSync(join(ROOT, dir), join(b.main, dir));
      const remote = join(b.root, "claims-store.git");
      git(b.root, "init", "-q", "--bare", "-b", "main", remote);
      const raw = JSON.parse(readFileSync(b.env.RISA_CONFIG, "utf8"));
      const config = join(b.root, "fleet-risa.json");
      writeFileSync(config, JSON.stringify({ ...raw, inbox: { repo: remote } }));
      const { url, drop } = await freshHub(join(b.root, "claims-hub"));
      context.onTestFinished(drop);
      await setClaims(
        url,
        claimedTopics.map((t) => claimOn(t, raw.name)),
      );
      const fleet = {
        RISA_CONFIG: config,
        RISA_MACHINE_NAME: "galley",
        RISA_INBOX_STORE: join(b.root, "claims-clones"),
        HOME: join(b.root, "claims-home"),
        RISA_HUB_URL: url,
      };
      return {
        ...b,
        fleet,
        project: raw.name,
        claimed: async () => {
          const db = await connect(url);
          try {
            return (await OPS["claims.list"](db, {})).claims.map((c) => c.topic).sort();
          } finally {
            await db.end();
          }
        },
      };
    };

    // One fleet for the four: each rm leaves the claims the next one finds.
    it("goes with a topic closed with only blocked items and with a planner's plan worktree, stays for a topic whose worktree is here and one marked done; claims that can't be read never stop the removal", async (context) => {
      const { main, loops, sessions, run, flagsOf, fleet, project, claimed } = await claims(
        context,
        ["prk", "prkx", "fcl"],
        ["prk", "prkx", "fcl", "pfree"],
      );
      let r = await run("commands/rm.sh", ["prk"], fleet);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("Not marking prk done: B-3 blocked");
      expect(existsSync(join(loops, "prk"))).toBe(false);
      expect(flagsOf("prk")).toEqual([]);
      expect(await claimed()).toEqual(["fcl", "pfree", "prkx"]);

      for (const topic of ["pfree", "fcl"]) {
        git(main, "worktree", "add", "-q", "--detach", join(loops, `plan-${topic}`), "dev");
        r = await run("commands/rm.sh", [`plan-${topic}`], { ...fleet, RISA_SESSIONS_DIR: sessions });
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(join(loops, `plan-${topic}`))).toBe(false);
      }
      // fcl's lane is still here (its prd worktree): its claim stays the lane's.
      expect(await claimed()).toEqual(["fcl", "prkx"]);

      // Marked done, it keeps its claim: the lane step lands it.
      r = await run("commands/rm.sh", ["fcl"], fleet);
      expect(r.status, r.stderr).toBe(0);
      expect(flagsOf("fcl")).toEqual(["done"]);
      expect(await claimed()).toEqual(["fcl", "prkx"]);

      const db = await connect(fleet.RISA_HUB_URL);
      await db.query("alter table claims rename to claims_away");
      await db.end();
      r = await run("commands/rm.sh", ["prkx"], fleet);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(loops, "prkx"))).toBe(false);
      expect(r.stderr).toContain(`rm: couldn't release ${project}/prkx's claim`);
    });
  });

  // RISA-1976: a close-out that can't read the registry or the topic's items is work left, so
  // the merged branch isn't deleted with the row still planned; --force removes it as before.
  it("an unreadable registry or item list refuses, naming which; --force removes the topic, its row untouched", async (context) => {
    const { main, loops, run, checked, flagsOf, commitOnDev, prdWorktree } = box(context);
    commitOnDev({
      "plans/backlog.md": REGISTRY,
      "plans/urg-plan.md": plan(MERGED),
      "plans/uit-plan.md": plan(MERGED),
    });
    prdWorktree("urg");
    prdWorktree("uit");
    /** ACT with the backlog failing each call of FN, a function of the backlog/ file MODULE. */
    const failing = async (
      /** @type {string} */ module,
      /** @type {string} */ fn,
      /** @type {() => Promise<any>} */ act,
    ) => {
      const tool = join(main, "backlog", module);
      const original = readFileSync(tool, "utf8");
      writeFileSync(tool, inBody(original, fn, 'throw new Error("injected: read fails");'));
      try {
        return await act();
      } finally {
        writeFileSync(tool, original);
      }
    };
    const { uit } = await failing("command-items.ts", "listedItems", () => checked([{ name: "uit" }]));
    expect(uit.refused).toMatch(/uit isn't done \(its items couldn't be read\)/);
    await failing("topic-facts.ts", "listRows", async () => {
      const { urg } = await checked([{ name: "urg" }]);
      expect(urg.refused).toMatch(
        /urg isn't done \(the PRD registry couldn't be read \(backlog: injected: read fails\)\)/,
      );
      const r = await run("commands/rm.sh", ["urg", "--force"]);
      expect(r.status, r.stderr).toBe(0);
    });
    expect(existsSync(join(loops, "urg"))).toBe(false);
    expect(flagsOf("urg")).toEqual([]);
  });

  // Another topic's hot files, left as they are: the checks' answers above.
  it("clears a standing topic's hot files when its worktree goes, keeping its flags", async (context) => {
    const { main, run, flagsOf, hotOf, commitOnDev, prdWorktree } = box(context);
    commitOnDev({ "plans/backlog.md": REGISTRY, "plans/fixes-x-plan.md": TODO });
    prdWorktree("fixes-x", { merged: false });
    const r = await run("commands/rm.sh", ["fixes-x", "--force"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Cleared fixes-x's hot files in the PRD registry");
    expect(flagsOf("fixes-x")).toEqual(["standing", "alone"]);
    expect(hotOf("fixes-x")).toEqual([]);
    expect(hotOf("busy")).toEqual(["web/"]);
    expect(git(main, "log", "-1", "--format=%s")).toMatch(/^chore\(backlog\): prd set fixes-x: hot=—/);
  });

  it("--no-registry marks nothing done (the dispatcher's undo, B-452)", async (context) => {
    const { main, run, flagsOf, commitOnDev, prdWorktree } = box(context);
    commitOnDev({ "plans/backlog.md": REGISTRY, "plans/fin-plan.md": plan(MERGED) });
    prdWorktree("fin");
    const head = git(main, "rev-parse", "HEAD");
    const r = await run("commands/rm.sh", ["fin", "--no-registry", "--force"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/done|hot files/);
    expect(r.stdout).toContain("Removed fin and its branch prd/fin");
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
    expect(flagsOf("fin")).toEqual(["hold"]);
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
    // A record that won't parse is marked as well, and rm says it couldn't be read.
    writeFileSync(record, "{");
    const torn = await run("commands/rm.sh", ["lck", "--force"]);
    expect(torn.stderr).toContain("reading prd-lck's record failed");
    expect(Object.keys(JSON.parse(readFileSync(record, "utf8")))).toEqual(["removing"]);
  });
});

// RISA-4610: an rm killed inside git's removal left its record marked removing and tracked files gone.
describe.concurrent("an earlier removal cut off part way", () => {
  // One worktree through all three: a refusal leaves it as it was, for the next.
  it("refuses with an edit or a new file git's config hides, removing nothing; is finished without --force, its own .git link gone too; past the folder, still gives its slot back", async (context) => {
    const { run, main, loops, sessions } = box(context);
    const dir = join(loops, "plan-cut");
    git(main, "worktree", "add", "-q", "-b", "plan/cut", dir, "dev");
    const tracked = git(dir, "ls-files").split("\n");
    for (const f of tracked.slice(0, 3)) rmSync(join(dir, f));
    mkdirSync(sessions, { recursive: true });
    const record = join(sessions, "plan-cut.json");
    const marked = { kind: "plan", topic: "cut", managed: true, removing: "2026-01-01T00:00:00Z" };
    writeFileSync(record, JSON.stringify(marked));
    const rm = () => run("commands/rm.sh", ["plan-cut", "--no-registry"]);
    const refused = async () => {
      const before = git(dir, "status", "--porcelain");
      expect((await rm()).status).not.toBe(0);
      expect(git(dir, "status", "--porcelain")).toBe(before);
    };
    const kept = join(dir, /** @type {string} */ (tracked.at(-1)));
    const was = readFileSync(kept, "utf8");
    writeFileSync(kept, "mine\n");
    await refused();
    writeFileSync(kept, was);
    git(main, "config", "status.showUntrackedFiles", "no");
    writeFileSync(join(dir, "mine.txt"), "mine\n");
    await refused();
    expect(readFileSync(join(dir, "mine.txt"), "utf8")).toBe("mine\n");
    rmSync(join(dir, "mine.txt"));

    rmSync(join(dir, ".git"));
    const r = await rm();
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(record)).toBe(false);

    // Cut off after the folder went: its slot and record are left.
    writeFileSync(record, JSON.stringify(marked));
    const slot = join(loops, ".slots", "7");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, "name"), "plan-cut\n");
    expect((await rm()).stderr).toContain("no worktree");
    expect(existsSync(slot)).toBe(false);
  });
});

// RISA-1958: git deletes the worktree folder, then fails on its admin folder (a stray write
// into `.git/worktrees/<name>`): rm prunes the dangling entry and finishes the removal.
// RISA-4430, RISA-4360: a rm of a slice worktree took 10-20 s, most of it Node starts (one per step after the
// removal) and two machine-wide lsof scans: counted through stubs on PATH, a node that logs each start and runs
// the real one, an lsof that logs each call and finds nothing.
describe.concurrent("slice worktrees whose removal git fails on a leftover admin folder", () => {
  const REAL_GIT = runGroup("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  // A git that runs every call for real but `worktree remove`: that one removes the folder
  // (LEAVE unset) or not (LEAVE=1), then leaves a non-empty admin folder and fails as git does.
  const STUB_GIT = `#!/usr/bin/env bash
if [[ " $* " == *" worktree remove "* ]]; then
  [[ -n \${LEAVE:-} ]] || "${REAL_GIT}" "$@" || exit
  last=\${!#}
  ADMIN=$ADMINS/\${last##*/}
  mkdir -p "$ADMIN" && echo x > "$ADMIN/stray"
  echo "error: failed to delete '$ADMIN': Directory not empty" >&2
  exit 1
fi
exec "${REAL_GIT}" "$@"
`;
  // Four Nodes since rewrite-workshop-20's part 4: every refusal is asked of rm-checks.ts, a slice's too, where the
  // shell decided a slice's own; the other three are lib.sh's two reads and rm-steps.ts. The slot's release is
  // a step of rm-steps.ts, no start of its own.
  it("with the folder still there (a real refusal), fails with git's message, keeping branch and record; else prunes the leftover and finishes, two in one command, with at most four Nodes and one lsof each", async (context) => {
    const { root, main, loops, sessions, env, run } = box(context);
    const admins = join(main, ".git/worktrees");
    mkdirSync(sessions, { recursive: true });
    for (const n of [71, 72]) {
      git(main, "worktree", "add", "-q", "-b", `slice/w/${n}`, join(loops, `w-${n}`), "prd/w");
      mkdirSync(join(loops, ".slots", `${n}`), { recursive: true });
      writeFileSync(join(loops, ".slots", `${n}`, "name"), `w-${n}\n`);
      const record = JSON.stringify({ kind: "slice", pid: 999_999 });
      writeFileSync(join(sessions, `slice-w-${n}.json`), record);
    }
    const bin = join(root, "stub-bin");
    mkdirSync(bin);
    const log = join(root, "starts");
    for (const [name, text] of [
      ["git", STUB_GIT],
      ["node", `#!/usr/bin/env bash\necho node >> "${log}"\nexec "${process.execPath}" "$@"\n`],
      ["lsof", `#!/usr/bin/env bash\necho lsof >> "${log}"\n`],
    ]) {
      writeFileSync(join(bin, name), text);
      chmodSync(join(bin, name), 0o755);
    }
    const rm = (/** @type {string[]} */ names, extra = {}) =>
      run("commands/rm.sh", names, { PATH: `${bin}:${env.PATH}`, ADMINS: admins, ...extra });

    const refused = await rm(["w-72"], { LEAVE: "1" });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("Directory not empty");
    expect(existsSync(join(loops, "w-72"))).toBe(true);
    expect(git(main, "branch", "--list", "slice/w/72")).not.toBe("");
    expect(existsSync(join(sessions, "slice-w-72.json"))).toBe(true);
    rmSync(join(admins, "w-72", "stray"));

    writeFileSync(log, "");
    const r = await rm(["w-71", "w-72"]);
    expect(r.status, r.stderr).toBe(0);
    for (const n of [71, 72]) {
      expect(existsSync(join(loops, `w-${n}`))).toBe(false);
      expect(git(main, "worktree", "list", "--porcelain")).not.toContain(join(loops, `w-${n}`));
      expect(existsSync(join(admins, `w-${n}`))).toBe(false);
      expect(git(main, "branch", "--list", `slice/w/${n}`)).toBe("");
      expect(existsSync(join(loops, ".slots", `${n}`))).toBe(false);
    }
    const starts = readFileSync(log, "utf8").split("\n");
    expect(starts.filter((l) => l === "node").length).toBeLessThanOrEqual(8);
    const lsof = starts.filter((l) => l === "lsof").length;
    expect(lsof).toBeGreaterThan(0);
    expect(lsof).toBeLessThanOrEqual(2);
  });
});
