// `pnpm prd ci promote` through `main`, on temp repositories: origin is a local bare
// repository and gh is a fixture that merges into it, so no test can reach GitHub.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, removeTemp, tempDir } from "../loops/test-support/test-temp.mjs";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { gitInit, hasRef, refIn, remoteUrls, withOldGit } from "../loops/test-support/git-init.mjs";
import { REFUSED } from "./candidate.mjs";
import { EXIT, main } from "./ci.mjs";
import { applyFindings } from "./filing.mjs";
import { releasePasses } from "./gate.mjs";
import { parseArgs } from "./promote.mjs";
import { tierData } from "./tier-data.mjs";

const { browserCheckFile } = tierData();

const BRANCH = "rc/20261123-1030";
const CI_REF = "ci/candidate/rc-20261123-1030";
const HELD = {
  number: 115,
  url: "https://example.test/pull/115",
  headRefName: "dev",
  headRefOid: "d".repeat(40),
  isCrossRepository: false,
};

const gitEnv = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.test",
});

/** @type {string} */ let root;
/** @type {string} */ let repo;
/** @type {string} */ let tip;
/** @type {any[]} */ let prs;
/** @type {any[]} */ let runs;
/** @type {Map<number, any>} */ let verdicts;
/** @type {string[][]} */ let ghCalls;
/** @type {string[]} */ let lines;
/** @type {any} */ let world;
/** @type {{ items: any[] }} */ let backlog;

const run = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv() });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};
const git = (/** @type {string[]} */ ...commands) => {
  let out = "";
  for (const args of commands) {
    const r = run(repo, args);
    if (!r.ok) throw new Error(`git ${args.join(" ")} failed`);
    out = r.out;
  }
  return out;
};
const commit = (/** @type {string} */ subject, /** @type {string} */ file) => {
  writeFileSync(join(repo, file), `${subject}\n`);
  git(["add", file], ["commit", "-q", "-m", subject]);
  return refIn(join(repo, ".git"), "HEAD");
};
// Read from the bare repository's files, with no git started (RISA-3698).
const onOrigin = (/** @type {string} */ ref) => refIn(join(root, "origin.git"), `refs/heads/${ref}`);
const isOnOrigin = (/** @type {string} */ ref) => hasRef(join(root, "origin.git"), `refs/heads/${ref}`);

/** What GitHub does: refuses a moved head, else makes a merge commit on staging. */
function ghMerge(/** @type {string[]} */ args) {
  world.beforeMerge?.();
  const pr = prs.find((p) => String(p.number) === args[2]);
  if (!pr || world.mergeFails) return { ok: false, out: "" };
  const head = onOrigin(pr.headRefName);
  if (args[args.indexOf("--match-head-commit") + 1] !== head) return { ok: false, out: "" };
  // Inside origin, as GitHub merges on its side: no fetch and push round trip (RISA-3698).
  const origin = join(root, "origin.git");
  const merge = run(origin, [
    "commit-tree",
    `${head}^{tree}`,
    "-p",
    "refs/heads/staging",
    "-p",
    head,
    "-m",
    args[args.indexOf("--subject") + 1],
  ]).out;
  if (!run(origin, ["update-ref", "refs/heads/staging", merge]).ok) throw new Error("the fake merge failed");
  pr.merged = { oid: merge, head };
  return world.mergeAnswerLost ? { ok: false, out: "" } : { ok: true, out: "" };
}

function gh(/** @type {string[]} */ args) {
  ghCalls.push(args);
  const [area, action] = args;
  if (area === "pr" && action === "list") {
    if (world.prListFails) return { ok: false, out: "" };
    return { ok: true, out: JSON.stringify(prs.filter((p) => !p.merged)) };
  }
  if (area === "pr" && action === "merge") return ghMerge(args);
  if (area === "pr" && action === "view") {
    if (world.viewFails) return { ok: false, out: "" };
    const pr = prs.find((p) => String(p.number) === args[2]);
    return {
      ok: true,
      out: JSON.stringify({
        state: pr.merged ? "MERGED" : "OPEN",
        headRefOid: pr.merged?.head ?? pr.headRefOid,
        mergeCommit: pr.merged ? { oid: pr.merged.oid } : null,
      }),
    };
  }
  if (area === "run" && action === "list") {
    if (world.runsFail) return { ok: false, out: "" };
    return { ok: true, out: JSON.stringify(runs) };
  }
  if (area === "run" && action === "download") {
    const v = verdicts.get(Number(args[2]));
    if (!v) return { ok: false, out: "" };
    writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(v));
    return { ok: true, out: "" };
  }
  return { ok: false, out: "" };
}

