// A resumed ship over a release branch already on origin (release/ship.ts, RISA-2565):
// a release commit CI failed is rebuilt from a main that moved past its base, refused
// with main unmoved, and reused once green. A throwaway repo with a bare origin; CI is
// faked through ship's deps.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runGroup, testTempDir } from "../loops/test-support/test-temp.mjs";
import { freshHub } from "../loops/test-support/test-hub.ts";
import { replace, sit } from "../loops/test-support/test-seats.ts";
import { ship } from "./ship.ts";

const PKG = (/** @type {string} */ v) =>
  `{\n  "name": "sample-tool",\n  "version": "${v}",\n  "private": true\n}\n`;
const CHANGELOG = "# Changelog\n\n## Unreleased\n\n- A sample change.\n\n## v0.2.0\n\n- An older one.\n";
const BRANCH = "refs/heads/release/v0.2.1";
const URL = "https://example.test/run/41";

let repo = "",
  origin = "";
/** sha → its CI runs' conclusions. @type {Record<string, string[]>} */
let runs = {};
/** @type {string[]} */
let out = [];
/** @type {any} */
let write;

/** git ARGS in DIR through runGroup: its stdout, trimmed; a failure throws. */
const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => {
  const r = runGroup("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    limit: 30,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: exit ${r.status}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const git = (/** @type {string[]} */ ...a) => gitIn(repo, ...a);
const bare = (/** @type {string[]} */ ...a) => gitIn(origin, ...a);
/** A commit of FILES on main, pushed: its sha. */
const pushMain = (/** @type {Record<string, string>} */ files, /** @type {string} */ msg) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git("add", "-A");
  git("commit", "-qm", msg);
  git("push", "-q", "origin", "main");
  return git("rev-parse", "HEAD");
};
const branchOn = () => bare("for-each-ref", "--format=%(objectname)", BRANCH);
const tagOn = () => bare("for-each-ref", "--format=%(*objectname)", "refs/tags/v0.2.1");

/** Fake CI: listRuns reads `runs`; requestRun records the sha and returns CODE, green on 0. */
const fakeCi = (code = 0) => {
  /** @type {string[]} */
  const requests = [];
  const deps = /** @type {any} */ ({
    cwd: () => repo,
    io: () => ({ log: () => {} }),
    tiers: () => ["unit", "full"],
    listRuns: (/** @type {any} */ _io, /** @type {string[]} */ args) => {
      const sha = args[args.indexOf("--commit") + 1];
      return (runs[sha] ?? []).map((conclusion, i) => ({
        databaseId: i + 1,
        headSha: sha,
        status: "completed",
        conclusion,
        createdAt: String(i + 1),
        url: URL,
      }));
    },
    requestRun: async (/** @type {any} */ request) => {
      requests.push(request.sha);
      if (!code) runs[request.sha] = ["success"];
      return code;
    },
  });
  return { deps, requests };
};

/** Ships 0.2.1 with CI red on the release commit: the failed release commit, left on origin. */
const failedRelease = async () => {
  await expect(ship("0.2.1", fakeCi(1).deps)).rejects.toThrow(/nothing is tagged/);
  const failed = branchOn();
  runs[failed] = ["failure"];
  out = [];
  return failed;
};

beforeEach(() => {
  const root = testTempDir("ship-resume-");
  repo = join(root, "repo");
  origin = join(root, "origin.git");
  runs = {};
  gitIn(root, "init", "-q", "--bare", "-b", "main", origin);
  gitIn(root, "init", "-q", "-b", "main", repo);
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "core.hooksPath", "/dev/null");
  git("remote", "add", "origin", origin);
  pushMain(
    { "package.json": PKG("0.2.0"), "CHANGELOG.md": CHANGELOG, "a.mjs": "1\n" },
    "chore(release): v0.2.0",
  );
  git("tag", "-a", "v0.2.0", "-m", "v0.2.0");
  runs[pushMain({ "a.mjs": "2\n" }, "feat: a change")] = ["success"];
  git("push", "-q", "origin", "v0.2.0");
  out = [];
  write = process.stdout.write;
  process.stdout.write = /** @type {any} */ ((/** @type {string} */ s) => out.push(s));
});
afterEach(() => {
  process.stdout.write = write;
});

