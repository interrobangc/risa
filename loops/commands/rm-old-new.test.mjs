// ./rm.sh beside the release before its cut, each on a scratch repository of its own
// (../test-support/old-new-fixture.ts): every refusal with nothing removed, and each outcome, by what each run
// said, its exit, and the files, branches and worktrees left. This part's evidence: the next part's PR removes it.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { writeMarker } from "../landing/cross.ts";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { sides } from "../test-support/old-new-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

vi.setConfig({ testTimeout: scaledWait(6 * BASE.testTimeout) });

const RM = "commands/rm.sh";
// What rm.sh starts by a path built at run time, in either tree.
const REACHED = [
  RM,
  "commands/rm-checks.ts",
  "commands/rm-steps.ts",
  "commands/rm-fate.ts",
  "commands/slot-front.ts",
  "commands/cost-front.ts",
  "commands/backlog-front.ts",
  "config/config.ts",
  "jobs/service-release.ts",
  "landing/cross.ts",
  "sessions/sessions.ts",
  "sessions/end-session.sh",
];
const both = sides("v0.48.1", REACHED);
/** @typedef {import("../test-support/old-new-fixture.ts").Scratch} Scratch */
/** @typedef {import("../test-support/old-new-fixture.ts").Run} Run */

const rm = (/** @type {string[]} */ ...args) => ({ script: RM, args });

/** A plan whose slice table holds ROWS. @param {string} rows */
const plan = (rows) =>
  `# Plan\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n${rows}\n\n## Slice 1: One\n\nStack: no · Reads: none · Tests: unit\n`;
const LANDED = "| 1 | 1 | merged (opus) | abc |\n| 2 | 1 | **landed** in `dev` | def |";

/** The registry, a row a topic, and the items. @param {string[]} rows @param {string} [items] */
const registry = (rows, items = "") =>
  `# Backlog tracker\n\nIntro.\n\n## PRDs\n\nThe registry.\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n${rows.join("\n")}\n\n## Items\n${items}`;

/** FILES committed on dev. @param {Scratch} s @param {Record<string, string>} files */
const onDev = ({ git, put }, files) => {
  for (const [path, text] of Object.entries(files)) put(path, text);
  git("add", ...Object.keys(files));
  git("commit", "-q", "-m", "chore: fixture");
};

/** A commit in worktree NAME that adds FILE. @param {Scratch} s @param {string} name @param {string} [file] */
const commitIn = ({ git, loops }, name, file = "extra.txt", subject = "feat: extra") => {
  writeFileSync(join(loops, name, file), "x\n");
  git("-C", join(loops, name), "add", file);
  git("-C", join(loops, name), "commit", "-q", "-m", subject);
};

/** What an older release leaves beside a worktree: its slot's lease and its session's record, long dead. @param {Scratch} s @param {string} name @param {string} slot @param {string} [record] */
const leased = ({ put }, name, slot, record = "") => {
  put(`.loops/.slots/${slot}/name`, `${name}\n`);
  if (record)
    put(
      `.loops/.sessions/${record}.json`,
      `${JSON.stringify({ name: record, pid: 999999, started: "2026-01-01T00:00:00.000Z" })}\n`,
    );
};

