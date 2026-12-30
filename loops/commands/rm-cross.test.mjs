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
import { runGroup, spawnGroup } from "../test-support/test-temp.mjs";
import { markerPath, writeMarker } from "../landing/cross.ts";
import {
  git,
  plan,
  MERGED,
  root,
  main,
  loops,
  env,
  run,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";
import { lineWith } from "../test-support/line-with.ts";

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

/** What rm-checks.ts answers rm.sh for each of TOPICS, in one Node: its facts, or its refusal, and what it said. @returns {Record<string, { facts: string[], refused: string, said: string }>} */
const checked = (/** @type {string[]} */ topics) => {
  const asked = topics.map((name) => [
    name,
    Object.entries({
      ...{ main, loops, dir: join(loops, name), name, project: HOME, trunk: "dev" },
      ...{ sessions: join(loops, ".sessions"), prefixes: "prd/ slice/ plan/ hotfix/", registry: "1" },
    }).flatMap(([k, v]) => [`--${k}`, v]),
  ]);
  const code = `const { parseAsked, runChecks } = await import(${JSON.stringify(join(main, "loops/commands/rm-checks.ts"))});
const print = console.log;
const told = {};
for (const [name, args] of JSON.parse(process.argv[1])) {
  const said = [];
  console.log = console.error = (...words) => void said.push(words.join(" "));
  const answer = await runChecks(parseAsked(args), process.cwd()).then(
    (facts) => ({ facts, refused: "" }),
    (e) => ({ facts: [], refused: e.message }),
  );
  told[name] = { ...answer, said: said.join("\\n") };
}
print(JSON.stringify(told));`;
  const r = runGroup("node", ["--input-type=module", "-e", code, JSON.stringify(asked)], {
    cwd: main,
    encoding: "utf8",
    env: { ...env, ...machineEnv },
  });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "");
};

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
    `# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| \`t4\` | — | — | — | cross |\n| \`t7\` | — | — | — | cross, its side unmerged |\n| \`t3\` | — | — | — | cross, its side never started |\n\n## Items\n\n### B-1 · bug · Still in progress\n\n- status: in-progress\n- prd: t7\n`,
  );
  git(main, "add", "plans/backlog.md");
  git(main, "commit", "-q", "-m", "chore: registry");
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: side }] }));
  machineEnv = { RISA_MACHINE_CONFIG: machine };
}, scaledWait(60_000));

describe("rm.sh on a cross-repo topic's PRD worktree", () => {
  it("removes a merged side's slice and topic worktrees and its marker, then the home's worktree", () => {
    homeTopic("t1");
    const s = sideTopic("t1", { merged: true });
    const r = rmSides(["t1"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(
      new RegExp(`Removed ${HOME}-t1-1\\b(?=.*task/${HOME}-t1/1\\b)(?=.*feature/${HOME}-t1\\b)`),
    );
    expect(r.stdout).toMatch(new RegExp(`Removed ${HOME}-t1 (?=.*feature/${HOME}-t1\\b)(?=.*\\bmain\\b)`));
    expect(r.stdout).toMatch(new RegExp(`Dropped\\b.*marker.*${HOME}-t1\\b`));
    expect(r.stdout).toMatch(/Removed t1\b.*prd\/t1\b/);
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
    expect(r.stderr).toEqual(lineWith("side-tides", "starting"));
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

  // What the checks answer, three topics in one Node; rm.sh ends on a refusal of theirs with nothing removed.
  it("checks the sides before anything is removed or, by the registry step, written: an unmerged side and a Repo naming no project here refuse, one never started is skipped", () => {
    for (const [topic, repo] of [["t3"], ["t7"], ["t8", "elsewhere"]]) homeTopic(topic, repo);
    const s = sideTopic("t7", { merged: false });
    const head = git(main, "rev-parse", "HEAD");
    const told = checked(["t3", "t7", "t8"]);
    expect(told.t3.refused).toBe("");
    expect(told.t3.said).toMatch(new RegExp(`${HOME}-t3\\b(?=.*no marker)(?=.*skipped)`));
    expect(told.t3.facts.filter((f) => f.startsWith("side="))).toEqual([]);
    expect(told.t7.refused).toMatch(
      new RegExp(`^rm: (?=.*feature/${HOME}-t7\\b)(?=.*isn't merged)(?=.*\\bmain\\b).*${side}`, "m"),
    );
    expect(told.t7.refused).toContain("--force");
    // RISA-4577: the registry step's close-out sweep writes the backlog, so a side's refusal must come first.
    expect(told.t7.said).not.toContain("Close-out");
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
    expect(told.t8.refused).toMatch(/no repo named "elsewhere".*; nothing was removed \(or pass --force/);
    for (const p of [s.slice, s.wt, s.marker, join(loops, "t7")]) expect(existsSync(p), p).toBe(true);
  });

  it("--force takes an unmerged side all the same, keeping its topic branch", () => {
    homeTopic("t6");
    const s = sideTopic("t6", { merged: false });
    // Its slice is gone already: that one goes first is the merged side's.
    git(side, "worktree", "remove", s.slice);
    for (const p of [s.wt, s.marker, join(loops, "t6")]) expect(existsSync(p), p).toBe(true);
    expect(git(side, "branch", "--no-merged", "main", "--list", `feature/${HOME}-t6`)).not.toBe("");
    const r = rmSides(["t6", "--force"]);
    expect(r.status, r.stderr).toBe(0);
    for (const p of [s.slice, s.wt, s.marker, join(loops, "t6")]) expect(existsSync(p), p).toBe(false);
    // Unmerged, the side's topic branch is kept.
    expect(git(side, "branch", "--list", `feature/${HOME}-t6`)).not.toBe("");
  });

  it("skips a side worktree already removed, and still drops the marker", () => {
    homeTopic("t4");
    // The side's own tidy removed its worktrees and their merged branches: only the marker is left.
    writeMarker(side, { home: HOME, homeMain: main, topic: "t4" });
    const marker = markerPath(side, `${HOME}-t4`);
    expect(existsSync(marker)).toBe(true);
    const r = rm(["t4"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`${HOME}-t4\\b(?=.*already gone)(?=.*skipped)`));
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(loops, "t4"))).toBe(false);
  });
});
