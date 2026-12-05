// Risa's ship hooks (release/ship.mjs), against a throwaway repo with a bare origin,
// tags v0.1.0 and v0.2.0, and a fake `gh` whose runs are a file the test writes.
// Nothing here pushes to the real origin, tags this repo or writes the real ~/.risa.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  bumpChangelog,
  bumpPackage,
  changelogGap,
  ciVerdict,
  compareVersions,
  highestTag,
  parseTags,
  rawStoreName,
  releaseMessage,
  releaseReport,
  requireCi,
  requireReleaseCi,
  ship,
} from "./ship.mjs";

const SCRIPT = fileURLToPath(new URL("./ship.mjs", import.meta.url));
const PKG = (/** @type {string} */ v) =>
  `{\n  "name": "sample-tool",\n  "version": "${v}",\n  "private": true\n}\n`;
const CHANGELOG = "# Changelog\n\n## Unreleased\n\n- A sample change.\n\n## v0.2.0\n\n- An older one.\n";

// gh run list --commit <sha>: the runs $GH_RUNS (a JSON file: sha → runs) holds for it.
const GH = `#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] !== "run" || args[1] !== "list") { console.error("unexpected gh " + args.join(" ")); process.exit(1); }
const sha = args[args.indexOf("--commit") + 1];
const runs = JSON.parse(readFileSync(process.env.GH_RUNS, "utf8"))[sha] ?? [];
console.log(JSON.stringify(runs.map((r, i) => ({ databaseId: i + 1, headSha: sha, headBranch: "main",
  status: r.status ?? "completed", conclusion: r.conclusion ?? "success", createdAt: "2026-01-0" + (i + 1) + "T00:00:00Z",
  url: "https://example.test/run/" + (i + 1), workflowName: r.workflow ?? "CI", attempt: 1 }))));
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
const hook = (/** @type {string} */ verb, /** @type {string} */ version, extra = {}) => {
  writeFileSync(join(root, "runs.json"), JSON.stringify(runs));
  const r = spawnSync(process.execPath, [SCRIPT, verb, version], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      HOME: join(root, "home"),
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_SHIPS_DIR: join(root, "ships"),
      RISA_ASKS_DIR: join(root, "asks"),
      GH_RUNS: join(root, "runs.json"),
      ...extra,
    },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "release-ship-")));
  repo = join(root, "repo");
  origin = join(root, "origin.git");
  runs = {};
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "home"));
  writeFileSync(join(root, "bin", "gh"), GH);
  chmodSync(join(root, "bin", "gh"), 0o755);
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
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the helpers", () => {
  it("tells a pinned project to install the release before pinning it (RISA-1103)", () => {
    const dir = "/opt/risa";
    for (const text of [releaseReport("0.3.0", "0.2.5", dir), releaseMessage("0.3.0")]) {
      expect(text).not.toContain("\n");
      expect(text).not.toContain("install the tag");
      const read = text.indexOf("v0.3.0 in ");
      const install = text.indexOf("risa install 0.3.0");
      const pin = text.indexOf("set risaVersion to 0.3.0");
      expect(read).toBeGreaterThan(-1);
      expect(install).toBeGreaterThan(read);
      expect(pin).toBeGreaterThan(install);
    }
    expect(releaseReport("0.3.0", "0.2.5", dir)).toBe(
      "Risa v0.3.0 is out; this project pins 0.2.5 (risaVersion). To take it: read v0.3.0 in " +
        "/opt/risa/CHANGELOG.md, run risa install 0.3.0, then set risaVersion to 0.3.0 in the project config.",
    );
  });

  it("reads a config's store name without validating it (RISA-1111)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ship-name-"));
    const at = (/** @type {string} */ text) => {
      const path = join(dir, `${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(path, text);
      return path;
    };
    try {
      expect(rawStoreName(at(JSON.stringify({ name: "sample-a", risaVersion: 7 })))).toBe("sample-a");
      expect(
        rawStoreName(at(JSON.stringify({ name: "sample-a", inbox: { repo: "r", file: "sample-b.md" } }))),
      ).toBe("sample-b");
      expect(rawStoreName(at(JSON.stringify({ name: "sample-a", inbox: { repo: "r" } })))).toBe("sample-a");
      expect(rawStoreName(at("{ not json"))).toBeNull();
      expect(rawStoreName(at("[]"))).toBeNull();
      expect(rawStoreName(at(JSON.stringify({ risaVersion: "0.1.0" })))).toBeNull();
      expect(rawStoreName(at(JSON.stringify({ name: "a", inbox: { file: 3 } })))).toBeNull();
      expect(rawStoreName(null)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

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
      expect(out.join("")).toMatch(/cancelled: running it again as release-v0\.2\.8/);
    });

    it("refuses with the run's link on red", async () => {
      const f = fake("cancelled", 1);
      await expect(requireCi(sha, "0.2.8", f.deps)).rejects.toThrow(
        /run again on b{8} didn't pass \(exit 1\): https:\/\/example\.test\/run\/9/,
      );
    });

    it("needs no request on a success, and refuses a failure without one", async () => {
      const ok = fake("success", 0);
      await requireCi(sha, "0.2.8", ok.deps);
      const failed = fake("failure", 0);
      await expect(requireCi(sha, "0.2.8", failed.deps)).rejects.toThrow(/didn't pass on b{8} \(failure/);
      expect([...ok.requests, ...failed.requests]).toEqual([]);
      expect(out).toEqual([]);
    });

    describe("the rerun's tier (RISA-1158)", () => {
      it("asks for the only tier when the tier data has one", async () => {
        const f = fake("cancelled", 0, ["unit"]);
        await requireCi(sha, "0.2.8", f.deps);
        expect(f.requests).toEqual([expect.objectContaining({ tier: "unit" })]);
        expect(out.join("")).toMatch(/running it again as release-v0\.2\.8 \(tier unit\)/);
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
      await expect(requireCi("e".repeat(40), "0.2.8", f.deps)).rejects.toThrow(/no CI run on e{8}/);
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
    expect(why).toMatch(/## Unreleased is empty, but 1 feat\/fix commit came since v0\.2\.0/);
    expect(why).toMatch(/"fix\(ship\): a sample fix \(RISA-1\)"/);
    expect(why).toMatch(/fill ## Unreleased first/);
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
  it("passes a green tip above the highest tag and prints it", () => {
    const tip = git("rev-parse", "HEAD");
    green(tip);
    const r = hook("check", "0.2.1");
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toBe(`tip=${tip}\n`);
  });

  it("refuses a tagged version and one not above the highest tag", () => {
    green(git("rev-parse", "HEAD"));
    const tagged = hook("check", "0.2.0");
    expect(tagged.status).toBe(1);
    expect(tagged.err).toMatch(/v0\.2\.0 is already tagged on origin/);
    const below = hook("check", "0.1.9");
    expect(below.status).toBe(1);
    expect(below.err).toMatch(/0\.1\.9 isn't above v0\.2\.0, the highest tag on origin/);
  });

  it("refuses a failed, running or missing CI run, each saying why", () => {
    const tip = git("rev-parse", "HEAD");
    runs[tip] = [{ conclusion: "failure" }];
    expect(hook("check", "0.2.1")).toMatchObject({
      status: 1,
      err: expect.stringMatching(/CI didn't pass on .*failure/),
    });
    runs[tip] = [{ status: "in_progress", conclusion: "" }];
    expect(hook("check", "0.2.1")).toMatchObject({
      status: 1,
      err: expect.stringMatching(/still running.*try again/),
    });
    // Another workflow's run is not CI's.
    runs[tip] = [{ workflow: "Pages" }];
    expect(hook("check", "0.2.1")).toMatchObject({ status: 1, err: expect.stringMatching(/no CI run on/) });
  });

  it("passes an empty ## Unreleased over a fix since the tag, saying it will draft (RISA-1228, RISA-1800)", () => {
    const tip = commit(
      { "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n## v0.2.0\n" },
      "fix(tool): a sample fix",
    );
    git("push", "-q", "origin", "main");
    green(tip);
    const r = hook("check", "0.2.1");
    expect(r.status).toBe(0);
    expect(r.out).toBe(`changelog=will draft: 2 feat/fix commits since v0.2.0\ntip=${tip}\n`);
  });

  it("passes a green commit followed only by a backlog commit", () => {
    const base = git("rev-parse", "HEAD");
    green(base);
    commit({ "plans/backlog.md": "# Backlog\n\n- RISA-1: a new item\n" }, "docs(backlog): an item");
    git("push", "-q", "origin", "main");
    const r = hook("check", "0.2.1");
    expect(r.status).toBe(0);
    expect(r.out).toBe(`tip=${base}\n`);
  });

  it("takes RISA_SHIP_AT's first-parent commit though origin/main moved past it (RISA-1453)", () => {
    const at = git("rev-parse", "HEAD");
    green(at);
    const later = commit({ "src/a.mjs": "3\n" }, "feat: a later change");
    green(later);
    git("push", "-q", "origin", "main");
    const r = hook("check", "0.2.1", { RISA_SHIP_AT: at.slice(0, 10) });
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toBe(`tip=${at}\n`);
    expect(hook("check", "0.2.1").out).toBe(`tip=${later}\n`);
  });

  it("refuses a RISA_SHIP_AT off origin/main's first parents, or one only plans/ changes (RISA-1453)", () => {
    const tip = git("rev-parse", "HEAD");
    green(tip);
    git("checkout", "-qb", "side");
    const side = commit({ "src/a.mjs": "side\n" }, "feat: a side change");
    green(side);
    git("checkout", "-q", "main");
    const off = hook("check", "0.2.1", { RISA_SHIP_AT: side });
    expect(off.status).toBe(1);
    expect(off.err).toContain(`RISA_SHIP_AT=${side} isn't in origin/main's last`);
    expect(off.out).toBe("");
    const plans = commit(
      { "plans/backlog.md": "# Backlog\n\n- RISA-1: an item\n" },
      "docs(backlog): an item",
    );
    green(plans);
    git("push", "-q", "origin", "main");
    const only = hook("check", "0.2.1", { RISA_SHIP_AT: plans });
    expect(only.status).toBe(1);
    expect(only.err).toContain(`RISA_SHIP_AT=${plans} changes only plans/`);
    expect(hook("check", "0.2.1", { RISA_SHIP_AT: "--all" }).err).toMatch(/isn't a sha/);
  });
});

describe("ship: a release branch (RISA-1165)", () => {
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
      /CI didn't pass on the release commit \w{8} \(exit 1\): https:\/\/example\.test\/run\/7: nothing is tagged/,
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
    expect(out.join("")).toMatch(
      /release\/v0\.2\.1 is already on origin with the release commit \w{8}: reusing it/,
    );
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
      "v0.2.1 is tagged, but release/v0.2.1 didn't merge back into main (a conflict in package.json): " +
        "finish it on an up-to-date main with git pull --no-ff origin release/v0.2.1 && git push origin main",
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
      await expect(ship("0.2.1", ci.deps)).rejects.toThrow(
        "didn't merge back into main (a conflict in CHANGELOG.md)",
      );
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
    await expect(ship("0.2.1", fakeCi().deps)).rejects.toThrow(
      /didn't merge back into main \(origin refused the push: .*main is closed/,
    );
    const release = branchOn();
    expect(tagOn()).toBe(release);
    expect(bare("rev-parse", "main")).toBe(before);
    rmSync(hookFile);
    out = [];
    const ci = fakeCi();
    await ship("0.2.1", ci.deps);
    expect(ci.requests).toEqual([]);
    expect(out.join("")).toMatch(/v0\.2\.1 is already on origin\n[^]*merge=/);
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
    await expect(ship("0.2.1", fakeCi().deps)).rejects.toThrow(
      /release\/v0\.2\.1 is on origin at \w{8}, which isn't v0\.2\.1's release commit/,
    );
    expect(tagOn()).toBe("");
  });

  it("refuses a local tag left at another commit, naming both", async () => {
    green(git("rev-parse", "HEAD"));
    await expect(ship("0.2.1", fakeCi({ code: 1 }).deps)).rejects.toThrow(/nothing is tagged/);
    git("tag", "-a", "v0.2.1", "-m", "v0.2.1", "HEAD~1");
    await expect(ship("0.2.1", fakeCi().deps)).rejects.toThrow(
      `not the release commit ${branchOn().slice(0, 8)}`,
    );
    expect(tagOn()).toBe("");
  });

  it("refuses a tag on origin whose package.json has another version", async () => {
    git("tag", "-a", "v0.3.0", "-m", "v0.3.0");
    git("push", "-q", "origin", "v0.3.0");
    await expect(ship("0.3.0", fakeCi().deps)).rejects.toThrow(
      /v0\.3\.0 is on origin at \w+, whose package\.json says 0\.2\.0/,
    );
  });
});

describe("notify's link (RISA-1456)", () => {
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

  it("relinks a link to an older release and says so instead of the ask", () => {
    const { link, shipped } = setUp();
    const r = hook("notify", "0.2.1", { RISA_BIN_LINK: link, RISA_NO_LINK: "" });
    expect(steps(r.out)).toEqual([`step=relinked ${link}: v0.2.0 → v0.2.1`]);
    expect(r.out).not.toContain("ask the user");
    expect(readlinkSync(link)).toBe(shipped);
  });

  it("with --no-link keeps the ask and the link", () => {
    const { link, shipped } = setUp();
    const r = spawnSync(process.execPath, [SCRIPT, "notify", "0.2.1", "--no-link"], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: join(root, "home"),
        RISA_MACHINE_CONFIG: join(root, "machine.json"),
        RISA_BIN_LINK: link,
      },
    });
    expect(steps(r.stdout)).toEqual([
      `step=this machine still runs v0.2.0: ask the user to link v0.2.1: ln -sf ${dirname(dirname(shipped))}/bin/risa ${link}`,
    ]);
    expect(readlinkSync(link)).toBe(release("0.2.0"));
  });

  it("RISA_NO_LINK=1 (risa ship --no-link) keeps the ask too", () => {
    const { link } = setUp();
    const r = hook("notify", "0.2.1", { RISA_BIN_LINK: link, RISA_NO_LINK: "1" });
    expect(steps(r.out)).toEqual([expect.stringContaining("ask the user to link v0.2.1")]);
  });
});

describe("usage", () => {
  it("refuses usage it can't read", () => {
    expect(hook("deploy", "0.2.1").status).toBe(2);
    expect(hook("check", "next").status).toBe(2);
  });
});