/** Everything a refusal must leave: topics that are dirty, unfinished, parents of a live slice, asked for wrongly or from inside. @param {Scratch} s */
const refused = (s) => {
  onDev(s, {
    "plans/backlog.md": registry(
      ["| `open` | — | — | — | a slice left |", "| `itm` | — | — | — | an item not landed |"],
      "\n### B-2 · bug · Still open\n\n- status: inbox\n- prd: itm\n",
    ),
    "plans/open-plan.md": plan(`${LANDED}\n| 3 | 2 | not started | |`),
    "plans/itm-plan.md": plan(LANDED),
  });
  for (const topic of ["dirty", "open", "itm", "shelf", "inside"]) s.worktree(topic, `prd/${topic}`, "dev");
  writeFileSync(join(s.loops, "dirty/wip.txt"), "uncommitted\n");
  s.worktree("shelf-1", "slice/shelf/1", "prd/shelf");
  writeFileSync(join(s.loops, "shelf-1/wip.txt"), "uncommitted\n");
  s.worktree("shelf-2", "slice/shelf/2", "prd/shelf");
  s.worktree("plan-mill", "plan/mill", "dev");
  leased(s, "dirty", "2", "prd-dirty");
  leased(s, "open", "3", "prd-open");
  leased(s, "shelf", "4", "prd-shelf");
  leased(s, "shelf-1", "5", "slice-shelf-1");
  leased(s, "shelf-2", "6", "slice-shelf-2");
  // rm where git's admin folder for the worktree can't be written (a sandbox), put back after.
  s.put(
    "loops/commands/locked-rm.sh",
    'admin=$(git -C "$1" rev-parse --absolute-git-dir)\nchmod 555 "$admin"\nbash "$(dirname "$0")/rm.sh" "$2"\nrc=$?\nchmod 755 "$admin"\nexit "$rc"\n',
  );
};
const REFUSALS = [
  rm("dirty"),
  rm("dirty", "--no-registry"),
  rm("open"),
  rm("itm"),
  rm("shelf"),
  rm("shelf", "--no-registry"),
  rm("shelf-1"),
  { script: "commands/locked-rm.sh", args: [".loops/shelf-2", "shelf-2"] },
  rm("plan-mill", "--replan"),
  rm("open", "--replan", "--no-registry"),
  rm("open", "--replan", "--keep-branch"),
  { script: RM, args: ["inside"], cwd: ".loops/inside" },
  { script: RM, args: ["inside", "--force", "--keep-branch", "--no-registry"], cwd: ".loops/inside" },
  // Held, today's answer kept (RISA-4377): a planner's shell stands in its plan worktree, and rm refuses with the line to run instead.
  { script: RM, args: ["plan-mill"], cwd: ".loops/plan-mill" },
  rm("dirty", "open", "itm"),
  rm("open", "--nope"),
  rm(),
];

/** Worktrees of every kind, with no row in the registry. @param {Scratch} s */
const kinds = (s) => {
  for (const topic of ["shelf", "ahead", "kept", "dirty", "cut", "lost", "odd"])
    s.worktree(topic, `prd/${topic}`, "dev");
  commitIn(s, "ahead");
  writeFileSync(join(s.loops, "dirty/wip.txt"), "uncommitted\n");
  s.worktree("shelf-1", "slice/shelf/1", "prd/shelf");
  s.worktree("shelf-2", "slice/shelf/2", "prd/shelf");
  commitIn(s, "shelf-1");
  commitIn(s, "shelf-2", "two.txt");
  s.git("-C", join(s.loops, "shelf"), "merge", "-q", "--no-ff", "-m", "merge 1", "slice/shelf/1");
  s.worktree("plan-mill", "plan/mill", "dev");
  s.git("worktree", "add", "-q", "--detach", join(s.loops, "plan-store"), "dev");
  s.worktree("hotfix-leak", "hotfix/leak", "dev");
  s.worktree("review-kit", "review/kit", "dev");
  leased(s, "shelf", "2", "prd-shelf");
  leased(s, "shelf-1", "3", "slice-shelf-1");
  leased(s, "shelf-2", "4", "slice-shelf-2");
  leased(s, "plan-mill", "5", "plan-mill");
  leased(s, "plan-store", "6", "plan-store");
  leased(s, "hotfix-leak", "7", "hotfix-leak");
  // A removal cut off part way: its record marked, a tracked file deleted and nothing else changed.
  s.put(".loops/.sessions/prd-cut.json", `${JSON.stringify({ name: "prd-cut", pid: 999999, removing: "2026-01-01T00:00:00Z" })}\n`); // prettier-ignore
  rmSync(join(s.loops, "cut/bin/risa"));
  // One whose .git link went with it, which git puts back; and a record that won't parse, marked all the same.
  rmSync(join(s.loops, "lost/.git"));
  s.put(".loops/.sessions/prd-odd.json", "{");
  s.put("loops/commands/show-log.sh", 'cat "$RISA_RUN_LOG"\n');
};
const KINDS = [
  rm("shelf-1"),
  rm("shelf-2"),
  rm("shelf", "--no-registry"),
  rm("ahead", "--no-registry"),
  rm("kept", "--no-registry", "--keep-branch"),
  rm("dirty", "--no-registry", "--force"),
  rm("plan-mill"),
  rm("plan-store"),
  // Held, today's answer kept (RISA-2831): its record is dropped with no look at whether its session lives.
  rm("hotfix-leak"),
  rm("review-kit"),
  rm("cut", "--no-registry"),
  rm("lost", "--no-registry"),
  rm("odd", "--no-registry"),
  { script: "commands/show-log.sh" },
];

