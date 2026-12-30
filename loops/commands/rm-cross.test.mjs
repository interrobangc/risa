// `rm.sh <topic>` at the end of a cross-repo topic (RISA-820): the side's slice
// and topic worktrees and its marker go first, from the side's main checkout;
// an unmerged side refuses before anything goes. The home is test-support/rotate-fixture.mjs's
// throwaway repo (trunk dev); the side is a second one beside it (trunk main, its
// own prefixes), listed in a temp machine config.
// Tests ./rm.sh (the rm command).
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { spawnGroup } from "../test-support/test-temp.mjs";
import { markerPath, writeMarker } from "../landing/cross.ts";
import { git, plan, MERGED, root, main, loops, run, useRotateRepo } from "../test-support/rotate-fixture.mjs";

// The limits follow the load as this file starts, not only as the run did (RISA-994).
vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

/** The home's project name (the fixture config's). */
const HOME = "fixture";
let side = "";
let sideLoops = "";
let machineEnv = {};

/** A plan whose slice 1 names REPO (none: a plain plan). */
const planFor = (repo) => {
  const p = plan(MERGED);
  return repo ? p.replace("Tests: unit\n", `Tests: unit · Repo: ${repo}\n`) : p;
};

/** prd/<topic> in the home, its plan committed on dev first. */
const homeTopic = (topic, repo = "side") => {
  writeFileSync(join(main, `plans/${topic}-plan.md`), planFor(repo));
  git(main, "add", "plans");
  git(main, "commit", "-q", "-m", `chore: plan ${topic}`);
  git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, join(loops, topic), "dev");
};

/** A commit on the checkout at DIR. */
const commit = (dir, file) => {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", `feat: ${file}`);
};

/**
 * The side's topic for the home's TOPIC, as commands/new.sh makes it: its topic worktree on
 * feature/fixture-<topic>, slice 1's on task/fixture-<topic>/1 with a commit merged
 * into it, and the marker; MERGED also merges the topic branch into main.
 */
const sideTopic = (topic, { merged }) => {
  const t = `${HOME}-${topic}`;
  const wt = join(sideLoops, t);
  const slice = join(sideLoops, `${t}-1`);
  git(side, "worktree", "add", "-q", "-b", `feature/${t}`, wt, "main");
  git(side, "worktree", "add", "-q", "-b", `task/${t}/1`, slice, `feature/${t}`);
  commit(slice, `${topic}.txt`);
  git(wt, "merge", "-q", "--no-ff", "-m", "chore: merge slice 1", `task/${t}/1`);
  if (merged) git(side, "merge", "-q", "--no-ff", "-m", `feat: land ${t}`, `feature/${t}`);
  writeMarker(side, { home: HOME, homeMain: main, topic });
  return { wt, slice, marker: markerPath(side, t) };
};

const rm = (args) => run("commands/rm.sh", args, machineEnv);

/**
 * rm short of the home's registry step: the done check, the close-out sweep and the mark are
 * eight of a plain rm's fourteen or so node starts, and the sides are read and removed the same
 * without them (RISA-4476). rm-done.test.mjs covers that step; t4's plain rm runs it with a side.
 */
const rmSides = (args) => rm([...args, "--no-registry"]);

beforeAll(() => {
  side = join(root, "side");
  sideLoops = join(side, ".loops");
  execFileSync("git", ["init", "-q", "-b", "main", side]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(side, "config", k, v);
  // The side's own config: the fixture's with the stub's stack hooks, its trunk and prefixes its own.
  const configPath = stubHookConfig(side);
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  config.name = "side";
  config.branches.trunk = "main";
  config.branches.protected = ["staging"];
  config.branches.prefixes = { ...config.branches.prefixes, prd: "feature/", slice: "task/" };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  writeFileSync(join(side, ".gitignore"), ".loops/\n");
  git(side, "add", ".");
  git(side, "commit", "-q", "-m", "chore: init");
  mkdirSync(sideLoops, { recursive: true });
  // The home's registry, for t4's plain rm: it marks a finished topic done there, and refuses one it can't read (RISA-1976).
  writeFileSync(
    join(main, "plans/backlog.md"),
    `# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| \`t4\` | — | — | — | cross |\n| \`t7\` | — | — | — | cross, its side unmerged |\n\n## Items\n\n### B-1 · bug · Still in progress\n\n- status: in-progress\n- prd: t7\n`,
  );
  git(main, "add", "plans/backlog.md");
  git(main, "commit", "-q", "-m", "chore: registry");
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: side }] }));
  machineEnv = { RISA_MACHINE_CONFIG: machine };
}, scaledWait(60_000));