const io = () => ({
  git: (/** @type {string[]} */ args) => run(repo, args),
  gh,
  sleep: async () => {},
  now: () => 0,
  log: (/** @type {string} */ line) => lines.push(line),
  pollMs: 1,
  // The backlog's locked write, on an in-memory backlog.
  fileFindings: (/** @type {any[]} */ findings) => ({
    ...applyFindings(backlog, null, findings, {
      add: (/** @type {any} */ f) => {
        const item = {
          id: `X-${backlog.items.length + 1}`,
          title: f.title,
          status: "triaged",
          notes: f.note,
        };
        backlog.items.push(item);
        return item;
      },
      note: (/** @type {any} */ item, /** @type {string} */ text) => {
        item.notes += `\n${text}`;
      },
    }),
    pushed: null,
  }),
});
const promote = (/** @type {string[]} */ ...argv) => main(["promote", ...argv], /** @type {any} */ (io()));

/** A green candidate verdict the project's CI wrote (verdict.fixtures/), for the tip. */
const baseVerdict = (over = {}) => ({
  ...JSON.parse(readFileSync(new URL("./verdict.fixtures/candidate-green.json", import.meta.url), "utf8")),
  commit: tip,
  target: tip,
  ...over,
});
const addRun = (/** @type {number} */ id, /** @type {any} */ verdict, over = {}) => {
  runs.push({
    databaseId: id,
    headSha: tip,
    headBranch: CI_REF,
    workflowName: "CI",
    status: "completed",
    conclusion: "success",
    createdAt: `2026-11-23T10:${String(id).padStart(2, "0")}:00Z`,
    url: `https://example.test/runs/${id}`,
    ...over,
  });
  if (verdict) verdicts.set(id, verdict);
};
const flakeOf = (/** @type {boolean} */ brake) => ({
  kind: "flake",
  flaky: [{ job: "browser", file: browserCheckFile("roundtrip"), name: null, brake }],
});

const expectNothingMerged = (/** @type {string} */ stagingBefore) => {
  expect(onOrigin("staging")).toBe(stagingBefore);
  expect(onOrigin(BRANCH)).toBe(prs.find((p) => p.headRefName === BRANCH).headRefOid);
};

// A test's own state, over the fixture's tip.
function reset() {
  runs = [];
  verdicts = new Map();
  ghCalls = [];
  lines = [];
  world = {};
  backlog = { items: [] };
  prs = [
    {
      number: 200,
      url: "https://example.test/pull/200",
      headRefName: BRANCH,
      headRefOid: tip,
      isCrossRepository: false,
    },
  ];
}