/** Topics whose rows say what becomes of them. @param {Scratch} s */
const rows = (s) => {
  onDev(s, {
    "plans/backlog.md": registry(
      [
        "| `fin` | — | — | — | finished |",
        "| `open` | — | — | — | a slice left |",
        "| `unm` | — | — | — | not merged |",
        "| `std` | standing | — | `web/` | standing |",
        "| `hfree` | hold | — | — | held, nothing of its own |",
        "| `prk` | — | — | — | only a blocked item left |",
        "| `taild` | — | — | — | landed, then docs |",
        "| `tailp` | — | — | — | landed, then its plan |",
        "| `tailc` | — | — | — | landed, then code |",
        "| `rep` | — | — | — | landed, then docs, to replan |",
        "| `fold` | — | — | — | a slice folded into another |",
      ],
      "\n### B-3 · bug · Waits on another project\n\n- status: blocked\n- prd: prk\n- waits: RC-11\n",
    ),
    ...Object.fromEntries(
      ["fin", "std", "prk", "taild", "tailp", "tailc"].map((t) => [`plans/${t}-plan.md`, plan(LANDED)]),
    ),
    ...Object.fromEntries(
      ["open", "hfree", "rep"].map((t) => [
        `plans/${t}-plan.md`,
        plan(`${LANDED}\n| 3 | 2 | not started | |`),
      ]),
    ),
  });
  // Held, today's answer kept (RISA-4312): a row folded into another slice reads as a slice still to run.
  onDev(s, { "plans/fold-plan.md": plan(`${LANDED}\n| 3 | 2 | folded into slice 2 | |`) });
  for (const topic of ["fin", "open", "unm", "std", "hfree", "prk", "fold"])
    s.worktree(topic, `prd/${topic}`, "dev");
  commitIn(s, "unm");
  // Each landed once (a merge into dev), then a tail past it: docs, its own plan, code.
  for (const [topic, file] of [
    ["taild", "notes.md"],
    ["tailp", "plans/tailp-plan.md"],
    ["tailc", "code.ts"],
    ["rep", "rep-notes.md"],
  ]) {
    s.worktree(topic, `prd/${topic}`, "dev");
    commitIn(s, topic, `${topic}.ts`, `feat(${topic}): the feature`);
    s.git("merge", "-q", "--no-ff", "-m", `land ${topic}`, `prd/${topic}`);
    commitIn(s, topic, file, `docs(${topic}): after its landing`);
  }
  leased(s, "fin", "2", "prd-fin");
};
const ROWS = [
  rm("fin"),
  rm("open", "--force"),
  rm("unm"),
  rm("std"),
  rm("hfree"),
  rm("prk"),
  rm("taild"),
  rm("tailp"),
  rm("tailc"),
  rm("rep", "--replan"),
  rm("fold"),
];

