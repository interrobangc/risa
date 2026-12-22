// The commit and review checks of a wait (landing/wait-check.ts): the commit reader against a temp
// repo and bare origin, the review reader with stubs, and the module run as a wait runs it.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NO_REVIEW_CHECKS, OUT_CAP, WAIT_REF, commitMet, reviewMet, runner, seenBy } from "./wait-check.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const WAIT_CHECK = join(import.meta.dirname, "wait-check.ts");

describe("commitMet", () => {
  const sh = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  /** A clone of a bare origin with one commit, and a second clone that pushes to it. */
  const repos = () => {
    const root = testTempDir("watch-commit-");
    const origin = join(root, "origin.git");
    sh(root, ["init", "-q", "--bare", "-b", "main", origin]);
    const pusher = join(root, "pusher");
    sh(root, ["clone", "-q", origin, pusher]);
    for (const [k, v] of [
      ["user.email", "sample@example.test"],
      ["user.name", "Sample"],
    ])
      sh(pusher, ["config", k, v]);
    sh(pusher, ["checkout", "-q", "-b", "main"]);
    sh(pusher, ["commit", "-q", "--allow-empty", "-m", "chore: start"]);
    sh(pusher, ["push", "-q", "origin", "main"]);
    const repo = join(root, "repo");
    sh(root, ["clone", "-q", origin, repo]);
    /** Pushes a commit with SUBJECT (and BODY), returning its full SHA. */
    const push = (/** @type {string} */ subject, body = "") => {
      sh(pusher, ["commit", "-q", "--allow-empty", "-m", subject, ...(body ? ["-m", body] : [])]);
      sh(pusher, ["push", "-q", "origin", "main"]);
      return sh(pusher, ["rev-parse", "HEAD"]);
    };
    /** @type {string[][]} */ const calls = [];
    const git = (/** @type {string[]} */ args) => {
      calls.push(args);
      const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
      return { code: r.status, out: r.stdout };
    };
    return { repo, origin, push, git, calls, head: () => sh(repo, ["rev-parse", "HEAD"]) };
  };

  it("is met by a commit on origin's trunk whose subject holds the text, leaving origin/main and FETCH_HEAD alone", async () => {
    const r = repos();
    const since = r.head();
    const originMain = sh(r.repo, ["rev-parse", "origin/main"]);
    expect(await commitMet("RISA-150", { git: r.git, trunk: "main", since })).toBeNull();
    r.push("feat(sample): the widget (RISA-1500)");
    expect(await commitMet("RISA-150", { git: r.git, trunk: "main", since })).toBeNull();
    r.push("feat(sample): the gadget (RISA-150)");
    const met = await commitMet("RISA-150", { git: r.git, trunk: "main", since });
    expect(met).toMatch(/^[0-9a-f]{7,} feat\(sample\): the gadget \(RISA-150\)$/);
    expect(sh(r.repo, ["rev-parse", "origin/main"])).toBe(originMain);
    expect(existsSync(join(r.repo, ".git", "FETCH_HEAD"))).toBe(false);
    // an unmoved tip runs no fetch
    r.calls.length = 0;
    expect(await commitMet("RISA-150", { git: r.git, trunk: "main", since })).toBe(met);
    expect(r.calls.some((a) => a[0] === "fetch")).toBe(false);
    expect(sh(r.repo, ["rev-parse", WAIT_REF])).toBe(sh(r.origin, ["rev-parse", "main"]));
  });

  it("is not met by a word whose commit is already in since, and is by one pushed after", async () => {
    const r = repos();
    r.push("feat(sample): the gadget (RISA-150)");
    sh(r.repo, ["pull", "-q", "origin", "main"]);
    const since = r.head();
    expect(await commitMet("RISA-150", { git: r.git, trunk: "main", since })).toBeNull();
    r.push("feat(sample): the widget (RISA-150)");
    expect(await commitMet("RISA-150", { git: r.git, trunk: "main", since })).toMatch(
      /^[0-9a-f]{7,} feat\(sample\): the widget \(RISA-150\)$/,
    );
  });

  it("is met by a pushed commit's short or full SHA, any case, only after the push", async () => {
    const r = repos();
    const since = r.head();
    const full = r.push("feat(sample): the gadget");
    const met = await commitMet(full.slice(0, 8), { git: r.git, trunk: "main", since });
    expect(met).toBe(`${sh(r.repo, ["rev-parse", "--short", full])} feat(sample): the gadget`);
    expect(await commitMet(full, { git: r.git, trunk: "main", since })).toBe(met);
    expect(await commitMet(full.slice(0, 7).toUpperCase(), { git: r.git, trunk: "main", since })).toBe(met);
    expect(await commitMet("0".repeat(12), { git: r.git, trunk: "main", since })).toBeNull();
  });

  // RISA-2109: a SHA names one commit, so one already landed is met at the first check.
  it("is met by the SHA of a commit already on the trunk and in since, any case", async () => {
    const r = repos();
    const full = r.push("feat(sample): the gadget");
    sh(r.repo, ["pull", "-q", "origin", "main"]);
    const since = r.head();
    const expected = `${sh(r.repo, ["rev-parse", "--short", full])} feat(sample): the gadget`;
    expect(await commitMet(full.slice(0, 8), { git: r.git, trunk: "main", since })).toBe(expected);
    expect(await commitMet(full, { git: r.git, trunk: "main", since })).toBe(expected);
    expect(await commitMet(full.toUpperCase(), { git: r.git, trunk: "main", since })).toBe(expected);
    expect(await commitMet(full.slice(0, 7).toUpperCase(), { git: r.git, trunk: "main", since })).toBe(
      expected,
    );
  });

  it("is not met, and doesn't throw, by a SHA unpushed, naming no commit, or on another branch only", async () => {
    const r = repos();
    const since = r.head();
    const pusher = join(r.origin, "..", "pusher");
    sh(pusher, ["commit", "-q", "--allow-empty", "-m", "feat(sample): the gadget"]);
    const unpushed = sh(pusher, ["rev-parse", "HEAD"]);
    expect(await commitMet(unpushed.slice(0, 8), { git: r.git, trunk: "main", since })).toBeNull();
    expect(await commitMet(unpushed, { git: r.git, trunk: "main", since })).toBeNull();
    expect(await commitMet("deadbeef".repeat(5), { git: r.git, trunk: "main", since })).toBeNull();
    expect(await commitMet("0".repeat(12), { git: r.git, trunk: "main", since })).toBeNull();
    for (const [k, v] of [
      ["user.email", "sample@example.test"],
      ["user.name", "Sample"],
    ])
      sh(r.repo, ["config", k, v]);
    sh(r.repo, ["checkout", "-q", "-b", "side"]);
    sh(r.repo, ["commit", "-q", "--allow-empty", "-m", "feat(sample): the side one"]);
    const side = sh(r.repo, ["rev-parse", "HEAD"]);
    expect(await commitMet(side.slice(0, 8), { git: r.git, trunk: "main", since })).toBeNull();
    expect(await commitMet(side, { git: r.git, trunk: "main", since: side })).toBeNull();
    sh(pusher, ["push", "-q", "origin", "main"]);
    expect(await commitMet(unpushed, { git: r.git, trunk: "main", since })).toMatch(
      /^[0-9a-f]{7,} feat\(sample\): the gadget$/,
    );
  });

  it("is met by a whole word in the body, not by a longer word there, naming only the subject", async () => {
    const r = repos();
    const since = r.head();
    r.push(
      "fix(sample): the dispatch commands",
      "Merge of hotfix-contexts-dispatch-commands-2.\n\nMore lines\nhere.",
    );
    expect(
      await commitMet("hotfix-contexts-dispatch-commands", { git: r.git, trunk: "main", since }),
    ).toBeNull();
    r.push(
      "fix(sample): the contexts dispatch",
      "A first line.\nFrom hotfix-contexts-dispatch-commands\n\nRefs: RISA-9",
    );
    expect(
      await commitMet("hotfix-contexts-dispatch-commands", { git: r.git, trunk: "main", since }),
    ).toMatch(/^[0-9a-f]{7,} fix\(sample\): the contexts dispatch$/);
  });

  // RISA-3663: a boundary only at an end of the text that is a letter, digit or `-`.
  it("is met by a text that starts or ends in punctuation, a word end still needing its boundary", async () => {
    const r = repos();
    const since = r.head();
    const met = (/** @type {string} */ text) => commitMet(text, { git: r.git, trunk: "main", since });
    r.push("feat(prefixes-perf): a wave (RISA-1500)");
    expect(await met("fixes-perf)")).toBeNull();
    expect(await met("RISA-150")).toBeNull();
    r.push("feat(fixes-perf): wave 61");
    const wave = /^[0-9a-f]{7,} feat\(fixes-perf\): wave 61$/;
    expect(await met("(fixes-perf)")).toMatch(wave);
    expect(await met("feat(")).toMatch(wave);
    expect(await met("fixes-perf)")).toMatch(wave);
  });

  it("is met by a subject word with a multi-line body, the result the subject alone", async () => {
    const r = repos();
    const since = r.head();
    r.push("feat(sample): the gadget (RISA-150)", "Line one\nline two\n\nRISA-999 trailer");
    expect(await commitMet("RISA-150", { git: r.git, trunk: "main", since })).toMatch(
      /^[0-9a-f]{7,} feat\(sample\): the gadget \(RISA-150\)$/,
    );
  });

  it("finds the newest commit through the real runner when the whole log runs past its cap", async () => {
    const r = repos();
    const since = r.head();
    const pusher = join(r.origin, "..", "pusher");
    const filler = "x".repeat(3_000);
    for (let n = 0; n < 40; n++)
      sh(pusher, ["commit", "-q", "--allow-empty", "-m", `chore(sample): filler ${n}`, "-m", filler]);
    sh(pusher, [
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "feat(sample): the gadget",
      "-m",
      "From hotfix-sample-gadget",
    ]);
    // one commit whose body alone is past the cap: read without it, by its subject
    sh(pusher, [
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "chore(sample): the huge one",
      "-m",
      "y".repeat(OUT_CAP + 10),
    ]);
    sh(pusher, ["push", "-q", "origin", "main"]);
    const full = sh(pusher, ["rev-parse", "HEAD~1"]);
    const all = sh(pusher, ["log", "--format=%H%x1f%h%x1f%s%x1f%b%x1e"]);
    expect(all.length).toBeGreaterThan(OUT_CAP * 2);
    const git = (/** @type {string[]} */ args) => runner("git", args, r.repo);
    const gadget = /^[0-9a-f]{7,} feat\(sample\): the gadget$/;
    expect(await commitMet(full.slice(0, 8), { git, trunk: "main", since })).toMatch(gadget);
    expect(await commitMet("hotfix-sample-gadget", { git, trunk: "main", since })).toMatch(gadget);
    expect(await commitMet("huge", { git, trunk: "main", since })).toMatch(/ chore\(sample\): the huge one$/);
    expect(await commitMet("filler", { git, trunk: "main", since })).toMatch(/ filler 39$/);
    expect(await commitMet("absent-word", { git, trunk: "main", since })).toBeNull();
  });

  it("runs as a wait's check: the result and exit 0 once met, else exit 1 and no output", () => {
    const r = repos();
    const since = r.head();
    // The fixture project's config, its trunk this repo's.
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const file = join(r.repo, "..", "risa.json");
    const branches = { ...config.branches, trunk: "main", protected: ["dev"] };
    writeFileSync(file, JSON.stringify({ ...config, branches }));
    const env = { ...process.env, RISA_CONFIG: file };
    const check = (/** @type {string} */ text) => {
      const run = runGroup("node", [WAIT_CHECK, "commit", text, since], {
        cwd: r.repo,
        env,
        encoding: "utf8",
      });
      return { status: run.status, out: run.stdout, err: run.stderr };
    };
    r.push("feat(sample): the gadget (RISA-150)");
    expect(check("RISA-150")).toEqual({
      err: "",
      status: 0,
      out: expect.stringMatching(/^[0-9a-f]{7,} feat\(sample\): the gadget \(RISA-150\)\n$/),
    });
    expect(check("RISA-15")).toEqual({ status: 1, out: "", err: "" });
  });

  it("is not met, and doesn't throw, when the fetch fails", async () => {
    const r = repos();
    const since = r.head();
    r.push("feat(sample): the gadget (RISA-150)");
    const git = (/** @type {string[]} */ args) =>
      args[0] === "fetch" ? { code: 128, out: "" } : r.git(args);
    expect(await commitMet("RISA-150", { git, trunk: "main", since })).toBeNull();
  });
});