// The fixture: origin a bare repository in a new temp directory, repo its clone.
function setUp() {
  root = realpathSync(tempDir("risa-promote-test-"));
  const origin = join(root, "origin.git");
  repo = join(root, "repo");
  gitInit(["-q", "--bare", "-b", "dev", origin], { cwd: root, env: gitEnv() });
  run(root, ["clone", "-q", origin, repo]);
  // No auto gc or maintenance after each push and fetch: none has anything to do here (RISA-3698).
  run(origin, ["config", "receive.autogc", "false"]);
  git(["config", "maintenance.auto", "false"], ["checkout", "-q", "-B", "dev"]);
  commit("chore: start", "a.txt");
  git(["branch", "staging"]);
  commit("feat: new work", "b.txt");
  const merged = git([
    "commit-tree",
    "HEAD^{tree}",
    "-p",
    "HEAD",
    "-p",
    "staging",
    "-m",
    `chore(release): merge staging into ${BRANCH}`,
  ]);
  git([
    "push",
    "-q",
    "origin",
    "dev",
    "staging",
    `${merged}:refs/heads/${BRANCH}`,
    `${merged}:refs/heads/${CI_REF}`,
  ]);
  tip = merged;
  reset();
}
// Built once per file; each test gets a copy (RISA-2560: its git commands, per test, put the tier over its ceiling).
/** @type {{ root: string, tip: string }} */ let built;
beforeAll(() => {
  setUp();
  built = { root, tip };
});
afterAll(() => removeTemp(built.root));
/** A test's repository at DIR (a copy of the fixture), its state reset over the fixture's tip. */
const useRepo = (/** @type {string} */ dir) => {
  root = dir;
  repo = join(root, "repo");
  tip = built.tip;
  reset();
  // The guard on every test, read with no git started (RISA-3698): the only remote is the bare repository in the temp directory.
  expect(remoteUrls(repo)).toEqual([join(root, "origin.git")]);
};
// A copy for each test of the describes that call this, those that push or merge;
// releasePasses' cases read no repository.
const eachOwnRepo = () => {
  beforeEach(() => useRepo(copyFixture(built.root, "risa-promote-test-", ["repo"])));
  afterEach(() => {
    removeTemp(root);
  });
};
/** @type {string | undefined} */ let shared;
afterAll(() => shared && removeTemp(shared));
// One copy the describes that call this share: their tests refuse or read and push
// nothing, so origin never moves and promote's fetch finds what the last one did.
const sharedRepo = () => {
  beforeEach(() => useRepo((shared ??= copyFixture(built.root, "risa-promote-test-", ["repo"]))));
};

describe("the fixture", () => {
  it("stops at a failed git init, before any later git command", () => {
    const prior = root;
    try {
      const { error, calls } = withOldGit(setUp);
      expect(error?.message).toMatch(/^git init -q --bare -b dev .* failed \(exit 129\)/);
      expect(calls).toEqual([`init -q --bare -b dev ${join(root, "origin.git")}`]);
    } finally {
      removeTemp(root);
      root = prior;
    }
  });
});

describe("promote merges", () => {
  eachOwnRepo();
  it("a green candidate, pinned to its tip with a merge commit, and deletes its refs", async () => {
    addRun(1, baseVerdict());
    expect(await promote()).toBe(0);
    const merge = ghCalls.find((c) => c[1] === "merge") ?? [];
    expect(merge.slice(0, 4)).toEqual(["pr", "merge", "200", "--merge"]);
    expect(merge[merge.indexOf("--match-head-commit") + 1]).toBe(tip);
    expect(merge).not.toContain("--squash");
    expect(merge).not.toContain("--rebase");
    expect(merge).not.toContain("--admin");
    expect(merge).not.toContain("--auto");
    const staging = onOrigin("staging");
    git(["fetch", "-q", "origin", "staging"]);
    expect(git(["rev-parse", `${staging}^{tree}`])).toBe(git(["rev-parse", `${tip}^{tree}`]));
    expect(git(["rev-list", "--parents", "-n", "1", staging]).split(" ")).toHaveLength(3);
    expect(isOnOrigin(BRANCH)).toBe(false);
    expect(isOnOrigin(CI_REF)).toBe(false);
  });

  it("a flake with nothing on the brake list", async () => {
    addRun(1, baseVerdict(flakeOf(false)));
    expect(await promote()).toBe(0);
    expect(isOnOrigin(BRANCH)).toBe(false);
  });

  it("files a passing flake's test, and a second promotion of it notes that item", async () => {
    addRun(1, baseVerdict(flakeOf(false)));
    expect(await promote()).toBe(0);
    expect(backlog.items).toHaveLength(1);
    expect(backlog.items[0].notes).toContain("https://example.test/runs/1");
    expect(lines).toContain("  filed X-1");

    // The next candidate: staging (now with the first merge) merged into a new rc/ tip.
    git(["fetch", "-q", "origin", "staging"]);
    tip = git(["commit-tree", `${tip}^{tree}`, "-p", tip, "-p", "FETCH_HEAD", "-m", "chore(release): next"]);
    git(["push", "-q", "origin", `${tip}:refs/heads/${BRANCH}`, `${tip}:refs/heads/${CI_REF}`]);
    prs = [{ ...prs[0], number: 201, headRefOid: tip, merged: undefined }];
    runs = [];
    lines = [];
    addRun(2, baseVerdict(flakeOf(false)));
    expect(await promote()).toBe(0);
    expect(backlog.items).toHaveLength(1);
    expect(backlog.items[0].notes).toContain("https://example.test/runs/2");
    expect(lines).toContain("  noted on X-1");
  });

  it("finishes the cleanup when the merge's answer is lost", async () => {
    addRun(1, baseVerdict());
    world.mergeAnswerLost = true;
    expect(await promote()).toBe(0);
    expect(isOnOrigin(BRANCH)).toBe(false);
  });

  it("a candidate with no ci ref left", async () => {
    git(["push", "-q", "origin", `:refs/heads/${CI_REF}`]);
    addRun(1, baseVerdict());
    expect(await promote()).toBe(0);
  });
});