/** Names with no worktree: nothing at all, a branch alone, and a finished topic whose worktree an earlier rm took. @param {Scratch} s */
const goners = (s) => {
  onDev(s, {
    "plans/backlog.md": registry([
      "| `late` | — | — | — | finished |",
      "| `half` | — | — | — | a slice left |",
    ]),
    "plans/late-plan.md": plan(LANDED),
    "plans/half-plan.md": plan(`${LANDED}\n| 3 | 2 | not started | |`),
  });
  for (const topic of ["late", "half", "bare"]) s.git("branch", `prd/${topic}`, "dev");
  // What a removal cut off just after the folder went leaves: its slot.
  leased(s, "ghost", "2");
  leased(s, "bare", "3");
};
const GONERS = [rm("ghost"), rm("bare", "--no-registry"), rm("bare", "--replan"), rm("half"), rm("late")];

/** A cross-repo topic's home and its side, a second repository this machine lists: one side landed, one not. @param {Scratch} s */
const crossed = (s) => {
  const side = join(s.root, "side");
  const sideGit = (/** @type {string[]} */ ...args) => s.git("-C", side, ...args);
  mkdirSync(side);
  sideGit("init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "Ada"], ["user.email", "ada@example.com"], ["commit.gpgsign", "false"]]) sideGit("config", k, v); // prettier-ignore
  // The side's own config: its trunk and prefixes its own.
  const configPath = stubHookConfig(side);
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  Object.assign(config, { name: "side" });
  Object.assign(config.branches, { trunk: "main", protected: ["staging"] });
  config.branches.prefixes = { ...config.branches.prefixes, prd: "feature/", slice: "task/" };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  writeFileSync(join(side, ".gitignore"), ".loops/\n");
  sideGit("add", ".");
  sideGit("commit", "-q", "-m", "chore: init");
  writeFileSync(join(s.root, "machine.json"), JSON.stringify({ repos: [{ path: side }] }));
  const home = JSON.parse(readFileSync(join(s.main, "risa.json"), "utf8")).name;
  for (const [topic, landed] of /** @type {[string, boolean][]} */ ([
    ["c1", true],
    ["c2", false],
  ])) {
    onDev(s, {
      [`plans/${topic}-plan.md`]: plan(LANDED).replace("Tests: unit\n", "Tests: unit · Repo: side\n"),
    });
    s.worktree(topic, `prd/${topic}`, "dev");
    const t = `${home}-${topic}`;
    const [wt, slice] = [join(side, ".loops", t), join(side, ".loops", `${t}-1`)];
    sideGit("worktree", "add", "-q", "-b", `feature/${t}`, wt, "main");
    sideGit("worktree", "add", "-q", "-b", `task/${t}/1`, slice, `feature/${t}`);
    writeFileSync(join(slice, `${topic}.txt`), "x\n");
    s.git("-C", slice, "add", ".");
    s.git("-C", slice, "commit", "-q", "-m", `feat: ${topic}`);
    s.git("-C", wt, "merge", "-q", "--no-ff", "-m", "chore: merge slice 1", `task/${t}/1`);
    if (landed) sideGit("merge", "-q", "--no-ff", "-m", `feat: land ${t}`, `feature/${t}`);
    writeMarker(side, { home, homeMain: s.main, topic });
  }
  s.put(
    "loops/commands/cross-rm.sh",
    'RISA_MACHINE_CONFIG=$TMPDIR/machine.json exec bash "$(dirname "$0")/rm.sh" "$@"\n',
  );
  s.put(
    "loops/commands/show-side.sh",
    'git -C "$TMPDIR/side" for-each-ref --format="%(refname)"\ngit -C "$TMPDIR/side" worktree list --porcelain\nfind "$TMPDIR/side/.loops" -maxdepth 2 | sort\n',
  );
};
const cross = (/** @type {string[]} */ ...args) => ({ script: "commands/cross-rm.sh", args });
const CROSSED = [
  cross("c2", "--no-registry"),
  { script: "commands/show-side.sh" },
  cross("c1", "--no-registry"),
  cross("c2", "--no-registry", "--force"),
  { script: "commands/show-side.sh" },
];

/** A side's answer with a merge's short name written alike: each run makes its own commit. @param {unknown} side */
const alike = (side) =>
  JSON.parse(JSON.stringify(side).replace(/ in dev as [0-9a-f]{7,}/g, " in dev as <merge>"));

describe.concurrent("beside the rm before its cut", () => {
  it("each refusal says the same, and removes nothing", async ({ onTestFinished }) => {
    const [before, now] = await both(refused, REFUSALS, onTestFinished);
    expect(now).toEqual(before);
    expect(now.said.map((/** @type {any} */ r) => r.status)).toEqual(REFUSALS.map(() => 1));
    const all = now.said.map((/** @type {any} */ r) => r.stdout + r.stderr).join("");
    expect(all).not.toMatch(/ERR_MODULE|SyntaxError/);
    for (const line of [
      /dirty has uncommitted changes/,
      /open isn't done \(slices 3 are still to run\)/,
      /itm isn't done \(B-2 aren't landed yet\)/,
      /slice worktree shelf-1 still exists/,
      /rm --replan: plan-mill is on plan\/mill, not a prd\/ branch/,
      /rm --replan: not with --no-registry/,
      /rm --replan: not with --keep-branch/,
      /shelf-1 has uncommitted changes/,
      /rm: can't write .*worktrees\/shelf-2 \(git's admin folder for shelf-2\)/,
      /this shell is inside inside, which rm would delete under it; run instead: cd .* rm inside(?: &&|\n)/,
      /rm inside --force --keep-branch --no-registry/,
      /this shell is inside plan-mill, which rm would delete under it; run instead: cd .* rm plan-mill(?: &&|\n)/,
      /unknown option --nope/,
      /rm\.sh: line \d+: 1: name/,
    ])
      expect(all).toMatch(line);
    // As it was laid: every worktree, branch, slot and record, a slice's too.
    const [, untouched] = await both(refused, [], onTestFinished);
    expect(now.left).toEqual(untouched.left);
    expect(Object.keys(now.left.loops)).toEqual(expect.arrayContaining(["shelf-1/", ".slots/5/name", ".sessions/slice-shelf-1.json"])); // prettier-ignore
    expect(now.left.refs).toContain("refs/heads/slice/shelf/1");
  });

  it.for([
    ["every kind of worktree, as an older release leaves it", kinds, KINDS, /Removed shelf-1 and its branch slice\/shelf\/1 \(merged into prd\/shelf\)[\s\S]*Removed plan-store \(a detached plan checkout[\s\S]*an earlier removal of cut was cut off[\s\S]*"kind":"slice-end"/], // prettier-ignore
    ["what a topic's row makes of it", rows, ROWS, /Marked fin done[\s\S]*Cleared std's hot files[\s\S]*hfree is held with nothing of its own[\s\S]*for a replan[\s\S]*fold isn't done \(slices 3 are still to run\)/], // prettier-ignore
    ["a cross-repo topic's sides, landed and not", crossed, CROSSED, /isn't merged into its main yet[\s\S]*Removed \S+-c1-1 and its branch task\/\S+-c1\/1[\s\S]*Dropped side side's marker/], // prettier-ignore
    ["a name with no worktree", goners, GONERS, /no worktree at[\s\S]*nothing else to do[\s\S]*Removed late \(its worktree was already gone\)/], // prettier-ignore
  ])("%s", async ([, lay, runs, says], { onTestFinished }) => {
    const [before, now] = await both(/** @type {any} */ (lay), /** @type {any} */ (runs), onTestFinished);
    expect(alike(now)).toEqual(alike(before));
    const all = before.said.map((/** @type {any} */ r) => r.stdout + r.stderr).join("");
    expect(all).toMatch(/** @type {RegExp} */ (says));
    expect(all).not.toMatch(/ERR_MODULE|SyntaxError/);
  });
});