describe("reviewMet", () => {
  const stub = (/** @type {number} */ code, /** @type {string} */ out) => () => ({ code, out });

  it("is met on clean, findings, out of credits, no open PR and too long; not on waiting or a gh error", async () => {
    expect(await reviewMet("sample", stub(2, "codex: reviewing abc1234"), {})).toBeNull();
    expect(await reviewMet("sample", stub(0, "PR #3\ncodex: clean on abc1234"), {})).toMatch(/^clean/);
    expect(await reviewMet("sample", stub(1, "codex: 2 open findings on abc1234"), {})).toMatch(/^findings/);
    expect(await reviewMet("sample", stub(4, "codex: out of credits"), {})).toMatch(/^out of credits/);
    expect(await reviewMet("sample", stub(3, "no open PR from prd/sample into main"), {})).toMatch(
      /^no open PR/,
    );
    expect(
      await reviewMet(
        "sample",
        stub(3, "codex: not clean on abc1234: the review is too long to read whole"),
        {},
      ),
    ).toMatch(/^too long/);
    expect(
      await reviewMet("sample", stub(3, "gh couldn't list prd/sample's PRs (gh auth status?)"), {}),
    ).toBeNull();
  });

  const counts = async (
    /** @type {(n: number) => string} */ lineAt,
    /** @type {number} */ checks,
    seen = {},
  ) => {
    /** @type {(string | null)[]} */ const out = [];
    for (let n = 1; n <= checks; n++)
      out.push(await reviewMet("sample", stub(2, `PR #3\n${lineAt(n)}`), seen));
    return out;
  };

  for (const line of [
    "codex: stale (last reviewed abc1234, head def5678): ask again with --again",
    "codex: waiting for a review of def5678",
  ])
    it(`ends with no review coming on the ${NO_REVIEW_CHECKS}th "${line.slice(0, 20)}…" in a row`, async () => {
      const out = await counts(() => line, NO_REVIEW_CHECKS);
      expect(out.slice(0, NO_REVIEW_CHECKS - 1).every((r) => r === null)).toBe(true);
      const last = out.at(-1) ?? "";
      expect(last).toMatch(/^no review coming/);
      expect(last).toContain(line);
      expect(last).toContain("risa review sample --again");
    });

  it("starts the count again on a review under way, another head, or a fresh seen", async () => {
    const stale = "codex: waiting for a review of def5678";
    const reviewing = await counts(
      (n) => (n === 5 ? "codex: reviewing def5678" : stale),
      NO_REVIEW_CHECKS + 5,
    );
    expect(reviewing.slice(0, -1).every((r) => r === null)).toBe(true);
    expect(reviewing.at(-1)).toMatch(/^no review coming/);
    const head = await counts(
      (n) => (n === 5 ? "codex: waiting for a review of 9999999" : stale),
      NO_REVIEW_CHECKS + 5,
    );
    expect(head.slice(0, -1).every((r) => r === null)).toBe(true);
    expect(head.at(-1)).toMatch(/^no review coming/);
    const seen = {};
    await counts(() => stale, NO_REVIEW_CHECKS - 1, seen);
    expect(await counts(() => stale, 1, {})).toEqual([null]);
    expect(await counts(() => stale, 1, seen)).toEqual([expect.stringMatching(/^no review coming/)]);
  });
});