describe("promote refuses", () => {
  const refused = async (/** @type {string} */ text) => {
    const before = onOrigin("staging");
    expect(await promote()).toBe(REFUSED);
    expect(lines.at(-1)).toContain(text);
    expect(ghCalls.some((c) => c[1] === "merge")).toBe(false);
    expectNothingMerged(before);
  };

  describe("on the shared repository", () => {
    sharedRepo();
    it.each(["brake", "file", "infra", "something-new"])("a %s verdict", async (kind) => {
      addRun(1, baseVerdict({ kind }));
      await refused(`the verdict is ${kind}`);
    });

    it("a flake on the brake list", async () => {
      addRun(1, baseVerdict(flakeOf(true)));
      await refused("flaky on the brake list");
    });

    it("a stale verdict, for another commit", async () => {
      addRun(1, baseVerdict({ commit: "e".repeat(40) }));
      await refused("another commit");
    });

    it("a tip with no run", async () => {
      await refused("no readable candidate verdict");
    });

    it("a narrowed verdict", async () => {
      addRun(1, baseVerdict({ narrowed: true }));
      await refused("narrowed");
    });

    it("a proof run's verdict", async () => {
      addRun(1, baseVerdict({ forcedFlake: "roundtrip" }));
      await refused("proof run");
    });

    it("a verdict below the candidate tier", async () => {
      addRun(1, baseVerdict({ tier: "full", ranTier: "full" }));
      await refused("below candidate");
    });

    it("an expired artifact", async () => {
      addRun(1, null);
      await refused("7-day artifact expired");
    });

    it("an expired newest verdict, even with an older green", async () => {
      addRun(1, baseVerdict());
      addRun(2, null);
      await refused("no readable candidate verdict");
    });

    it("a newer failing verdict over an older green", async () => {
      addRun(1, baseVerdict());
      addRun(2, baseVerdict({ kind: "file" }));
      await refused("the verdict is file");
    });

    it("a run still going, even with an older green", async () => {
      addRun(1, baseVerdict());
      addRun(2, null, { status: "in_progress", conclusion: "" });
      await refused("still going");
    });

    it("an unreachable GitHub for the runs", async () => {
      addRun(1, baseVerdict());
      world.runsFail = true;
      await refused("can't be reached");
    });

    it("an unreachable GitHub for the PRs", async () => {
      addRun(1, baseVerdict());
      world.prListFails = true;
      expect(await promote()).toBe(REFUSED);
      expect(lines.at(-1)).toContain("could not read the open PRs");
      expect(ghCalls.some((c) => c[1] === "merge")).toBe(false);
    });

    it("a PR head that disagrees with the branch", async () => {
      addRun(1, baseVerdict());
      prs[0].headRefOid = "f".repeat(40);
      expect(await promote()).toBe(REFUSED);
      expect(lines.at(-1)).toContain("on the PR");
      expect(ghCalls.some((c) => c[1] === "merge")).toBe(false);
    });

    it("extra arguments, as usage", async () => {
      expect(await promote("now")).toBe(EXIT.usage);
      expect(ghCalls).toEqual([]);
    });
  });

  describe("after a push", () => {
    eachOwnRepo();
    it("a run of the old tip only, after a commit reached the candidate", async () => {
      addRun(1, baseVerdict());
      git(["checkout", "-q", "--detach", tip]);
      const newer = commit("fix: after the verdict", "c.txt");
      git(["push", "-q", "origin", `${newer}:refs/heads/${BRANCH}`]);
      prs[0].headRefOid = newer;
      expect(await promote()).toBe(REFUSED);
      // The fake lists the old run under any commit; the filter on headSha drops it.
      expect(lines.at(-1)).toContain("no readable candidate verdict");
      expect(ghCalls.some((c) => c[1] === "merge")).toBe(false);
    });

    it("a staging that moved since the cut", async () => {
      addRun(1, baseVerdict());
      git(["checkout", "-q", "staging"]);
      commit("fix: straight onto staging", "s.txt");
      git(["push", "-q", "origin", "staging"]);
      await refused("staging moved");
    });

    it("more than one candidate", async () => {
      addRun(1, baseVerdict());
      git(["push", "-q", "origin", `${tip}:refs/heads/rc/20261123-1100`]);
      prs.push({ ...prs[0], number: 201, headRefName: "rc/20261123-1100" });
      expect(await promote()).toBe(REFUSED);
      expect(lines.at(-1)).toContain("more than one");
    });
  });
});