describe("ship over a release commit CI failed (RISA-2565)", () => {
  it("drops it and builds the release again on main's newer tip", async () => {
    const failed = await failedRelease();
    const fix = pushMain({ "a.mjs": "3\n" }, "fix: the failing test");
    runs[fix] = ["success"];
    const ci = fakeCi();
    await ship("0.2.1", ci.deps);
    const release = branchOn();
    expect(release).not.toBe(failed);
    expect(bare("log", "-1", "--format=%s%n%P", release)).toBe(`chore(release): v0.2.1\n${fix}`);
    expect(ci.requests).toEqual([release]);
    expect(tagOn()).toBe(release);
    expect(out.join("")).toContain(failed.slice(0, 8));
  });

  it("rebuilds on main's tip on a plain resume, RISA_SHIP_AT pinned to check's old tip", async () => {
    const failed = await failedRelease();
    const fix = pushMain({ "a.mjs": "3\n" }, "fix: the failing test");
    runs[fix] = ["success"];
    const ci = fakeCi();
    const was = process.env.RISA_SHIP_AT;
    process.env.RISA_SHIP_AT = git("rev-parse", `${failed}^`);
    try {
      await ship("0.2.1", ci.deps);
    } finally {
      if (was === undefined) delete process.env.RISA_SHIP_AT;
      else process.env.RISA_SHIP_AT = was;
    }
    const release = branchOn();
    expect(release).not.toBe(failed);
    expect(bare("log", "-1", "--format=%P", release)).toBe(fix);
    expect(ci.requests).toEqual([release]);
    expect(tagOn()).toBe(release);
  });

  it("refuses with main unmoved past it, naming the run, then reuses it once green", async () => {
    const failed = await failedRelease();
    pushMain({ "plans/backlog.md": "# Backlog\n" }, "docs(backlog): an item");
    const ci = fakeCi();
    await expect(ship("0.2.1", ci.deps)).rejects.toThrow(
      new RegExp(`${failed.slice(0, 8)}.*${URL}.*land a fix`),
    );
    expect(ci.requests).toEqual([]);
    expect(branchOn()).toBe(failed);
    expect(tagOn()).toBe("");

    runs[failed] = ["failure", "success"];
    await ship("0.2.1", ci.deps);
    expect(out.join("")).toMatch(/already on origin with the release commit \w{8}: reusing it/);
    expect(tagOn()).toBe(failed);
    expect(ci.requests).toEqual([]);
  });
});

it("pushes no tag for a session replaced while its release commit's CI ran (RISA-6352)", async () => {
  const hub = await freshHub(join(testTempDir("ship-seat-"), "hub"));
  for (const [name, value] of Object.entries({
    RISA_HUB_URL: hub.url,
    RISA_SEAT_LAUNCH: "g1",
    RISA_SESSION_NAME: "coordinator",
  }))
    vi.stubEnv(name, value);
  try {
    await sit(hub.url, { role: "coordinator", machine: "galley", launch: "g1" });
    const ci = fakeCi();
    const { requestRun } = ci.deps;
    ci.deps.requestRun = async (/** @type {any} */ request) => {
      await replace(hub.url, { role: "coordinator", machine: "pantry", launch: "p1" });
      return requestRun(request);
    };
    await expect(ship("0.2.1", ci.deps)).rejects.toThrow(/was taken over/);
    expect(branchOn()).not.toBe("");
    expect(tagOn()).toBe("");
    expect(git("tag", "--list", "v0.2.1")).toBe("");
  } finally {
    vi.unstubAllEnvs();
    await hub.drop();
  }
});
