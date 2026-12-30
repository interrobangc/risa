// Risa's ship hooks (release/ship.ts), against a throwaway repo with a bare origin,
// tags v0.1.0 and v0.2.0, and a fake `gh` whose runs are files the test writes. A hook runs in this
// process but where a case is about its arguments or its exit.
// Nothing here pushes to the real origin, tags this repo or writes the real ~/.risa.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  Refusal,
  bumpChangelog,
  bumpPackage,
  changelogGap,
  check,
  ciVerdict,
  highestTag,
  notify,
  parseTags,
  requireCi,
  requireReleaseCi,
  ship,
} from "./ship.ts";
import { compareVersions } from "../loops/shared/versions.ts";
import { inProcess } from "../loops/test-support/in-process.ts";
import { lineWith } from "../loops/test-support/line-with.ts";
import { copyFixture, removeTemp, tempDir } from "../loops/test-support/test-temp.mjs";

const SCRIPT = fileURLToPath(new URL("./ship.ts", import.meta.url));
const PKG = (/** @type {string} */ v) =>
  `{\n  "name": "sample-tool",\n  "version": "${v}",\n  "private": true\n}\n`;
const CHANGELOG = "# Changelog\n\n## Unreleased\n\n- A sample change.\n\n## v0.2.0\n\n- An older one.\n";

// gh run list --commit <sha>: the runs $GH_RUNS (a folder: a file per sha) holds for it.
const GH = `#!/bin/sh
[ "$1 $2" = "run list" ] || { echo "unexpected gh $*" >&2; exit 1; }
while [ $# -gt 0 ]; do
  [ "$1" = --commit ] && { cat "$GH_RUNS/$2" 2>/dev/null || echo "[]"; exit 0; }
  shift
done
echo "[]"
`;

let root = "",
  repo = "",
  origin = "";