describe("seenBy: a count kept from one check to the next", () => {
  const stale = () => ({ code: 2, out: "codex: waiting for a review of def5678" });

  it("ends the review wait on the last check of one run, and starts again for another run", async () => {
    const file = join(testTempDir("watch-seen-"), "w1.d", "review.json");
    const check = (/** @type {number} */ run) =>
      seenBy(file, run, (seen) => reviewMet("sample", stale, seen));
    for (let n = 1; n < NO_REVIEW_CHECKS; n++) expect(await check(1)).toBeNull();
    expect(await check(2)).toBeNull();
    for (let n = 1; n < NO_REVIEW_CHECKS; n++) expect(await check(1)).toBeNull();
    expect(await check(1)).toMatch(/^no review coming/);
  });

  it("says so when what was kept can't be read, and not on the first check", async () => {
    const file = join(testTempDir("watch-seen-"), "review.json");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const look = () => seenBy(file, 1, (seen) => reviewMet("sample", stale, seen));
    await look();
    expect(said).not.toHaveBeenCalled();
    writeFileSync(file, '{"run":1,"se');
    expect(await look()).toBeNull();
    expect(said).toHaveBeenCalledWith(expect.stringMatching(/^couldn't read what the last checks saw: /));
    said.mockRestore();
  });
});