describe("a time verdict and --accept-time (RISA-2888)", () => {
  const WORDS = "promote it, the browser job ran long but every test passed";
  const timeVerdict = (over = {}) => baseVerdict({ kind: "time", time: { jobs: ["browser"] }, ...over });

  describe("merged", () => {
    eachOwnRepo();
    it("merges a stored time verdict as green, with or without the old flags", async () => {
      addRun(1, timeVerdict());
      expect(await promote()).toBe(0);
      const merge = ghCalls.find((c) => c[1] === "merge") ?? [];
      expect(merge[merge.indexOf("--match-head-commit") + 1]).toBe(tip);
      expect(isOnOrigin(BRANCH)).toBe(false);
    });
  });

  describe("refused", () => {
    sharedRepo();
    it("reads --accept-time and --by-user, alone or together, and refuses anything else", () => {
      expect(parseArgs(["--accept-time", "--by-user", WORDS])).toEqual({ acceptTime: true, byUser: WORDS });
      expect(parseArgs(["--accept-time"])).toEqual({ acceptTime: true, byUser: null });
      expect(parseArgs([])).toEqual({ acceptTime: false, byUser: null });
      expect(() => parseArgs(["--by-user"])).toThrow();
      expect(() => parseArgs(["now"])).toThrow();
    });

    it("still refuses a file verdict and a time verdict with a brake-listed flake", async () => {
      addRun(1, timeVerdict({ flaky: flakeOf(true).flaky }));
      expect(await promote("--accept-time", "--by-user", WORDS)).toBe(REFUSED);
      expect(lines.at(-1)).toContain("flaky on the brake list");
      expect(ghCalls.some((c) => c[1] === "merge")).toBe(false);
    });
  });
});

describe("at the merge", () => {
  eachOwnRepo();
  it("a commit pushed after the verdict can't slip through", async () => {
    addRun(1, baseVerdict());
    const before = onOrigin("staging");
    world.beforeMerge = () => {
      git(["checkout", "-q", "--detach", tip]);
      const late = commit("feat: pushed after the verdict", "late.txt");
      git(["push", "-q", "origin", `${late}:refs/heads/${BRANCH}`]);
      world.late = late;
    };
    expect(await promote()).toBe(REFUSED);
    expect(lines.at(-1)).toContain("nothing was merged");
    expect(onOrigin("staging")).toBe(before);
    expect(onOrigin(BRANCH)).toBe(world.late);
  });

  it("keeps the refs when the merge can't be confirmed", async () => {
    addRun(1, baseVerdict());
    world.viewFails = true;
    expect(await promote()).toBe(EXIT.unknown);
    expect(lines.at(-1)).toContain("could not confirm");
    expect(onOrigin(BRANCH)).toBe(tip);
    expect(onOrigin(CI_REF)).toBe(tip);
  });

  it("keeps a branch that moved after the merge", async () => {
    addRun(1, baseVerdict());
    const io2 = io();
    let late = "";
    const wrapped = {
      ...io2,
      gh(/** @type {string[]} */ args) {
        const out = gh(args);
        if (args[1] === "merge") {
          git(["checkout", "-q", "--detach", tip]);
          late = commit("feat: after the merge", "after.txt");
          git(["push", "-q", "origin", `${late}:refs/heads/${BRANCH}`]);
        }
        return out;
      },
    };
    expect(await main(["promote"], /** @type {any} */ (wrapped))).toBe(0);
    expect(onOrigin(BRANCH)).toBe(late);
    expect(lines.join("\n")).toContain("moved");
  });
});