/** @type {Record<string, object[]>} */
let runs = {};
const git = (/** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const bare = (/** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", origin, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const commit = (/** @type {Record<string, string>} */ files, /** @type {string} */ msg) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git("add", "-A");
  git("commit", "-qm", msg);
  return git("rev-parse", "HEAD");
};
const green = (/** @type {string} */ sha) => {
  runs[sha] = [{}];
};
/** The environment a hook runs in, with EXTRA, its fake GitHub answering what `runs` holds. */
const envOf = (extra = {}) => {
  const dir = join(root, "runs");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  for (const [sha, list] of Object.entries(runs))
    writeFileSync(
      join(dir, sha),
      JSON.stringify(
        list.map((/** @type {any} */ r, i) => ({
          databaseId: i + 1,
          headSha: sha,
          headBranch: "main",
          status: r.status ?? "completed",
          conclusion: r.conclusion ?? "success",
          createdAt: `2026-01-0${i + 1}T00:00:00Z`,
          url: `https://example.test/run/${i + 1}`,
          workflowName: r.workflow ?? "CI",
          attempt: 1,
        })),
      ),
    );
  return {
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    HOME: join(root, "home"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_SHIPS_DIR: join(root, "ships"),
    RISA_ASKS_DIR: join(root, "asks"),
    GH_RUNS: dir,
    ...extra,
  };
};
/** The hook as the ship runs it, a process of its own. */
const hook = (/** @type {string[]} */ words, extra = {}) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...words], {
    cwd: repo,
    encoding: "utf8",
    env: envOf(extra),
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
/** The hook VERB in this process. */
const here = async (
  /** @type {typeof check | typeof notify} */ verb,
  /** @type {string} */ version,
  extra = {},
) => {
  const refused = (/** @type {unknown} */ e) => e instanceof Refusal;
  const r = await inProcess(() => verb(version), { env: envOf(extra), cwd: repo, refused });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

/** The repo and its origin, built once; a case that needs them starts from a copy. */
let template = "";
beforeAll(() => {
  template = realpathSync(tempDir("release-ship-template-"));
  repo = join(template, "repo");
  origin = join(template, "origin.git");
  mkdirSync(join(template, "bin"));
  mkdirSync(join(template, "home"));
  writeFileSync(join(template, "bin", "gh"), GH);
  chmodSync(join(template, "bin", "gh"), 0o755);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "core.hooksPath", "/dev/null");
  git("remote", "add", "origin", origin);
  commit(
    { "package.json": PKG("0.1.0"), "CHANGELOG.md": "# Changelog\n\n## Unreleased\n", "src/a.mjs": "1\n" },
    "a",
  );
  git("tag", "-a", "v0.1.0", "-m", "v0.1.0");
  commit({ "package.json": PKG("0.2.0"), "CHANGELOG.md": CHANGELOG }, "chore(release): v0.2.0");
  git("tag", "-a", "v0.2.0", "-m", "v0.2.0");
  commit({ "src/a.mjs": "2\n", "plans/backlog.md": "# Backlog\n" }, "feat: a change");
  git("push", "-q", "origin", "main", "--tags");
});
afterAll(() => {
  if (template) removeTemp(template);
});
const ownRepo = () => {
  beforeEach(() => {
    root = copyFixture(template, "release-ship-", ["repo"]);
    repo = join(root, "repo");
    origin = join(root, "origin.git");
    runs = {};
  });
  afterEach(() => {
    removeTemp(root);
  });
};

describe("the helpers", () => {
  it("compares versions and finds the highest tag", () => {
    expect(compareVersions("0.2.1", "v0.2.0")).toBeGreaterThan(0);
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("0.2.0", "v0.2.0")).toBe(0);
    expect(compareVersions("0.3.0-rc.1", "0.3.0")).toBeLessThan(0);
    expect(highestTag(["v0.9.0", "v0.10.0", "v0.2.0"])).toBe("v0.10.0");
    expect(highestTag([])).toBeNull();
    expect(compareVersions("0.3.0-rc.10", "0.3.0-rc.9")).toBeGreaterThan(0);
    expect(compareVersions("0.3.0-rc.1", "0.3.0-rc.1.1")).toBeLessThan(0);
    expect(compareVersions("0.3.0-1", "0.3.0-alpha")).toBeLessThan(0);
    expect(compareVersions("0.3.0-alpha", "0.3.0-beta")).toBeLessThan(0);
    expect(compareVersions("v0.3.0-rc.2", "0.3.0-rc.2")).toBe(0);
    expect(highestTag(["v0.3.0-rc.9", "v0.3.0-rc.10"])).toBe("v0.3.0-rc.10");
    const tags = parseTags(
      "a1\trefs/tags/v0.1.0\nb2\trefs/tags/v0.2.0\nc3\trefs/tags/v0.2.0^{}\nd4\trefs/tags/vnext\n",
    );
    expect([...tags]).toEqual([
      ["v0.1.0", "a1"],
      ["v0.2.0", "c3"],
    ]);
  });

  it("reads CI's verdict from the runs", () => {
    const sha = "a".repeat(40);
    expect(
      ciVerdict(
        [{ databaseId: 1, headSha: sha, status: "completed", conclusion: "success", createdAt: "1" }],
        sha,
      ),
    ).toEqual({ ok: true });
    expect(ciVerdict(null, sha)).toMatchObject({ ok: false, why: expect.stringMatching(/can't be read/) });
    expect(ciVerdict([], sha)).toMatchObject({ why: expect.stringMatching(/no CI run/) });
    // The newest completed run decides: a rerun's success after a failure passes.
    const r = (/** @type {string} */ conclusion, /** @type {string} */ createdAt) => ({
      databaseId: 1,
      headSha: sha,
      status: "completed",
      conclusion,
      createdAt,
    });
    expect(ciVerdict([r("failure", "1"), r("success", "2")], sha)).toEqual({ ok: true });
    expect(ciVerdict([r("success", "1"), r("failure", "2")], sha)).toMatchObject({
      why: expect.stringMatching(/didn't pass/),
    });
    // A cancelled newest run is marked to run again (RISA-1127); a failed one isn't.
    expect(ciVerdict([r("success", "1"), r("cancelled", "2")], sha)).toMatchObject({
      ok: false,
      cancelled: true,
      why: expect.stringMatching(/cancelled/),
    });
    expect(ciVerdict([r("cancelled", "1"), r("failure", "2")], sha)).not.toHaveProperty("cancelled");
  });

  describe("requireCi on a cancelled base (RISA-1127)", () => {
    const sha = "b".repeat(40);
    /** @param {string} conclusion @param {number} code @param {string[]} [tiers] */
    const fake = (conclusion, code, tiers = ["unit", "components", "full"]) => {
      /** @type {any[]} */
      const requests = [];
      /** @type {string[]} */
      const logged = [];
      const io = /** @type {any} */ ({ log: (/** @type {string} */ l) => logged.push(l) });
      const deps = /** @type {any} */ ({
        io: () => io,
        tiers: () => tiers,
        listRuns: () => [{ databaseId: 1, headSha: sha, status: "completed", conclusion, createdAt: "1" }],
        requestRun: async (/** @type {any} */ request, /** @type {any} */ withIo) => {
          requests.push(request);
          withIo.log("https://example.test/run/9");
          request.onVerdict?.({ kind: code ? "brake" : "green" }, { url: "https://example.test/run/9" });
          return code;
        },
      });
      return { deps, requests, logged };
    };
    /** @type {string[]} */
    let out = [];
    /** @type {any} */
    let write;
    beforeEach(() => {
      out = [];
      write = process.stdout.write;
      process.stdout.write = /** @type {any} */ ((/** @type {string} */ s) => out.push(s));
    });
    afterEach(() => {
      process.stdout.write = write;
    });

    it("runs it again on its own ref and passes on green", async () => {
      const f = fake("cancelled", 0);
      await expect(requireCi(sha, "0.2.8", f.deps)).resolves.toBeUndefined();
      expect(f.requests).toEqual([
        expect.objectContaining({ tier: "full", branch: "release-v0.2.8", sha, waitMin: 30 }),
      ]);
      expect(out.join("")).toMatch(/cancelled\b.*release-v0\.2\.8/);
    });

    it("refuses with the run's link on red", async () => {
      const f = fake("cancelled", 1);
      await expect(requireCi(sha, "0.2.8", f.deps)).rejects.toThrow(
        /again\b(?=.*b{8})(?=.*exit 1\b)(?=.*https:\/\/example\.test\/run\/9\b)/,
      );
    });

    it("needs no request on a success, and refuses a failure without one", async () => {
      const ok = fake("success", 0);
      await requireCi(sha, "0.2.8", ok.deps);
      const failed = fake("failure", 0);
      await expect(requireCi(sha, "0.2.8", failed.deps)).rejects.toThrow(/(?=.*b{8})(?=.*failure)/);
      expect([...ok.requests, ...failed.requests]).toEqual([]);
      expect(out).toEqual([]);
    });

    describe("the rerun's tier (RISA-1158)", () => {
      it("asks for the only tier when the tier data has one", async () => {
        const f = fake("cancelled", 0, ["unit"]);
        await requireCi(sha, "0.2.8", f.deps);
        expect(f.requests).toEqual([expect.objectContaining({ tier: "unit" })]);
        expect(out.join("")).toMatch(/release-v0\.2\.8(?=.*tier unit)/);
      });

      it("asks for the highest of several tiers", async () => {
        const f = fake("cancelled", 0, ["unit", "components", "full"]);
        await requireCi(sha, "0.2.8", f.deps);
        expect(f.requests).toEqual([expect.objectContaining({ tier: "full" })]);
        expect(out.join("")).toMatch(/\(tier full\)/);
      });
    });
  });

  describe("a lagging --commit listing (RISA-1712)", () => {
    const sha = "c".repeat(40);
    const green = { databaseId: 3, headSha: sha, status: "completed", conclusion: "success", createdAt: "3" };
    /** GitHub's --commit listing lags: only the unfiltered newest runs show the green run. */
    const lagging = () => {
      /** @type {any[]} */
      const requests = [];
      const deps = /** @type {any} */ ({
        io: () => ({ log: () => {} }),
        tiers: () => ["unit", "full"],
        listRuns: (/** @type {any} */ _io, /** @type {string[]} */ args) =>
          args.includes("--commit") ? [] : [green, { ...green, databaseId: 4, headSha: "d".repeat(40) }],
        requestRun: async (/** @type {any} */ request) => {
          requests.push(request);
          return 1;
        },
      });
      return { deps, requests };
    };
    /** @type {any} */
    let write;
    beforeEach(() => {
      write = process.stdout.write;
      process.stdout.write = /** @type {any} */ (() => true);
    });
    afterEach(() => {
      process.stdout.write = write;
    });

    it("requireCi finds the green run among the repo's newest", async () => {
      const f = lagging();
      await expect(requireCi(sha, "0.2.8", f.deps)).resolves.toBeUndefined();
      expect(f.requests).toEqual([]);
    });

    it("requireReleaseCi passes it without asking for a run", async () => {
      const f = lagging();
      await expect(requireReleaseCi(sha, "0.2.8", f.deps)).resolves.toBeUndefined();
      expect(f.requests).toEqual([]);
    });

    it("keeps the newest runs to the commit: another commit's green run doesn't count", async () => {
      const f = lagging();
      await expect(requireCi("e".repeat(40), "0.2.8", f.deps)).rejects.toThrow(/no CI run\b.*\be{8}/);
    });
  });

  it("bumps the one version value and the changelog's heading", () => {
    expect(bumpPackage(PKG("0.2.0"), "0.2.1")).toBe(PKG("0.2.1"));
    expect(bumpChangelog(CHANGELOG, "0.2.1")).toBe(
      "# Changelog\n\n## Unreleased\n\n## v0.2.1\n\n- A sample change.\n\n## v0.2.0\n\n- An older one.\n",
    );
  });
});

describe("changelogGap (RISA-1228)", () => {
  const empty = "# Changelog\n\n## Unreleased\n\n## v0.2.0\n\n- An older one.\n";
  const filled =
    "# Changelog\n\n## Unreleased\n\n### Other changes\n\n- A fix.\n\n## v0.2.0\n\n- An older one.\n";

  it("refuses an empty Unreleased with a fix since the tag, naming it", () => {
    const why = changelogGap(empty, ["docs: a note", "fix(ship): a sample fix (RISA-1)"], "v0.2.0");
    expect(why).toMatch(/## Unreleased(?=.*\b1 feat\/fix commit)(?=.*v0\.2\.0)/);
    expect(why).toMatch(/"fix\(ship\): a sample fix \(RISA-1\)"/);
    expect(why).toMatch(/## Unreleased/);
    expect(why).not.toMatch(/docs: a note/);
  });

  it("passes the same with a list line", () => {
    expect(changelogGap(filled, ["fix(ship): a sample fix"])).toBeNull();
  });

  it("passes an empty section over docs and chore subjects only", () => {
    expect(changelogGap(empty, ["docs(x): a doc", "chore(backlog): a move", "test: a test"])).toBeNull();
  });

  it("counts feat!, names the first few and counts the rest", () => {
    const why = changelogGap(empty, ["feat!: a break", "feat(a): one", "fix: two", "fix(b)!: three"]);
    expect(why).toMatch(/4 feat\/fix commits/);
    expect(why).toMatch(/"feat!: a break", "feat\(a\): one", "fix: two", and 1 more/);
  });

  it("doesn't count a release commit or a merge", () => {
    const subjects = ["chore(release): v0.2.0", "Merge branch 'fix/a'", "Merge pull request #3 from fix/b"];
    expect(changelogGap(empty, subjects)).toBeNull();
  });

  it("reads only Unreleased, not the release below it", () => {
    expect(changelogGap("# Changelog\n\n## Unreleased\n", ["fix: a"])).toMatch(/is empty/);
  });
});

describe("check", () => {
  ownRepo();
  it("passes a green tip above the highest tag and prints it", async () => {
    const tip = git("rev-parse", "HEAD");
    green(tip);
    const r = hook(["check", "0.2.1"]);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toBe(`tip=${tip}\n`);
  });

  it("refuses a tagged version and one not above the highest tag", async () => {
    green(git("rev-parse", "HEAD"));
    const tagged = hook(["check", "0.2.0"]);
    expect(tagged.status).toBe(1);
    expect(tagged.err).toMatch(/v0\.2\.0\b.*\balready tagged\b/);
    const below = await here(check, "0.1.9");
    expect(below.status).toBe(1);
    expect(below.err).toMatch(/0\.1\.9\b.*v0\.2\.0\b/);
  });

  it("refuses a failed, running or missing CI run, each saying why", async () => {
    const tip = git("rev-parse", "HEAD");
    runs[tip] = [{ conclusion: "failure" }];
    expect(await here(check, "0.2.1")).toMatchObject({
      status: 1,
      err: expect.stringMatching(/CI\b.*failure/),
    });
    runs[tip] = [{ status: "in_progress", conclusion: "" }];
    expect(await here(check, "0.2.1")).toMatchObject({
      status: 1,
      err: expect.stringMatching(/still running/),
    });
    // Another workflow's run is not CI's.
    runs[tip] = [{ workflow: "Pages" }];
    expect(await here(check, "0.2.1")).toMatchObject({
      status: 1,
      err: expect.stringMatching(/no CI run\b/),
    });
  });

  it("passes an empty ## Unreleased over a fix since the tag, saying it will draft (RISA-1228, RISA-1800)", async () => {
    const tip = commit(
      { "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n## v0.2.0\n" },
      "fix(tool): a sample fix",
    );
    git("push", "-q", "origin", "main");
    green(tip);
    const r = await here(check, "0.2.1");
    expect(r.status).toBe(0);
    expect(r.out).toMatch(
      new RegExp(`^changelog=will draft\\b(?=.*\\b2 feat/fix commits)(?=.*v0\\.2\\.0).*\ntip=${tip}\n$`),
    );
  });

  it("passes a green commit followed only by a backlog commit", async () => {
    const base = git("rev-parse", "HEAD");
    green(base);
    commit({ "plans/backlog.md": "# Backlog\n\n- RISA-1: a new item\n" }, "docs(backlog): an item");
    git("push", "-q", "origin", "main");
    const r = await here(check, "0.2.1");
    expect(r.status).toBe(0);
    expect(r.out).toBe(`tip=${base}\n`);
  });

  it("takes RISA_SHIP_AT's first-parent commit though origin/main moved past it (RISA-1453)", async () => {
    const at = git("rev-parse", "HEAD");
    green(at);
    const later = commit({ "src/a.mjs": "3\n" }, "feat: a later change");
    green(later);
    git("push", "-q", "origin", "main");
    const r = await here(check, "0.2.1", { RISA_SHIP_AT: at.slice(0, 10) });
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toBe(`tip=${at}\n`);
    expect((await here(check, "0.2.1")).out).toBe(`tip=${later}\n`);
  });

  it("refuses a RISA_SHIP_AT off origin/main's first parents, or one only plans/ changes (RISA-1453)", async () => {
    const tip = git("rev-parse", "HEAD");
    green(tip);
    git("checkout", "-qb", "side");
    const side = commit({ "src/a.mjs": "side\n" }, "feat: a side change");
    green(side);
    git("checkout", "-q", "main");
    const off = await here(check, "0.2.1", { RISA_SHIP_AT: side });
    expect(off.status).toBe(1);
    expect(off.err).toEqual(lineWith(`RISA_SHIP_AT=${side}`, "origin/main"));
    expect(off.out).toBe("");
    const plans = commit(
      { "plans/backlog.md": "# Backlog\n\n- RISA-1: an item\n" },
      "docs(backlog): an item",
    );
    green(plans);
    git("push", "-q", "origin", "main");
    const only = await here(check, "0.2.1", { RISA_SHIP_AT: plans });
    expect(only.status).toBe(1);
    expect(only.err).toEqual(lineWith(`RISA_SHIP_AT=${plans}`, "plans/"));
    expect((await here(check, "0.2.1", { RISA_SHIP_AT: "--all" })).err).toMatch(/isn't a sha/);
  });
});

describe("ship: a release branch (RISA-1165)", () => {
  ownRepo();
  /** @type {string[]} */
  let out = [];
  /** @type {any} */
  let write;
  beforeEach(() => {
    out = [];
    write = process.stdout.write;
    process.stdout.write = /** @type {any} */ ((/** @type {string} */ s) => out.push(s));
  });
  afterEach(() => {
    process.stdout.write = write;
  });

  /**
   * Fake CI: listRuns reads `runs`; requestRun records the request, runs DURING (main
   * moving while CI runs), marks the commit green unless CODE is red, and returns CODE.
   * @param {{ code?: number, during?: () => void }} [opts]
   */
  const fakeCi = ({ code = 0, during } = {}) => {
    /** @type {any[]} */
    const requests = [];
    const deps = /** @type {any} */ ({
      cwd: () => repo,
      io: () => ({ log: () => {} }),
      tiers: () => ["unit", "full"],
      listRuns: (/** @type {any} */ _io, /** @type {string[]} */ args) => {
        const sha = args[args.indexOf("--commit") + 1];
        return (runs[sha] ?? []).map((/** @type {any} */ r) => ({
          databaseId: 1,
          headSha: sha,
          status: "completed",
          conclusion: r.conclusion ?? "success",
          createdAt: "1",
        }));
      },
      requestRun: async (/** @type {any} */ request, /** @type {any} */ io) => {
        requests.push(request);
        during?.();
        io.log("https://example.test/run/7");
        if (!code) green(request.sha);
        return code;
      },
    });
    return { deps, requests };
  };
  /** A commit pushed to origin's main from another clone. */
  const elsewhere = (/** @type {Record<string, string>} */ files, /** @type {string} */ msg) => {
    const other = join(root, "other");
    execFileSync("git", ["clone", "-q", origin, other]);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(other, path)), { recursive: true });
      writeFileSync(join(other, path), text);
    }
    const o = (/** @type {string[]} */ ...a) =>
      execFileSync("git", ["-C", other, "-c", "user.name=o", "-c", "user.email=o@example.com", ...a], {
        stdio: "pipe",
      });
    o("add", "-A");
    o("commit", "-qm", msg);
    o("push", "-q", "origin", "main");
    rmSync(other, { recursive: true, force: true });
    return bare("rev-parse", "main");
  };
  const branchOn = () => bare("for-each-ref", "--format=%(objectname)", "refs/heads/release/v0.2.1");
  const tagOn = () => bare("for-each-ref", "--format=%(*objectname)", "refs/tags/v0.2.1");
  const worktrees = () => git("worktree", "list", "--porcelain").match(/^worktree /gm)?.length;

  it("drafts an empty ## Unreleased over a feat since the tag before the release commit (RISA-1228, RISA-1800)", async () => {
    commit({ "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n## v0.2.0\n" }, "docs: no notes");
    git("push", "-q", "origin", "main");
    green(git("rev-parse", "HEAD"));
    const ci = fakeCi();
    /** @type {string[]} */
    const prompts = [];
    ci.deps.draft = (/** @type {string} */ p) => {
      prompts.push(p);
      return "- **A change:** it changed.\n";
    };
    ci.deps.mdChecks = () => {};
    await ship("0.2.1", ci.deps);
    expect(prompts).toEqual([expect.stringContaining("feat: a change")]);
    const release = branchOn();
    expect(bare("log", "-2", "--format=%s", release)).toBe(
      "chore(release): v0.2.1\ndocs(release): changelog for v0.2.1",
    );
    expect(bare("show", `${release}:CHANGELOG.md`)).toContain("## v0.2.1\n\n- **A change:** it changed.\n");
    expect(tagOn()).toBe(release);
  });

  it("tags the branch's bump commit CI ran on and merges it into main, leaving the main checkout alone", async () => {
    const before = git("rev-parse", "HEAD");
    green(before);
    writeFileSync(join(repo, "src/a.mjs"), "an edit in progress\n");
    const status = git("status", "--porcelain");
    const ci = fakeCi();
    await ship("0.2.1", ci.deps);
    const release = branchOn();
    expect(bare("log", "-1", "--format=%s%n%P", release)).toBe(`chore(release): v0.2.1\n${before}`);
    expect(bare("diff", "--name-only", before, release).split("\n")).toEqual([
      "CHANGELOG.md",
      "package.json",
    ]);
    expect(bare("show", `${release}:package.json`)).toBe(PKG("0.2.1").trim());
    expect(bare("show", `${release}:CHANGELOG.md`)).toBe(bumpChangelog(CHANGELOG, "0.2.1").trim());
    expect(ci.requests).toEqual([
      expect.objectContaining({ tier: "full", branch: "release-v0.2.1", sha: release }),
    ]);
    expect(bare("cat-file", "-t", "v0.2.1")).toBe("tag");
    expect(tagOn()).toBe(release);
    // Main gets the bump by a merge.
    const merge = bare("rev-parse", "main");
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${before} ${release}`);
    expect(bare("show", "main:package.json")).toBe(PKG("0.2.1").trim());
    expect(out.join("")).toContain(`tag=v0.2.1\ncommit=${release}\nmerge=${merge}\n`);
    // The main checkout: its branch, HEAD, index and files as they were; no worktree left.
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(git("rev-parse", "HEAD")).toBe(before);
    expect(git("status", "--porcelain")).toBe(status);
    expect(readFileSync(join(repo, "src/a.mjs"), "utf8")).toBe("an edit in progress\n");
    expect(worktrees()).toBe(1);

    // Again: done already, nothing committed or requested.
    out = [];
    const again = fakeCi();
    await ship("0.2.1", again.deps);
    expect(out.join("")).toContain(`tag=v0.2.1\ncommit=${release}\n`);
    expect(again.requests).toEqual([]);
    expect(bare("rev-parse", "main")).toBe(merge);
  });

  it("branches at the release base, under backlog commits on main", async () => {
    const base = git("rev-parse", "HEAD");
    green(base);
    const backlog = elsewhere(
      { "plans/backlog.md": "# Backlog\n\n- RISA-1: an item\n" },
      "docs(backlog): an item",
    );
    await ship("0.2.1", fakeCi().deps);
    expect(bare("log", "-1", "--format=%P", branchOn())).toBe(base);
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${backlog} ${branchOn()}`);
  });

  it("tags the same commit when main moves during CI", async () => {
    green(git("rev-parse", "HEAD"));
    /** @type {string} */
    let moved = "";
    const ci = fakeCi({ during: () => (moved = elsewhere({ "src/b.mjs": "b\n" }, "feat: elsewhere")) });
    await ship("0.2.1", ci.deps);
    const release = branchOn();
    expect(ci.requests.map((r) => r.sha)).toEqual([release]);
    expect(tagOn()).toBe(release);
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${moved} ${release}`);
    expect(bare("show", "main:src/b.mjs")).toBe("b");
  });

  it("tags nothing and merges nothing when CI on the branch is red", async () => {
    const before = git("rev-parse", "HEAD");
    green(before);
    await expect(ship("0.2.1", fakeCi({ code: 1 }).deps)).rejects.toThrow(
      /(?=.*exit 1\b)(?=.*https:\/\/example\.test\/run\/7\b)(?=.*nothing is tagged)/,
    );
    expect(tagOn()).toBe("");
    expect(bare("rev-parse", "main")).toBe(before);
    expect(branchOn()).not.toBe("");
    expect(worktrees()).toBe(1);
  });

  it("reuses a release branch already pushed, committing nothing new", async () => {
    green(git("rev-parse", "HEAD"));
    await expect(ship("0.2.1", fakeCi({ code: 1 }).deps)).rejects.toThrow(/nothing is tagged/);
    const release = branchOn();
    const count = bare("rev-list", "--count", "--all");
    out = [];
    const ci = fakeCi();
    await ship("0.2.1", ci.deps);
    expect(out.join("")).toMatch(/release\/v0\.2\.1\b(?=.*already on origin)(?=.*\b\w{8}\b)/);
    expect(branchOn()).toBe(release);
    expect(ci.requests.map((r) => r.sha)).toEqual([release]);
    expect(tagOn()).toBe(release);
    // The merge is the one new commit.
    expect(Number(bare("rev-list", "--count", "--all"))).toBe(Number(count) + 1);
    expect(bare("show", "main:CHANGELOG.md").match(/^## v0\.2\.1$/gm)).toHaveLength(1);
  });

  it("leaves the tag standing when the merge-back conflicts past CHANGELOG.md, naming the other file and the finishing command (RISA-2182)", async () => {
    green(git("rev-parse", "HEAD"));
    /** @type {string} */
    let moved = "";
    const ci = fakeCi({
      during: () =>
        (moved = elsewhere(
          {
            "package.json": PKG("0.2.0-next"),
            "CHANGELOG.md": CHANGELOG.replace("- A sample change.", "- A newer change.\n- A sample change."),
          },
          "chore: a pin",
        )),
    });
    await expect(ship("0.2.1", ci.deps)).rejects.toThrow(
      /v0\.2\.1 is tagged(?=.*package\.json)(?=.*git pull --no-ff origin release\/v0\.2\.1 && git push origin main)/,
    );
    expect(tagOn()).toBe(branchOn());
    expect(out.join("")).toContain(`tag=v0.2.1\ncommit=${branchOn()}\n`);
    expect(bare("rev-parse", "main")).toBe(moved);
    expect(worktrees()).toBe(1);
  });

  describe("the merge-back's CHANGELOG (RISA-2182)", () => {
    /** Ships 0.2.1 with main's CHANGELOG.md set to TEXT during CI; main's CHANGELOG after. */
    const shipOver = async (/** @type {string} */ text) => {
      green(git("rev-parse", "HEAD"));
      await ship("0.2.1", fakeCi({ during: () => elsewhere({ "CHANGELOG.md": text }, "docs: a note") }).deps);
      expect(bare("log", "-1", "--format=%P", "main").split(" ")[1]).toBe(branchOn());
      return bare("show", "main:CHANGELOG.md");
    };
    const released = "## v0.2.1\n\n- A sample change.\n\n## v0.2.0\n\n- An older one.";

    it("rebuilds a clash: the release's section as released, main's newer line under a fresh Unreleased", async () => {
      const text = CHANGELOG.replace("- A sample change.", "- A newer change.\n- A sample change.");
      expect(await shipOver(text)).toBe(`# Changelog\n\n## Unreleased\n\n- A newer change.\n\n${released}`);
    });

    it("rebuilds a clean merge: main's line below the cut's lines goes under Unreleased, not the release", async () => {
      const text = CHANGELOG.replace("- A sample change.", "- A sample change.\n- A later change.");
      expect(await shipOver(text)).toBe(`# Changelog\n\n## Unreleased\n\n- A later change.\n\n${released}`);
    });

    it("keeps main's edit of an older section (no rebuild)", async () => {
      const text = CHANGELOG.replace("- An older one.", "- An older one, corrected.");
      expect(await shipOver(text)).toBe(
        `# Changelog\n\n## Unreleased\n\n## v0.2.1\n\n- A sample change.\n\n## v0.2.0\n\n- An older one, corrected.`,
      );
    });

    it("refuses a clash where main's file has no ## Unreleased, leaving no merge in progress", async () => {
      green(git("rev-parse", "HEAD"));
      /** @type {string} */
      let moved = "";
      const text = CHANGELOG.replace("## Unreleased\n\n- A sample change.", "## Next\n\n- A renamed change.");
      const ci = fakeCi({ during: () => (moved = elsewhere({ "CHANGELOG.md": text }, "docs: a rename")) });
      await expect(ship("0.2.1", ci.deps)).rejects.toThrow(/\bmain\b.*CHANGELOG\.md/);
      expect(tagOn()).toBe(branchOn());
      expect(bare("rev-parse", "main")).toBe(moved);
      expect(worktrees()).toBe(1);
      expect(() => git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toThrow();
    });
  });

  it("finishes the merge-back on a retry after main refused the push", async () => {
    green(git("rev-parse", "HEAD"));
    const hookFile = join(origin, "hooks", "pre-receive");
    writeFileSync(
      hookFile,
      '#!/bin/sh\nwhile read o n ref; do [ "$ref" = refs/heads/main ] && { echo "main is closed" >&2; exit 1; }; done; exit 0\n',
    );
    chmodSync(hookFile, 0o755);
    const before = bare("rev-parse", "main");
    await expect(ship("0.2.1", fakeCi().deps)).rejects.toThrow(/\bmain\b.*main is closed/);
    const release = branchOn();
    expect(tagOn()).toBe(release);
    expect(bare("rev-parse", "main")).toBe(before);
    rmSync(hookFile);
    out = [];
    const ci = fakeCi();
    await ship("0.2.1", ci.deps);
    expect(ci.requests).toEqual([]);
    expect(out.join("")).toMatch(/v0\.2\.1\b.*\balready on origin\b[^]*\nmerge=/);
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${before} ${release}`);
  });

  it("refuses a base whose CI didn't pass, pushing nothing", async () => {
    const before = bare("rev-parse", "main");
    runs[before] = [{ conclusion: "failure" }];
    const ci = fakeCi();
    await expect(ship("0.2.1", ci.deps)).rejects.toThrow(/CI didn't pass/);
    expect(ci.requests).toEqual([]);
    expect(bare("rev-parse", "main")).toBe(before);
    expect(branchOn()).toBe("");
    expect(tagOn()).toBe("");
  });

  it("refuses a release branch on origin that isn't the release commit", async () => {
    git("push", "-q", "origin", "HEAD:refs/heads/release/v0.2.1");
    await expect(ship("0.2.1", fakeCi().deps)).rejects.toThrow(/release\/v0\.2\.1\b.*\b[0-9a-f]{8}\b/);
    expect(tagOn()).toBe("");
  });

  it("refuses a local tag left at another commit, naming both", async () => {
    green(git("rev-parse", "HEAD"));
    await expect(ship("0.2.1", fakeCi({ code: 1 }).deps)).rejects.toThrow(/nothing is tagged/);
    git("tag", "-a", "v0.2.1", "-m", "v0.2.1", "HEAD~1");
    await expect(ship("0.2.1", fakeCi().deps)).rejects.toThrow(branchOn().slice(0, 8));
    expect(tagOn()).toBe("");
  });

  it("refuses a tag on origin whose package.json has another version", async () => {
    git("tag", "-a", "v0.3.0", "-m", "v0.3.0");
    git("push", "-q", "origin", "v0.3.0");
    await expect(ship("0.3.0", fakeCi().deps)).rejects.toThrow(
      /v0\.3\.0\b(?=.*package\.json)(?=.*\b0\.2\.0\b)/,
    );
  });
});

describe("notify's link (RISA-1456)", () => {
  ownRepo();
  /** A release's install in HOME's releases folder: its bin/risa and package.json; its bin/risa. */
  const release = (/** @type {string} */ version) => {
    const dir = join(root, "home", ".risa", "releases", `v${version}`);
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "risa"), "#!/bin/sh\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version }));
    return join(dir, "bin", "risa");
  };
  /** The link, at a temp path, to the older 0.2.0; the 0.2.1 install made. */
  const setUp = () => {
    const link = join(root, "local-bin", "risa");
    mkdirSync(dirname(link));
    symlinkSync(release("0.2.0"), link);
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: repo }] }));
    return { link, shipped: release("0.2.1") };
  };
  const steps = (/** @type {string} */ out) => out.split("\n").filter((l) => l.startsWith("step="));

  it("relinks a link to an older release and says so instead of the ask", async () => {
    const { link, shipped } = setUp();
    const r = await here(notify, "0.2.1", { RISA_BIN_LINK: link, RISA_NO_LINK: "" });
    expect(steps(r.out)).toEqual([`step=relinked ${link}: v0.2.0 → v0.2.1`]);
    expect(r.out).not.toContain("ln -sf");
    expect(readlinkSync(link)).toBe(shipped);
  });

  it("with --no-link keeps the ask and the link", () => {
    const { link, shipped } = setUp();
    const r = hook(["notify", "0.2.1", "--no-link"], { RISA_BIN_LINK: link, RISA_NO_LINK: "" });
    expect(steps(r.out)).toEqual([
      expect.stringMatching(
        new RegExp(
          `(?=.*v0\\.2\\.0\\b)(?=.*v0\\.2\\.1\\b).*ln -sf ${dirname(dirname(shipped))}/bin/risa ${link}$`,
        ),
      ),
    ]);
    expect(readlinkSync(link)).toBe(release("0.2.0"));
  });

  it("RISA_NO_LINK=1 (risa ship --no-link) keeps the ask too", async () => {
    const { link } = setUp();
    const r = await here(notify, "0.2.1", { RISA_BIN_LINK: link, RISA_NO_LINK: "1" });
    expect(steps(r.out)).toEqual([expect.stringMatching(/v0\.2\.1\b.*ln -sf /)]);
  });
});

describe("usage", () => {
  ownRepo();
  it("refuses usage it can't read", () => {
    expect(hook(["deploy", "0.2.1"]).status).toBe(2);
    expect(hook(["check", "next"]).status).toBe(2);
  });
});