describe("rm.sh on a cross-repo topic's PRD worktree", () => {
  // First, as the cheapest: the file's first rm also fills the compile cache for the rest.
  it("removes a topic with no Repo field as today", () => {
    homeTopic("t5", null);
    const r = rmSides(["t5"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toMatch(/Side |side's/);
    expect(r.stdout).toContain("Removed t5 and its branch prd/t5");
    expect(existsSync(join(loops, "t5"))).toBe(false);
  });

  it("removes a merged side's slice and topic worktrees and its marker, then the home's worktree", () => {
    homeTopic("t1");
    const s = sideTopic("t1", { merged: true });
    const r = rmSides(["t1"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(
      `Removed ${HOME}-t1-1 and its branch task/${HOME}-t1/1 (merged into feature/${HOME}-t1)`,
    );
    expect(r.stdout).toContain(`Removed ${HOME}-t1 and its branch feature/${HOME}-t1 (merged into main)`);
    expect(r.stdout).toContain(`Dropped side side's marker for ${HOME}-t1`);
    expect(r.stdout).toContain("Removed t1 and its branch prd/t1");
    for (const p of [s.slice, s.wt, s.marker, join(loops, "t1")]) expect(existsSync(p), p).toBe(false);
    // The side's slices go before its topic worktree, and the side before the home.
    const at = (line) => r.stdout.indexOf(line);
    expect(at(`Removed ${HOME}-t1-1 `)).toBeLessThan(at(`Removed ${HOME}-t1 `));
    expect(at(`Removed ${HOME}-t1 `)).toBeLessThan(at("Removed t1 "));
  });

  it("keeps both repos' for a session starting in a side's slice, as no failure, and ends none before (RISA-5882)", () => {
    homeTopic("t9");
    const s = sideTopic("t9", { merged: true });
    const { pid } = spawnGroup("sleep", ["600"], { stdio: "ignore" });
    const [theirs, ours] = [join(sideLoops, ".sessions"), join(loops, ".sessions")];
    for (const d of [theirs, ours]) mkdirSync(d, { recursive: true });
    const claim = join(theirs, "side-tides.pending");
    const start = { pid, started: new Date().toISOString(), dir: realpathSync(s.slice) };
    writeFileSync(claim, JSON.stringify(start));
    const idle = { pid, started: new Date(Date.now() - 30_000).toISOString(), dir: join(loops, "t9") };
    writeFileSync(join(ours, "prd-t9.json"), JSON.stringify({ kind: "prd", topic: "t9", ...idle }));
    const r = rmSides(["t9", `--judged=prd-t9:${pid}.${pid}:${pid}`]);
    expect(r.status, r.stderr).toBe(3);
    expect(r.stderr).toContain("side-tides is starting");
    for (const p of [s.slice, s.wt, s.marker, join(loops, "t9")]) expect(existsSync(p), p).toBe(true);
    expect(() => process.kill(Number(pid), 0)).not.toThrow();
    for (const d of [theirs, ours]) expect(readdirSync(d).filter((x) => x.endsWith(".removing"))).toEqual([]);
    rmSync(claim);
    // One long up there, which the finish judged nothing of.
    const theirsUp = join(theirs, "slice-t9-1.json");
    writeFileSync(theirsUp, JSON.stringify({ kind: "slice", ...idle, dir: s.slice }));
    const again = rmSides(["t9", `--judged=prd-t9:${pid}.${pid}:${pid}`]);
    expect([again.status, existsSync(s.slice)], again.stderr).toEqual([3, true]);
    expect(() => process.kill(Number(pid), 0)).not.toThrow();
    for (const p of [theirsUp, join(ours, "prd-t9.json")]) rmSync(p);
  });

  it("refuses an unmerged side before anything in either repo is removed", () => {
    homeTopic("t2");
    const s = sideTopic("t2", { merged: false });
    const r = rmSides(["t2"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      `rm: side side's feature/${HOME}-t2 isn't merged into its main yet (${side}): land it there first, or pass --force; nothing was removed`,
    );
    for (const p of [s.slice, s.wt, s.marker, join(loops, "t2")]) expect(existsSync(p), p).toBe(true);
  });

  // RISA-4577: the sides, the hub and the registry are checked in one process; its close-out sweep
  // writes the backlog, so a side's refusal must still come first.
  it("refuses an unmerged side before the registry step writes anything", () => {
    homeTopic("t7");
    const s = sideTopic("t7", { merged: false });
    const head = git(main, "rev-parse", "HEAD");
    const r = rm(["t7"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`feature/${HOME}-t7 isn't merged into its main yet`);
    expect(r.stdout).not.toContain("Close-out");
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
    for (const p of [s.slice, s.wt, s.marker, join(loops, "t7")]) expect(existsSync(p), p).toBe(true);
  });

  it("refuses a plan whose Repo names no project on this machine, removing nothing", () => {
    homeTopic("t8", "elsewhere");
    const r = rmSides(["t8"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no repo named "elsewhere".*; nothing was removed \(or pass --force/);
    expect(existsSync(join(loops, "t8"))).toBe(true);
  });

  it("--force takes an unmerged side all the same, keeping its topic branch", () => {
    homeTopic("t6");
    const s = sideTopic("t6", { merged: false });
    // The side is untouched and unmerged, as the refusal above leaves one.
    for (const p of [s.slice, s.wt, s.marker, join(loops, "t6")]) expect(existsSync(p), p).toBe(true);
    expect(git(side, "branch", "--no-merged", "main", "--list", `feature/${HOME}-t6`)).not.toBe("");
    const r = rmSides(["t6", "--force"]);
    expect(r.status, r.stderr).toBe(0);
    for (const p of [s.slice, s.wt, s.marker, join(loops, "t6")]) expect(existsSync(p), p).toBe(false);
    // Unmerged, the side's topic branch is kept.
    expect(git(side, "branch", "--list", `feature/${HOME}-t6`)).not.toBe("");
  });

  it("skips a side never started (no marker)", () => {
    homeTopic("t3");
    const r = rmSides(["t3"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`Side side: ${HOME}-t3 was never started there (no marker); skipped`);
    expect(r.stdout).toContain("Removed t3 and its branch prd/t3");
  });

  it("skips a side worktree already removed, and still drops the marker", () => {
    homeTopic("t4");
    // The side's own tidy removed its worktrees and their merged branches: only the marker is left.
    writeMarker(side, { home: HOME, homeMain: main, topic: "t4" });
    const marker = markerPath(side, `${HOME}-t4`);
    expect(existsSync(marker)).toBe(true);
    const r = rm(["t4"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`Side side: ${HOME}-t4 is already gone; skipped`);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(loops, "t4"))).toBe(false);
  });
});