describe("the held dev PR into staging", () => {
  describe("beside a candidate", () => {
    eachOwnRepo();
    it("is never counted, merged, closed or edited", async () => {
      const held = { ...HELD };
      prs.unshift(held);
      addRun(1, baseVerdict());
      expect(await promote()).toBe(0);
      expect(held).toEqual(HELD);
      expect(
        ghCalls.filter((c) => c[0] === "pr").every((c) => ["list", "merge", "view"].includes(`${c[1]}`)),
      ).toBe(true);
      expect(ghCalls.flat()).not.toContain("115");
    });
  });

  describe("with no candidate", () => {
    sharedRepo();
    it("alone is no candidate", async () => {
      prs = [{ ...HELD }];
      expect(await promote()).toBe(REFUSED);
      expect(lines.at(-1)).toContain("no open candidate");
      expect(ghCalls.every((c) => c[1] === "list")).toBe(true);
    });

    it("a fork's rc/ head is no candidate", async () => {
      prs = [{ ...prs[0], isCrossRepository: true }];
      expect(await promote()).toBe(REFUSED);
      expect(lines.at(-1)).toContain("no open candidate");
    });
  });
});

describe("releasePasses", () => {
  const SHA = "a".repeat(40);
  const v = (over = {}) => ({ commit: SHA, ranTier: "candidate", kind: "green", flaky: [], ...over });

  it.each([
    ["green", v(), true],
    ["an unknown tier", v({ ranTier: "nonsense" }), false],
    ["a flake off the list", v({ kind: "flake", flaky: [{ file: "x", brake: false }] }), true],
    ["a flake on the list", v({ kind: "flake", flaky: [{ file: "x", brake: true }] }), false],
    [
      "one of two on the list",
      v({
        kind: "flake",
        flaky: [
          { file: "x", brake: false },
          { file: "y", brake: true },
        ],
      }),
      false,
    ],
    ["a flake with no brake flag", v({ kind: "flake", flaky: [{ file: "x" }] }), false],
    ["a flake naming nothing", v({ kind: "flake", flaky: [] }), false],
    ["a broken flaky list", v({ kind: "flake", flaky: "x" }), false],
    ["no verdict", null, false],
  ])("%s", (_name, verdict, pass) => {
    expect(releasePasses(verdict, "candidate", SHA).pass).toBe(pass);
  });

  it("passes a stored time verdict as green, and keeps the other checks", () => {
    expect(releasePasses(v({ kind: "time" }), "candidate", SHA)).toEqual({ pass: true, why: "green" });
    for (const over of [
      { kind: "time", narrowed: true },
      { kind: "time", forcedFlake: "x" },
      { kind: "time", ranTier: "full" },
      { kind: "time", commit: "b".repeat(40) },
      { kind: "time", flaky: [{ file: "x", brake: true }] },
    ])
      expect(releasePasses(v(over), "candidate", SHA).pass).toBe(false);
  });

  // A release-tier verdict as the project's CI builds it (verdict.fixtures/, from its
  // buildVerdict), joined to the gate at the release tier.
  it("passes a built release verdict at the release tier, and a candidate one doesn't", () => {
    const read = (/** @type {string} */ name) =>
      JSON.parse(readFileSync(new URL(`./verdict.fixtures/${name}`, import.meta.url), "utf8"));
    const release = read("release-green.json");
    expect(releasePasses(release, "release", release.commit)).toEqual({ pass: true, why: "green" });
    expect(releasePasses(release, "candidate", release.commit).pass).toBe(true);
    const candidate = read("candidate-green.json");
    expect(releasePasses(candidate, "release", candidate.commit)).toEqual({
      pass: false,
      why: "the run reached candidate, below release",
    });
  });
});
