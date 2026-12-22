// Codex's verdict, from PR states captured from real Codex reviews on GitHub
// (codex-review.fixtures/, cut down to what the verdict reads; the human's
// login replaced): waiting is PR #4 (no Codex activity); the rest are the
// throwaway PR #7, in order: running (Codex reviewing the first push), findings
// (two P2 threads, plus a human comment), declined (one replied to and
// resolved), outdated (the fix pushed and reviewed clean, but Codex left its
// fixed thread open; its clean state on the head clears it), clean (every
// thread resolved, asked again) and stale (one more push, before Codex
// started on it). out-of-credits is PR #48 (dev into
// staging): Codex reviewed one head, then answered later pushes with its usage
// limit comment and marked its summary "failed"; no-environment is the same PR
// with Codex's "create an environment for this repo" comment instead. too-long is clean with its
// threads' page saying there's another (built by hand). The carry rule runs against a
// throwaway repository, with PR states built by hand in the same shape.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CI_LIST_KEYS } from "../config/config.ts";
import { MAP_PATH } from "../context-map.ts";
import { PAIRS_PATH } from "../checks/context-report.ts";
import { codeGo } from "./land-skeptic.ts";
import { recordVerdict } from "../asks/skeptics.ts";
import {
  CONTEXT_MAP,
  CONTEXT_PAIRS,
  carried,
  ciListPaths,
  carryRefusal,
  carryReport,
  isCodex,
  noEnvironmentAt,
  outOfCreditsAt,
  verdict,
  verdictFields,
  verdictLine,
  verdictText,
  withTestTimes,
} from "./codex-review.ts";
import { applyInMerge } from "./sync-changelog.ts";
import { tempDir, testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./codex-review.ts", import.meta.url).pathname;
const path = (name) => new URL(`../codex-review.fixtures/${name}.json`, import.meta.url).pathname;
const fixture = (name) => JSON.parse(readFileSync(path(name), "utf8"));

const FIXTURES = readdirSync(new URL("../codex-review.fixtures/", import.meta.url))
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.slice(0, -".json".length));

const FIRST = "b131ab720eb31e4ef73c65ccd8e0862246f7cd5d";
const FIXED = "27837955ea07d283b98e0cc3828f12e8fc4b27f5";
const LAST = "70d3d0ffadca00c124b6c4c40b8411ff3535d2ab";
const LAST_ITEMS = {
  path: "scripts/codex-fixture-scratch.mjs",
  line: 5,
  priority: "P2",
  body: "Slice from the end when selecting the last items",
  url: "https://github.com/example/project/pull/7#discussion_r4650487588",
  threadId: "PRRT_kwDOVx-WLM66Riu3",
  outdated: false,
};
const AVERAGE = {
  path: "scripts/codex-fixture-scratch.mjs",
  line: 12,
  priority: "P2",
  body: "Stop summing before reaching the array length",
  url: "https://github.com/example/project/pull/7#discussion_r4650487594",
  threadId: "PRRT_kwDOVx-WLM66Riu7",
  outdated: false,
};

describe("codex-review verdict", () => {
  it("is waiting when Codex hasn't touched the PR", () => {
    const v = verdict(fixture("waiting"));
    expect(v).toMatchObject({ state: "waiting", findings: [], reviewedSha: null, reviewingSha: null });
    expect(verdictLine(v)).toBe("codex: waiting for a review of 8aa1e3c");
  });

  it("is waiting while a review runs, and names the commit it's on", () => {
    const v = verdict(fixture("running"));
    expect(v).toMatchObject({ state: "waiting", headSha: FIRST, reviewingSha: FIRST, reviewedSha: null });
    expect(verdictLine(v)).toBe("codex: reviewing b131ab7");
  });

  it("lists findings with path, line, priority, title, link and thread id", () => {
    const v = verdict(fixture("findings"));
    expect(v).toMatchObject({ state: "findings", headSha: FIRST, reviewedSha: FIRST, number: 7 });
    expect(v.findings).toEqual([LAST_ITEMS, AVERAGE]);
    expect(verdictText(v)).toContain(
      "  P2 scripts/codex-fixture-scratch.mjs:12  Stop summing before reaching the array length",
    );
  });

  it("ignores a human's comment", () => {
    const pr = fixture("findings");
    expect(pr.comments.nodes.some((c) => c.author.login === "a-human")).toBe(true);
    expect(verdict(pr).findings.map((f) => f.threadId)).toEqual([LAST_ITEMS.threadId, AVERAGE.threadId]);
  });

  it("drops a declined finding once it's replied to and resolved", () => {
    const pr = fixture("declined");
    const thread = pr.reviewThreads.nodes.find((t) => t.id === LAST_ITEMS.threadId);
    expect(thread).toMatchObject({ isResolved: true });
    expect(thread.comments.nodes.map((c) => c.author.login)).toEqual(["chatgpt-codex-connector", "a-human"]);
    expect(verdict(pr)).toMatchObject({ state: "findings", findings: [AVERAGE] });
  });

  it("drops a fixed finding Codex left open (outdated) once its state on the head is clean", () => {
    const pr = fixture("outdated");
    expect(pr.reviewThreads.nodes.find((t) => t.id === AVERAGE.threadId)).toMatchObject({
      isResolved: false,
      isOutdated: true,
    });
    expect(verdict(pr)).toMatchObject({ state: "clean", findings: [], headSha: FIXED, reviewedSha: FIXED });
  });

  it("still blocks on an outdated finding while Codex's state on the head has unresolved findings", () => {
    const pr = fixture("outdated");
    const summary = pr.comments.nodes.find((c) => c.author.login === "chatgpt-codex-connector");
    summary.body = summary.body.replace(
      '"has_unresolved_findings":false,"status"',
      '"has_unresolved_findings":true,"status"',
    );
    const v = verdict(pr);
    expect(v).toMatchObject({ state: "findings", headSha: FIXED, reviewedSha: FIXED });
    expect(v.findings).toEqual([{ ...AVERAGE, line: 12, outdated: true }]);
    expect(verdictText(v)).toContain("(outdated)");
  });

  it("still blocks on an open thread that isn't outdated, whatever the head's state says", () => {
    const pr = fixture("outdated");
    pr.reviewThreads.nodes.find((t) => t.id === AVERAGE.threadId).isOutdated = false;
    expect(verdict(pr)).toMatchObject({ state: "findings", findings: [{ ...AVERAGE, line: 12 }] });
  });

  it("is clean when Codex reviewed the head and every thread of its own is resolved", () => {
    const v = verdict(fixture("clean"));
    expect(v).toMatchObject({ state: "clean", findings: [], headSha: FIXED, reviewedSha: FIXED });
    expect(verdictLine(v)).toBe("codex: clean on 2783795");
  });

  it("isn't clean when the threads have another page (too long to read whole)", () => {
    const v = verdict(fixture("too-long"));
    expect(v).toMatchObject({
      state: "too-long",
      findings: [],
      headSha: FIXED,
      unread: "more than one page of review threads",
    });
    expect(verdictLine(v)).toBe(
      "codex: not clean on 2783795: the review is too long to read whole (more than one page of review threads); read the PR on GitHub, then land with --no-review",
    );
  });

  it("isn't clean when a thread's comments have another page", () => {
    const pr = fixture("too-long");
    pr.reviewThreads.pageInfo.hasNextPage = false;
    pr.reviewThreads.nodes[1].comments.pageInfo.hasNextPage = true;
    expect(verdict(pr)).toMatchObject({
      state: "too-long",
      unread: "1 review thread with more than one page of comments",
    });
  });

  it("is clean as before when every page is read", () => {
    const pr = fixture("too-long");
    pr.reviewThreads.pageInfo.hasNextPage = false;
    expect(verdict(pr)).toMatchObject({ state: "clean", findings: [], headSha: FIXED });
    expect(verdict(pr).unread).toBeUndefined();
  });

  it("keeps findings as findings when the threads have another page", () => {
    const pr = fixture("findings");
    pr.reviewThreads.pageInfo = { hasNextPage: true };
    expect(verdict(pr).state).toBe("findings");
  });

  it("is stale when the last review is of an older head, whatever 👍 is on the PR", () => {
    const pr = fixture("stale");
    expect(pr.reactions.nodes.map((r) => r.content)).toContain("THUMBS_UP");
    const v = verdict(pr);
    expect(v).toMatchObject({ state: "stale", findings: [], headSha: LAST, reviewedSha: FIXED });
    expect(verdictLine(v)).toBe(
      "codex: stale (last reviewed 2783795, head 70d3d0f): review --wait asks again itself (or --again)",
    );
  });

  it("is out of credits when Codex's usage-limit comment is its latest word, keeping old findings", () => {
    const v = verdict(fixture("out-of-credits"));
    expect(v).toMatchObject({
      state: "out-of-credits",
      headSha: "7a205be1d73d85e099e8a70b3e80b03f1372cde5",
      reviewedSha: "69e9c6e268a0a3214d48d32ef6f5c9ada803e2ae",
      reviewingSha: null,
      outOfCreditsAt: "2026-11-22T05:04:50Z",
    });
    expect(v.findings.map((f) => f.priority)).toEqual(["P2", "P2"]);
    // RISA-2450: the line says how to get the code skeptic's go --no-review needs.
    const line = verdictLine(v);
    expect(line).toContain("codex: out of credits, no review of 7a205be is coming (last reviewed 69e9c6e)");
    expect(line).toContain("prompt skeptic code");
    expect(line).toContain("skeptic record --kind code");
    expect(line).toContain("--no-review");
    expect(line).toContain("--again");
    expect(line).not.toMatch(/needs? a land skeptic|land skeptic's go/);
  });

  // RISA-1580: Codex's 👀 on a push or an `@codex review` comes before its limit
  // comment; land read waiting there and asked for a skeptic.
  it("stays out of credits after a newer 👀 from Codex or a request on the same head", () => {
    const pr = fixture("out-of-credits");
    pr.reactions.nodes.push({
      content: "EYES",
      createdAt: "2026-11-22T06:00:00Z",
      user: { login: "chatgpt-codex-connector[bot]" },
    });
    pr.comments.nodes.push({
      author: { login: "a-human" },
      body: "@codex review",
      createdAt: "2026-11-22T05:59:59Z",
      updatedAt: "2026-11-22T05:59:59Z",
    });
    expect(outOfCreditsAt(pr)).toBe("2026-11-22T05:04:50Z");
    expect(verdict(pr)).toMatchObject({
      state: "out-of-credits",
      headSha: "7a205be1d73d85e099e8a70b3e80b03f1372cde5",
    });
  });

  it("isn't out of credits once Codex is back at work after its limit comment", () => {
    const pr = fixture("out-of-credits");
    const summary = pr.comments.nodes.find((c) => c.body.includes("codex-review-state:v1"));
    summary.body = summary.body.replace('"status":"failed"', '"status":"running"');
    summary.updatedAt = "2026-11-22T06:00:00Z";
    expect(outOfCreditsAt(pr)).toBeNull();
    expect(verdict(pr).state).toBe("waiting");
  });

  it("isn't out of credits when Codex reviewed the head", () => {
    const pr = fixture("clean");
    pr.comments.nodes.unshift({
      author: { login: "chatgpt-codex-connector" },
      body: "You have reached your Codex usage limits for code reviews.",
      createdAt: "2026-11-21T03:00:00Z",
    });
    expect(verdict(pr).state).toBe("clean");
  });

  // RISA-2279: Codex's "create an environment" comment starts no review; --wait polled it out.
  it("is no-environment when Codex's environment comment is its latest word, until it is back at work", () => {
    const pr = fixture("no-environment");
    pr.reactions.nodes.push({
      content: "EYES",
      createdAt: "2026-11-22T06:00:00Z",
      user: { login: "chatgpt-codex-connector[bot]" },
    });
    const v = verdict(pr);
    expect(v).toMatchObject({
      state: "no-environment",
      headSha: "7a205be1d73d85e099e8a70b3e80b03f1372cde5",
      noEnvironmentAt: "2026-11-22T05:04:50Z",
    });
    expect(v.findings.map((f) => f.priority)).toEqual(["P2", "P2"]);
    expect(outOfCreditsAt(pr)).toBeNull();
    // RISA-2450: as out of credits, the line names how to get the code skeptic's go.
    const line = verdictLine(v);
    expect(line).toContain("prompt skeptic code");
    expect(line).toContain("skeptic record --kind code");
    expect(line).toContain("--again");
    expect(line).not.toMatch(/needs? a land skeptic|land skeptic's go/);

    const back = fixture("no-environment");
    const summary = back.comments.nodes.find((c) => c.body.includes("codex-review-state:v1"));
    summary.body = summary.body.replace('"status":"failed"', '"status":"running"');
    summary.updatedAt = "2026-11-22T06:00:00Z";
    expect(noEnvironmentAt(back)).toBeNull();
    expect(verdict(back).state).toBe("waiting");

    const reviewed = fixture("clean");
    reviewed.comments.nodes.unshift({
      author: { login: "chatgpt-codex-connector" },
      body: "To use Codex here, create an environment for this repo.",
      createdAt: "2026-11-21T03:00:00Z",
    });
    expect(verdict(reviewed).state).toBe("clean");
  });

  // RISA-2072: a clean head asked again isn't clean until Codex answers the ask.
  it("is waiting on a clean head asked again after Codex's last word; an older ask changes nothing", () => {
    const pr = fixture("clean");
    expect(verdict(pr).state).toBe("clean");
    const ask = (createdAt) => ({
      author: { login: "a-human" },
      body: "@codex review",
      createdAt,
      updatedAt: createdAt,
    });
    pr.comments.nodes.push(ask("2026-11-21T05:00:00Z"));
    expect(verdict(pr)).toMatchObject({ state: "waiting", headSha: FIXED, reviewingSha: FIXED });
    pr.comments.nodes.pop();
    pr.comments.nodes.push(ask("2026-11-21T04:00:00Z"));
    expect(verdict(pr).state).toBe("clean");
  });

  // RISA-4209: Codex left its 👀 on after its clean verdict, and --wait polled until its timeout.
  it("is clean when Codex's 👀 is older than its verdict on the head, waiting when newer or undated", () => {
    const eyed = (name, createdAt) => {
      const pr = fixture(name);
      pr.reactions.nodes.push({
        content: "EYES",
        createdAt,
        user: { login: "chatgpt-codex-connector[bot]" },
      });
      return verdict(pr);
    };
    expect(eyed("clean", "2026-11-21T04:21:37Z")).toMatchObject({ state: "clean", reviewingSha: null });
    expect(eyed("clean", "2026-11-21T04:30:00Z")).toMatchObject({ state: "waiting", reviewingSha: FIXED });
    expect(eyed("clean", undefined).state).toBe("waiting");
    // The verdict (and its 👍) is newer than the 👀, but on the commit before the head.
    expect(eyed("stale", "2026-11-21T04:21:37Z")).toMatchObject({ state: "waiting", reviewedSha: FIXED });
  });

  // RISA-4718: Codex posted its receipt, and its summary said "running" for an hour.
  it("takes a receipt newer than a summary stuck at running for the verdict on the commit it names", () => {
    const stuck = (head, receiptAt, named = FIXED) => {
      const pr = fixture("clean");
      pr.headRefOid = head;
      const own = pr.comments.nodes.filter((c) => c.author.login === "chatgpt-codex-connector");
      const summary = own.find((c) => c.body.includes("codex-review-state"));
      summary.body = `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${FIXED}","status":"running"}} -->`;
      summary.updatedAt = "2026-11-21T05:00:00Z";
      const receipt = own.find((c) => c.body.includes("codex-review-receipt"));
      receipt.createdAt = receipt.updatedAt = receiptAt;
      receipt.body = `<!-- codex-review-receipt:v1 -->\n\n**Reviewed commit:** \`${named.slice(0, 10)}\``;
      const eyes = { content: "EYES", createdAt: "2026-11-21T04:59:00Z" };
      pr.reactions.nodes.push({ ...eyes, user: { login: "chatgpt-codex-connector[bot]" } });
      return pr;
    };
    expect(verdict(stuck(FIXED, "2026-11-21T05:01:00Z"))).toMatchObject({
      state: "clean",
      reviewedSha: FIXED,
    });
    expect(verdict(stuck(FIXED, "2026-11-21T04:58:00Z")).state).toBe("waiting");
    expect(verdict(stuck(FIXED, "2026-11-21T05:01:00Z", LAST)).state).toBe("waiting");
    const pushed = stuck(LAST, "2026-11-21T05:01:00Z");
    pushed.reactions.nodes = [];
    expect(verdict(pushed)).toMatchObject({ state: "stale", reviewedSha: FIXED });
    const open = stuck(FIXED, "2026-11-21T05:01:00Z");
    open.reviewThreads = fixture("findings").reviewThreads;
    expect(verdict(open).state).toBe("findings");
    // A review with findings has its receipt in the PR review, not in a comment.
    const found = fixture("findings");
    const at = "2026-11-21T05:00:00Z";
    const summary = found.comments.nodes.find((c) => c.body.includes("codex-review-state"));
    summary.body = `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${FIRST}","status":"running"}} -->`;
    summary.updatedAt = at;
    found.reactions.nodes = [];
    expect(verdict(found).state).toBe("waiting");
    found.reviews.nodes[0].submittedAt = "2026-11-21T05:01:00Z";
    expect(verdict(found)).toMatchObject({ state: "findings", reviewedSha: FIRST });
  });

  it("accepts the full GraphQL response as well as the pullRequest node", () => {
    expect(verdict({ data: { repository: { pullRequest: fixture("clean") } } }).state).toBe("clean");
  });

  it("knows Codex's login with and without [bot]", () => {
    expect(isCodex("chatgpt-codex-connector")).toBe(true);
    expect(isCodex("chatgpt-codex-connector[bot]")).toBe(true);
    expect(isCodex("a-human")).toBe(false);
  });

  it("prints JSON, a line or text from the command line", () => {
    const run = (...args) => execFileSync("node", [CLI, path("findings"), ...args], { encoding: "utf8" });
    expect(JSON.parse(run()).state).toBe("findings");
    expect(run("--line")).toBe("codex: 2 open findings on b131ab7\n");
    expect(run("--text")).toContain("thread PRRT_kwDOVx-WLM66Riu7");
    expect(run("--fields")).toBe(
      `${FIRST}\nfindings\nhttps://github.com/example/project/pull/7\n${run("--line")}`,
    );
  });

  it.each(FIXTURES)("gives the head, state, URL and line of %s in one answer (RISA-4678)", (name) => {
    const v = verdict(fixture(name));
    const [head, state, url, ...line] = verdictFields(v).split("\n");
    expect({ head, state, url }).toEqual({ head: v.headSha, state: v.state, url: v.url });
    expect(line.join("\n")).toBe(verdictLine(v));
  });
});

describe("a clean verdict carried over dev merges", () => {
  let repo, reviewed;
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const commit = (files, msg) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
    git("add", "-A");
    git("commit", "-qm", msg);
    return git("rev-parse", "HEAD");
  };
  const lines = (...changed) =>
    Array.from({ length: 9 }, (_, i) => (changed.includes(i) ? `line ${i} changed` : `line ${i}`)).join(
      "\n",
    ) + "\n";
  // dev moves (files), then the branch merges it; returns the new head.
  const mergeDev = (files) => {
    git("checkout", "-q", "dev");
    commit(files, "dev work");
    git("checkout", "-q", "prd/x");
    git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
    return git("rev-parse", "HEAD");
  };
  // unresolved, when given, is the state's has_unresolved_findings.
  const state = (sha, status, unresolved) =>
    `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status, has_unresolved_findings: unresolved } })} -->`;
  // The PR as GitHub returns it: Codex's summary says `now`; its edit history holds `before`.
  const pr = (head, now, before = [], threads = []) => ({
    number: 9,
    url: "https://example.test/pr/9",
    headRefOid: head,
    reviews: { nodes: [] },
    reviewThreads: { nodes: threads },
    comments: {
      nodes: [
        {
          author: { login: "chatgpt-codex-connector" },
          body: state(...now),
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:09:00Z",
          userContentEdits: {
            nodes: before.map((entry, i) => ({
              editedAt: `2026-01-01T00:0${i}:00Z`,
              diff: state(...entry),
            })),
          },
        },
      ],
    },
    reactions: { nodes: [] },
  });
  const check = (json) => carried(json, { repo, trunk: "dev" });

  beforeEach(() => {
    repo = realpathSync(tempDir("codex-carry-"));
    execFileSync("git", ["init", "-q", "-b", "dev", repo]);
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    git("config", "core.hooksPath", "/dev/null");
    commit({ "mine.txt": lines(), "other.txt": "o\n" }, "base");
    git("checkout", "-qb", "prd/x");
    reviewed = commit({ "mine.txt": lines(1) }, "work");
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("carries over a plain merge of dev that touches other files", () => {
    const head = mergeDev({ "other.txt": "dev\n", "new.txt": "n\n" });
    const json = pr(head, [reviewed, "completed"]);
    expect(verdict(json).state).toBe("stale");
    expect(carried(json).state).toBe("stale");
    const v = check(json);
    expect(v).toMatchObject({
      state: "clean",
      findings: [],
      headSha: head,
      reviewedSha: reviewed,
      carriedFrom: reviewed,
    });
    expect(verdictLine(v)).toBe(
      `codex: clean on ${head.slice(0, 7)} (carried from ${reviewed.slice(0, 7)}: only plain dev merges since, the PR's diff unchanged)`,
    );
  });

  it("carries over several dev merges, and while Codex reviews the merged head by itself", () => {
    mergeDev({ "other.txt": "dev\n" });
    const head = mergeDev({ "new.txt": "n\n" });
    const json = pr(
      head,
      [head, "running"],
      [
        [reviewed, "running"],
        [reviewed, "completed"],
      ],
    );
    expect(verdict(json)).toMatchObject({ state: "waiting", reviewedSha: reviewed, reviewingSha: head });
    expect(check(json)).toMatchObject({ state: "clean", carriedFrom: reviewed });
  });

  it("is the head's own verdict once Codex finishes on it", () => {
    const head = mergeDev({ "other.txt": "dev\n" });
    const v = check(
      pr(
        head,
        [head, "completed"],
        [
          [reviewed, "completed"],
          [head, "running"],
        ],
      ),
    );
    expect(v).toMatchObject({ state: "clean", reviewedSha: head });
    expect(v.carriedFrom).toBeUndefined();
  });

  it("still waits when the running review is of the head Codex already reviewed (--again)", () => {
    const json = pr(reviewed, [reviewed, "running"], [[reviewed, "completed"]]);
    expect(check(json)).toMatchObject({ state: "waiting", reviewingSha: reviewed });
  });

  it("doesn't carry when the review is too long to read whole", () => {
    const head = mergeDev({ "other.txt": "dev\n" });
    const json = pr(head, [reviewed, "completed"]);
    json.reviewThreads.pageInfo = { hasNextPage: true };
    const v = check(json);
    expect(v.state).toBe("stale");
    expect(v.notCarried).toBe("the review is too long to read whole (more than one page of review threads)");
  });

  it("doesn't carry over new work by the branch", () => {
    mergeDev({ "other.txt": "dev\n" });
    const head = commit({ "mine.txt": lines(1, 5) }, "more work");
    const v = check(pr(head, [reviewed, "completed"]));
    expect(v.state).toBe("stale");
    expect(v.notCarried).toBe(`${head.slice(0, 7)} isn't a merge of dev`);
    expect(verdictLine(v)).toContain("; not carried: ");
    expect(check(pr(head, [head, "running"], [[reviewed, "completed"]])).state).toBe("waiting");
  });

  it("doesn't carry when dev changed a file the PR touches, even if it merged cleanly", () => {
    const head = mergeDev({ "mine.txt": lines(7) });
    const v = check(pr(head, [reviewed, "completed"]));
    expect(v).toMatchObject({ state: "stale", notCarried: "dev changed mine.txt, which the PR touches" });
  });

  it("carries the code skeptic's go (overlap) when dev changed a file the PR touches, its diff unchanged (RISA-2606)", () => {
    const head = mergeDev({ "mine.txt": lines(7) });
    expect(carryRefusal(repo, "dev", reviewed, head)).toBe("dev changed mine.txt, which the PR touches");
    expect(carryRefusal(repo, "dev", reviewed, head, undefined, { overlap: true })).toBeNull();
  });

  // RISA-2725: v0.16.0's land (before RISA-2606) refused a go over a clean sync bringing a
  // file the topic touched (68b58ab0..00e82ef1, loops/cost/cost-items.ts); land's codeGo carries it.
  it("carries land's code go over a clean sync from dev, not over a merge that changes the topic's diff", () => {
    const store = testTempDir("code-go-");
    recordVerdict(store, {
      kind: "code",
      verdict: "go",
      why: "holds up",
      topic: "x",
      tip: reviewed,
      round: 1,
    });
    const synced = mergeDev({ "mine.txt": lines(7) });
    expect(codeGo(store, "x", synced, "dev", repo).ok).toBe(true);
    git("checkout", "-q", "dev");
    commit({ "other.txt": "dev again\n" }, "dev work");
    git("checkout", "-q", "prd/x");
    git("merge", "-q", "--no-ff", "--no-commit", "dev");
    const bent = commit({ "mine.txt": lines(1, 7).replace("line 1 changed", "line 1 bent") }, "merge dev");
    expect(codeGo(store, "x", bent, "dev", repo).ok).toBe(false);
  });

  // a2086 (RISA-2947): a clean sync merge that only shifts a reviewed hunk's context lines (m1882:
  // main added an import beside the branch's line) carries the code go; RISA-2606 refused it.
  it("carries the code skeptic's go past a clean sync merge that only shifts the PR's hunk context (a2086)", () => {
    const store = testTempDir("code-go-");
    recordVerdict(store, {
      kind: "code",
      verdict: "go",
      why: "holds up",
      topic: "x",
      tip: reviewed,
      round: 1,
    });
    const beside = lines().replace("line 2\n", "line 2\nimport by dev\n");
    const head = mergeDev({ "mine.txt": beside });
    expect(carryReport(repo, "dev", reviewed, head, undefined, { overlap: true })).toMatchObject({
      why: null,
      context: true,
    });
    expect(codeGo(store, "x", head, "dev", repo)).toMatchObject({
      ok: true,
      line: expect.stringContaining("past a clean sync merge"),
    });
    // The branch's own commit after it still needs its own review.
    const more = commit({ "mine.txt": beside.replace("line 1", "line 1 again") }, "more work");
    expect(carryRefusal(repo, "dev", reviewed, more, undefined, { overlap: true })).toBe(
      `${more.slice(0, 7)} isn't a merge of dev`,
    );
    expect(codeGo(store, "x", more, "dev", repo).ok).toBe(false);
  });

  it("doesn't carry the code skeptic's go past a merge whose result changes the PR's + line (a2086)", () => {
    const store = testTempDir("code-go-");
    recordVerdict(store, {
      kind: "code",
      verdict: "go",
      why: "holds up",
      topic: "x",
      tip: reviewed,
      round: 1,
    });
    git("checkout", "-q", "dev");
    commit({ "mine.txt": lines().replace("line 2\n", "line 2\nimport by dev\n") }, "dev work");
    git("checkout", "-q", "prd/x");
    git("merge", "-q", "--no-ff", "--no-commit", "dev");
    const evil = commit(
      { "mine.txt": readFileSync(join(repo, "mine.txt"), "utf8").replace("changed", "bent") },
      "merge dev",
    );
    expect(carryRefusal(repo, "dev", reviewed, evil, undefined, { overlap: true })).toMatch(
      /isn't a plain merge of dev/,
    );
    expect(codeGo(store, "x", evil, "dev", repo).ok).toBe(false);
  });

  // RISA-3113: only plain merges, but dev made one of the PR's own changes, so its +/- lines differ.
  it("doesn't carry the code skeptic's go when dev made one of the PR's own changes", () => {
    const both = commit({ "mine.txt": lines(1, 5) }, "second change");
    const store = testTempDir("code-go-");
    recordVerdict(store, {
      kind: "code",
      verdict: "go",
      why: "holds up",
      topic: "x",
      tip: both,
      round: 1,
    });
    const synced = mergeDev({ "mine.txt": lines(5) });
    expect(carryRefusal(repo, "dev", both, synced, undefined, { overlap: true })).toBe(
      "the PR's diff against dev changed",
    );
    expect(codeGo(store, "x", synced, "dev", repo).ok).toBe(false);
  });

  // RISA-2353 (m2783): dev made the branch's own change, so the file left the PR's diff at the head.
  it("carries the code skeptic's go when dev made the branch's change in the reviewed content, not another", () => {
    const same = mergeDev({ "mine.txt": lines(1) });
    expect(carryRefusal(repo, "dev", reviewed, same, undefined, { overlap: true })).toBeNull();
    git("reset", "-q", "--hard", reviewed);
    git("checkout", "-q", "dev");
    git("reset", "-q", "--hard", "HEAD~1");
    git("checkout", "-q", "prd/x");
    const other = mergeDev({ "mine.txt": lines(1, 7) });
    expect(carryRefusal(repo, "dev", reviewed, other, undefined, { overlap: true })).toBe(
      "the PR's diff against dev changed",
    );
  });

  // RISA-3308: a conflict resolved only in docs is a plain merge; one in a code file isn't.
  it("carries over a merge resolving a conflict only in docs, not one resolving it in code", () => {
    const conflictIn = (file) => {
      const write = (files, msg) => {
        mkdirSync(join(repo, "docs"), { recursive: true });
        commit(files, msg);
      };
      // Dev's code comes too, so the head isn't the reviewed code (RISA-3065's carry).
      git("checkout", "-q", "dev");
      write({ [file]: "dev\n", [`dev-${file.replace("/", "-")}.txt`]: "dev\n" }, "dev work");
      git("checkout", "-q", "prd/x");
      write({ [file]: "branch\n" }, "branch work");
      expect(() => git("merge", "-q", "--no-ff", "-m", "merge dev", "dev")).toThrow();
      return commit({ [file]: "branch\ndev\n" }, "merge dev");
    };
    const docs = conflictIn("docs/x.md");
    expect(carryRefusal(repo, "dev", reviewed, docs, "\\.md$", { overlap: true })).toBeNull();
    const code = conflictIn("x.mjs");
    expect(carryRefusal(repo, "dev", git("rev-parse", "HEAD~1"), code, "\\.md$", { overlap: true })).toMatch(
      /isn't a plain merge of dev/,
    );
  });

  // RISA-2626: patch-id --verbatim, so a dev whitespace edit in a context line beside a
  // reviewed hunk reaches the zero-context comparison, which carries it (--stable hid it).
  it("carries a dev whitespace edit in a context line on the zero-context comparison", () => {
    const head = mergeDev({ "mine.txt": lines().replace("line 3", "line  3") });
    expect(carryReport(repo, "dev", reviewed, head, undefined, { overlap: true })).toMatchObject({
      why: null,
      context: true,
    });
  });

  it("doesn't carry over a merge with a conflict resolved", () => {
    git("checkout", "-q", "dev");
    commit({ "mine.txt": lines().replace("line 1", "line 1 by dev") }, "dev work");
    git("checkout", "-q", "prd/x");
    expect(() => git("merge", "-q", "--no-ff", "-m", "merge dev", "dev")).toThrow();
    const head = commit({ "mine.txt": lines(1) }, "merge dev");
    expect(git("rev-list", "--parents", "-1", head).split(" ")).toHaveLength(3);
    expect(check(pr(head, [reviewed, "completed"])).notCarried).toMatch(/isn't a plain merge of dev/);
  });

  it("doesn't carry over a merge of dev with changes added to it", () => {
    mergeDev({ "other.txt": "dev\n" });
    writeFileSync(join(repo, "extra.txt"), "slipped in\n");
    git("add", "-A");
    git("commit", "-q", "--amend", "--no-edit");
    const v = check(pr(git("rev-parse", "HEAD"), [reviewed, "completed"]));
    expect(v.notCarried).toMatch(/isn't a plain merge of dev/);
  });

  it("doesn't carry over a merge of another branch", () => {
    git("checkout", "-qb", "side", "dev");
    commit({ "side.txt": "s\n" }, "side work");
    git("checkout", "-q", "prd/x");
    git("merge", "-q", "--no-ff", "-m", "merge side", "side");
    const v = check(pr(git("rev-parse", "HEAD"), [reviewed, "completed"]));
    expect(v.notCarried).toMatch(/isn't a merge of dev/);
  });

  it("doesn't carry a review with a finding still open", () => {
    const head = mergeDev({ "other.txt": "dev\n" });
    const open = {
      id: "T1",
      isResolved: false,
      path: "mine.txt",
      line: 2,
      comments: {
        nodes: [{ author: { login: "chatgpt-codex-connector" }, body: "![P2 Badge](x) A finding", url: "u" }],
      },
    };
    const v = check(pr(head, [reviewed, "completed"], [], [open]));
    expect(v.state).toBe("stale");
    expect(v.findings).toHaveLength(1);
    expect(check(pr(head, [reviewed, "completed"], [], [{ ...open, isResolved: true }])).state).toBe("clean");
  });

  // RISA-3894: Codex's "create an environment" reply on the new head kept an earlier clean review from carrying.
  describe("when Codex says it has no environment", () => {
    const noEnv = (json) => {
      json.comments.nodes.push({
        author: { login: "chatgpt-codex-connector" },
        body: "To use Codex here, create an environment for this repo.",
        createdAt: "2026-01-01T01:00:00Z",
      });
      return json;
    };

    it("carries a clean review over a plain dev merge", () => {
      const head = mergeDev({ "other.txt": "dev\n" });
      const json = noEnv(pr(head, [reviewed, "completed"]));
      expect(verdict(json).state).toBe("no-environment");
      expect(check(json)).toMatchObject({ state: "clean", carriedFrom: reviewed });
    });

    it("stays no-environment over new work, an open finding or no review", () => {
      mergeDev({ "other.txt": "dev\n" });
      const work = commit({ "mine.txt": lines(1, 5) }, "more work");
      expect(check(noEnv(pr(work, [reviewed, "completed"])))).toMatchObject({
        state: "no-environment",
        notCarried: `${work.slice(0, 7)} isn't a merge of dev`,
      });

      const open = {
        id: "T1",
        isResolved: false,
        path: "mine.txt",
        line: 2,
        comments: {
          nodes: [
            { author: { login: "chatgpt-codex-connector" }, body: "![P2 Badge](x) A finding", url: "u" },
          ],
        },
      };
      const head = mergeDev({ "new.txt": "n\n" });
      expect(check(noEnv(pr(head, [reviewed, "completed"], [], [open]))).state).toBe("no-environment");

      const never = noEnv(pr(head, [reviewed, "completed"]));
      never.comments.nodes.shift();
      expect(check(never).state).toBe("no-environment");
    });
  });

  it("doesn't carry when the reviewed commit isn't in the checkout", () => {
    const head = mergeDev({ "other.txt": "dev\n" });
    const v = check(pr(head, ["1".repeat(40), "completed"]));
    expect(v).toMatchObject({ state: "stale", notCarried: "1111111 isn't in this checkout" });
  });

  // RISA-2003: Codex was clean on A, then on B; a revert of B put the head's code back to A's.
  describe("from an earlier clean review a revert returns to", () => {
    const revert = () => {
      const b = commit({ "mine.txt": lines(1, 5) }, "more work");
      git("revert", "--no-edit", b);
      return { b, head: git("rev-parse", "HEAD") };
    };

    it("carries from the earlier clean review, not from the latest", () => {
      const { b, head } = revert();
      const json = pr(head, [b, "completed", false], [[reviewed, "completed", false]]);
      expect(verdict(json)).toMatchObject({ state: "stale", reviewedSha: b, earlierClean: [reviewed] });
      expect(check(json)).toMatchObject({ state: "clean", carriedFrom: reviewed });
    });

    it("stays stale when the earlier review listed findings, or the revert leaves another diff", () => {
      const { b, head } = revert();
      const flagged = check(pr(head, [b, "completed", false], [[reviewed, "completed", true]]));
      expect(flagged.state).toBe("stale");
      expect(flagged.notCarried).toBe(`${head.slice(0, 7)} isn't a merge of dev`);
      const more = commit({ "mine.txt": lines(1, 7) }, "and more");
      const other = check(pr(more, [b, "completed", false], [[reviewed, "completed", false]]));
      expect(other.state).toBe("stale");
      expect(other.notCarried).toBeTruthy();
    });

    it("keeps the latest review when it carries from it", () => {
      const b = commit({ "mine.txt": lines(1, 5) }, "more work");
      const merged = mergeDev({ "other.txt": "dev\n" });
      const v = check(pr(merged, [b, "completed", false], [[reviewed, "completed", false]]));
      expect(v).toMatchObject({ state: "clean", carriedFrom: b });
    });

    it("skips an earlier clean review the head doesn't build on", () => {
      git("checkout", "-q", "-b", "side", "dev");
      const side = commit({ "mine.txt": lines(3) }, "side work");
      git("checkout", "-q", "prd/x");
      const { b, head } = revert();
      const json = pr(
        head,
        [b, "completed", false],
        [
          [reviewed, "completed", false],
          [side, "completed", false],
        ],
      );
      expect(verdict(json).earlierClean).toEqual([side, reviewed]);
      expect(check(json)).toMatchObject({ state: "clean", carriedFrom: reviewed });
    });
  });

  // RISA-3065: sync called a landed topic up to date, but land refused its go at the next tip
  // (the reviewed tip was on the trunk, so "no code diff"); a hand merge changing nothing too.
  describe("past the topic's own landing merge and a merge with an empty diff", () => {
    const carry = (head, skipped = ["backlog.md"]) =>
      carryRefusal(repo, "dev", reviewed, head, undefined, { overlap: true, lists: [], skipped });
    // dev takes the topic (its landing merge), then BACKLOG and FILES; the branch merges dev.
    const landThen = (files = {}) => {
      git("checkout", "-q", "dev");
      git("merge", "-q", "--no-ff", "-m", "land prd/x", "prd/x");
      commit({ "backlog.md": "- [ ] RISA-1 done\n", ...files }, "backlog");
      git("checkout", "-q", "prd/x");
      git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
      return git("rev-parse", "HEAD");
    };

    it("carries a go at the topic's tip to the next tip when dev gained only its landing merge and backlog commits", () => {
      const head = landThen();
      expect(carry(head)).toBeNull();
      expect(carry(head, [])).not.toBeNull();
    });

    it("carries over a merge whose tree is the reviewed tip's", () => {
      git("checkout", "-q", "dev");
      git("merge", "-q", "--no-ff", "-m", "land prd/x", "prd/x");
      git("checkout", "-q", "prd/x");
      git("merge", "-q", "--no-ff", "-m", "merge dev by hand", "dev");
      const head = git("rev-parse", "HEAD");
      expect(git("diff", "--name-only", reviewed, head)).toBe("");
      expect(carry(head)).toBeNull();
    });

    it("refuses a merge whose tree is the reviewed tip's but drops dev's code", () => {
      git("checkout", "-q", "dev");
      commit({ "other.txt": "dev\n" }, "dev work");
      git("checkout", "-q", "prd/x");
      git("merge", "-q", "-s", "ours", "-m", "merge dev by hand", "dev");
      expect(carry(git("rev-parse", "HEAD"))).not.toBeNull();
    });

    // RISA-3115: git failing in the same-code check left the refusal naming only the wrong cause.
    it("names git's error in the refusal when the same-code check can't compare", () => {
      git("checkout", "-q", "--orphan", "lone");
      commit({ "lone.txt": "l\n" }, "unrelated trunk");
      git("checkout", "-q", "prd/x");
      const head = commit({ "backlog.md": "- [ ] RISA-1\n" }, "backlog");
      const why = carryRefusal(repo, "lone", reviewed, head, undefined, {
        overlap: true,
        lists: [],
        skipped: ["backlog.md"],
      });
      expect(why).toMatch(new RegExp(`^${head.slice(0, 7)} isn't a merge of lone \\(git couldn't check`));
      expect(why).toContain("merge-base");
    });

    it("still refuses a merge bringing code from dev past the landing merge", () => {
      expect(carry(landThen({ "other.txt": "dev\n" }))).toBe("the PR has no diff against dev");
    });
  });

  // RISA-4051 (wave 81, PR #1008): a test baseline fix after a clean review asked a fourth round.
  it("carries over a fix to a test file the reviewed diff had, naming it; not over code or a new test", () => {
    const from = commit({ "a.test.mjs": "t1\n" }, "work with its test");
    const fixed = commit({ "a.test.mjs": "t2\n" }, "fix the test's baseline");
    const v = check(pr(fixed, [from, "completed"]));
    expect(v).toMatchObject({
      state: "clean",
      carriedFrom: from,
      carriedOver: "tests",
      carriedTests: ["a.test.mjs"],
    });
    expect(verdictLine(v)).toContain("a.test.mjs");
    const fresh = commit({ "b.test.mjs": "new\n" }, "a test new to the diff");
    expect(check(pr(fresh, [from, "completed"])).state).toBe("stale");
    const code = commit({ "mine.txt": lines(1, 4) }, "code");
    expect(check(pr(code, [fixed, "completed"])).state).toBe("stale");
  });

  // RISA-4051 (PR #1011, Codex round 2): a sync merge dropping the trunk's change, then a test fix.
  it("doesn't carry a test fix over a merge that kept the branch's side of the trunk's change", () => {
    const from = commit({ "a.test.mjs": "t1\n" }, "work with its test");
    git("checkout", "-q", "dev");
    commit({ "other.txt": "dev\n" }, "dev work");
    git("checkout", "-q", "prd/x");
    git("merge", "-q", "-s", "ours", "-m", "merge dev, dropping its change", "dev");
    const head = commit({ "a.test.mjs": "t2\n" }, "fix the test's baseline");
    expect(check(pr(head, [from, "completed"])).state).toBe("stale");
  });

  describe("over docs commits after the approval (--docs)", () => {
    const docs = "\\.md$"; // lib.sh's docs_re
    const checkDocs = (json) => carried(json, { repo, trunk: "dev", docs });
    const planCommit = () => {
      mkdirSync(join(repo, "plans"), { recursive: true });
      return commit({ "plans/x-plan.md": "## Status\n\nwave 1 landed\n" }, "status");
    };

    it("reads clean when only a plan file changed since, naming the approved commit", () => {
      const head = planCommit();
      const json = pr(head, [reviewed, "completed"]);
      expect(check(json).state).toBe("stale");
      const v = checkDocs(json);
      expect(v).toMatchObject({ state: "clean", findings: [], carriedFrom: reviewed, carriedOver: "docs" });
      expect(verdictLine(v)).toBe(
        `codex: clean on ${head.slice(0, 7)} (approved on ${reviewed.slice(0, 7)}: only docs changed since)`,
      );
      expect(checkDocs(pr(head, [head, "running"], [[reviewed, "completed"]])).state).toBe("clean");
    });

    // RISA-1759 reopen (risa-console PR #43): a project's own docs/ fold.
    it("carries over a commit changing only a project's docs/testing.md, not over a code commit", () => {
      mkdirSync(join(repo, "docs"), { recursive: true });
      const head = commit({ "docs/testing.md": "# Testing\n" }, "docs fold");
      expect(checkDocs(pr(head, [reviewed, "completed"]))).toMatchObject({
        state: "clean",
        carriedFrom: reviewed,
        carriedOver: "docs",
      });
      const code = commit({ "mine.txt": lines(1, 5) }, "more work");
      expect(checkDocs(pr(code, [head, "completed"]))).toMatchObject({ state: "stale" });
    });

    // RISA-2427: a durations refresh after Codex's reviewed head asked for a new round.
    it("carries over a commit changing only ci/test-times.json, not one changing a .mjs file with it", () => {
      mkdirSync(join(repo, "ci"), { recursive: true });
      const head = commit({ "ci/test-times.json": '{"a.test.mjs":1}\n' }, "refresh times");
      expect(checkDocs(pr(head, [reviewed, "completed"]))).toMatchObject({
        state: "clean",
        carriedFrom: reviewed,
      });
      const mixed = commit({ "ci/test-times.json": '{"a.test.mjs":2}\n', "a.mjs": "x\n" }, "times and code");
      expect(checkDocs(pr(mixed, [reviewed, "completed"]))).toMatchObject({ state: "stale" });
    });

    // RISA-2392 reopen (m1423): a go, then a refresh and close docs; land's codeGo reads it so.
    it("carries the code skeptic's go over refresh and docs commits, not over one adding a .mjs file", () => {
      const go = (head, from = reviewed) =>
        carryRefusal(repo, "dev", from, head, withTestTimes(docs), { overlap: true });
      mkdirSync(join(repo, "ci"), { recursive: true });
      commit({ "ci/test-times.json": '{"a.test.mjs":1}\n' }, "refresh times");
      const closed = planCommit();
      expect(go(closed)).toBeNull();
      const both = commit(
        { "ci/test-times.json": '{"a.test.mjs":2}\n', "notes.md": "n\n" },
        "times and docs",
      );
      expect(go(both, closed)).toBeNull();
      expect(go(both)).toBeNull();
      const code = commit(
        { "ci/test-times.json": '{"a.test.mjs":3}\n', "notes.md": "m\n", "a.mjs": "x\n" },
        "code",
      );
      expect(go(code)).toMatch(/changes a\.mjs, not only docs$/);
    });

    // RISA-2686 (m1652): sync took only main's CI lists, and land asked a round-2 code review.
    it("carries the code skeptic's go over sync taking dev's CI lists, not over a list edit with a .mjs file", () => {
      const LIST = "ci/quarantine.txt";
      const go = (head) =>
        carryRefusal(repo, "dev", reviewed, head, withTestTimes(docs), { overlap: true, lists: [LIST] });
      mkdirSync(join(repo, "ci"), { recursive: true });
      const devList = (text) => {
        git("checkout", "-q", "dev");
        commit({ [LIST]: text }, "quarantine");
        git("checkout", "-q", "prd/x");
      };
      // sync's "take dev's CI lists": a commit of the branch's own, dev's copy of the list.
      devList("a.test.mjs\tflaky\tRISA-1\n");
      git("checkout", "dev", "--", LIST);
      const take = commit({}, "take dev's CI lists");
      expect(go(take)).toBeNull();
      // Dev moves the list again; sync's merge takes dev's side where merge-tree conflicts.
      devList("b.test.mjs\tflaky\tRISA-2\n");
      expect(() => git("merge", "-q", "--no-ff", "--no-commit", "dev")).toThrow();
      git("checkout", "dev", "--", LIST);
      const merge = commit({}, "merge dev (CI lists)");
      expect(go(merge)).toBeNull();
      const mixed = commit({ [LIST]: "c.test.mjs\tflaky\tRISA-3\n", "a.mjs": "x\n" }, "list and code");
      expect(go(mixed)).toMatch(/changes a\.mjs and 1 more, not only docs$/);
      // RISA-2708: land's line names the list a carried go passed, as verdictLine does.
      const store = testTempDir("code-go-");
      recordVerdict(store, {
        kind: "code",
        verdict: "go",
        why: "holds up",
        topic: "x",
        tip: reviewed,
        round: 1,
      });
      expect(codeGo(store, "x", merge, "dev", repo, docs, [LIST]).line).toContain(`CI lists (${LIST})`);
    });

    // RISA-2711 (m1685): land's sync took only main's context map, conflicting with the
    // branch's own edit there, and the go asked for a round 2 after a green CI run.
    it("carries over a sync merge taking only dev's context map, naming it, not over a map edit with a .mjs file", () => {
      const MAP = "docs/context-map.json";
      const go = (head, from) =>
        carryRefusal(repo, "dev", from, head, withTestTimes(docs), { overlap: true });
      mkdirSync(join(repo, "docs"), { recursive: true });
      git("checkout", "-q", "dev");
      commit({ [MAP]: lines() }, "the map");
      git("checkout", "-q", "prd/x");
      git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
      const reviewedMap = commit({ [MAP]: lines(1) }, "map entry");
      git("checkout", "-q", "dev");
      commit({ [MAP]: lines().replace("line 1\n", "") }, "map entry gone");
      git("checkout", "-q", "prd/x");
      expect(() => git("merge", "-q", "--no-ff", "-m", "merge dev", "dev")).toThrow();
      git("checkout", "dev", "--", MAP);
      const synced = commit({}, "merge dev");
      expect(go(synced, reviewedMap)).toBeNull();
      const v = checkDocs(pr(synced, [reviewedMap, "completed"]));
      expect(v).toMatchObject({ state: "clean", carriedFrom: reviewedMap, carriedMap: true });
      expect(verdictLine(v)).toContain(`only plain dev merges, docs and ${MAP} since`);
      const mixed = commit({ [MAP]: lines(2), "a.mjs": "x\n" }, "map and code");
      expect(go(mixed, reviewedMap)).toMatch(/changes a\.mjs, not only docs$/);
    });

    // RISA-2839 (m1882): a sync merge whose only hand-resolved hunk is the map (neither
    // side's copy) while dev's side brings code carries the go; a hand-resolved .mjs doesn't.
    it("carries land's go over a sync merge resolved by hand only in the context map, not one resolved in a .mjs file", () => {
      const MAP = "docs/context-map.json";
      const map = (...m) => JSON.stringify({ modules: ["loops/a.mjs", ...m] }, null, 2) + "\n";
      mkdirSync(join(repo, "docs"), { recursive: true });
      mkdirSync(join(repo, "loops"), { recursive: true });
      git("checkout", "-q", "dev");
      commit({ [MAP]: map(), "loops/a.mjs": lines() }, "the map");
      git("checkout", "-q", "prd/x");
      git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
      const tip = commit({ [MAP]: map("loops/x.ts"), "loops/x.ts": "x\n", "loops/a.mjs": lines(1) }, "x");
      const store = testTempDir("code-go-");
      recordVerdict(store, { kind: "code", verdict: "go", why: "holds up", topic: "x", tip, round: 1 });
      const sync = (files, resolved) => {
        git("checkout", "-q", "dev");
        commit(files, "dev work");
        git("checkout", "-q", "prd/x");
        expect(() => git("merge", "-q", "--no-ff", "-m", "merge dev", "dev")).toThrow();
        return commit(resolved, "merge dev");
      };
      const mapped = sync(
        { [MAP]: map("loops/y.ts"), "loops/y.ts": "y\n", "other.txt": "dev\n" },
        { [MAP]: map("loops/x.ts", "loops/y.ts") },
      );
      expect(git("show", `${mapped}:other.txt`)).toBe("dev");
      expect(codeGo(store, "x", mapped, "dev", repo)).toMatchObject({ ok: true });
      const coded = sync(
        { "loops/a.mjs": lines().replace("line 1", "line 1 by dev") },
        { "loops/a.mjs": lines(1) },
      );
      expect(codeGo(store, "x", coded, "dev", repo)).toMatchObject({ ok: false });
      // The refusal is the plain-merge step's, not another step's (RISA-2988).
      expect(carryRefusal(repo, "dev", tip, coded, withTestTimes(docs), { overlap: true })).toMatch(
        /^[0-9a-f]{7} isn't a plain merge of dev/,
      );
    });

    // RISA-2763 (s697): the map carried in every project, not only one whose trunk has one.
    it("carries a commit changing only the context map only once the trunk has a map", () => {
      const MAP = "docs/context-map.json";
      // The path is spelled, not imported: land's tests stub context-map.mjs as the check.
      expect(CONTEXT_MAP).toBe(MAP_PATH);
      mkdirSync(join(repo, "docs"), { recursive: true });
      const head = commit({ [MAP]: lines(1) }, "a map of its own");
      const json = pr(head, [reviewed, "completed"]);
      expect(checkDocs(json)).toMatchObject({ state: "stale" });
      expect(carryRefusal(repo, "dev", reviewed, head, withTestTimes(docs), { overlap: true })).toMatch(
        /changes docs\/context-map\.json, not only docs$/,
      );
      git("checkout", "-q", "dev");
      mkdirSync(join(repo, "docs"), { recursive: true });
      commit({ [MAP]: lines() }, "the map");
      git("checkout", "-q", "prd/x");
      expect(checkDocs(json)).toMatchObject({ state: "clean", carriedFrom: reviewed, carriedMap: true });
    });

    // RISA-3672 (PR #877): main bumping a count in context-pairs.json cost two more review rounds.
    it("carries over a sync whose only shared change is a context-pairs count, naming it, not a new pair", () => {
      expect(CONTEXT_PAIRS).toBe(PAIRS_PATH);
      const pairs = (allowed) => JSON.stringify({ allowed }, null, 2) + "\n";
      const base = { "a -> b": 5, "c -> d": 1, "e -> f": 1, "g -> h": 1, "i -> j": 1, "k -> l": 1 };
      mkdirSync(join(repo, "loops/checks"), { recursive: true });
      git("checkout", "-q", "dev");
      commit({ [CONTEXT_PAIRS]: pairs(base) }, "the pairs");
      git("checkout", "-q", "prd/x");
      git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
      const tip = commit({ [CONTEXT_PAIRS]: pairs({ ...base, "a -> b": 6 }) }, "bump");
      // main bumps another pair's count: a clean merge of the shared file.
      const synced = mergeDev({ [CONTEXT_PAIRS]: pairs({ ...base, "k -> l": 2 }) });
      const v = checkDocs(pr(synced, [tip, "completed"]));
      expect(v).toMatchObject({ state: "clean", carriedFrom: tip, carriedPairs: true });
      expect(verdictLine(v)).toContain(`${CONTEXT_PAIRS} counts since`);
      // Both bump one pair: the conflict resolved in counts alone carries too.
      git("checkout", "-q", "dev");
      commit({ [CONTEXT_PAIRS]: pairs({ ...base, "a -> b": 7, "k -> l": 2 }) }, "dev bumps the same");
      git("checkout", "-q", "prd/x");
      expect(() => git("merge", "-q", "--no-ff", "-m", "merge dev", "dev")).toThrow();
      const both = commit({ [CONTEXT_PAIRS]: pairs({ ...base, "a -> b": 8, "k -> l": 2 }) }, "merge dev");
      expect(checkDocs(pr(both, [tip, "completed"]))).toMatchObject({ state: "clean", carriedPairs: true });
      // A pair line added by main, "a -> b" not added up, is more than a count.
      const added = mergeDev({
        [CONTEXT_PAIRS]: pairs({ ...base, "a -> b": 8, "k -> l": 2, "m -> n": 1 }),
      });
      expect(checkDocs(pr(added, [tip, "completed"]))).toMatchObject({ state: "stale" });
    });

    // RISA-4819: two topics opening or closing pairs cost a new review and a new Codex round each.
    it("carries over a merge whose context pairs are both sides' changes added up, a new pair included", () => {
      const pairs = (allowed) => JSON.stringify({ allowed }, null, 2) + "\n";
      const base = { "a -> b": 5, "c -> d": 1, "k -> l": 1 };
      mkdirSync(join(repo, "loops/checks"), { recursive: true });
      git("checkout", "-q", "dev");
      commit({ [CONTEXT_PAIRS]: pairs(base) }, "the pairs");
      git("checkout", "-q", "prd/x");
      git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
      const tip = commit({ [CONTEXT_PAIRS]: pairs({ ...base, "a -> b": 6, "b -> c": 1 }) }, "mine");
      git("checkout", "-q", "dev");
      commit({ [CONTEXT_PAIRS]: pairs({ "a -> b": 7, "b -> d": 2, "k -> l": 1 }) }, "dev's");
      git("checkout", "-q", "prd/x");
      expect(() => git("merge", "-q", "--no-ff", "-m", "merge dev", "dev")).toThrow();
      const summed = { "a -> b": 8, "b -> c": 1, "b -> d": 2, "k -> l": 1 };
      const head = commit({ [CONTEXT_PAIRS]: pairs(summed) }, "merge dev");
      expect(checkDocs(pr(head, [tip, "completed"]))).toMatchObject({
        state: "clean",
        carriedFrom: tip,
        carriedPairs: true,
      });
      expect(carryRefusal(repo, "dev", tip, head, withTestTimes(docs), { overlap: true })).toBeNull();
      // A number that is no sum was set by hand: a new review.
      git("reset", "-q", "--hard", "HEAD^");
      expect(() => git("merge", "-q", "--no-ff", "-m", "merge dev", "dev")).toThrow();
      const wrong = commit({ [CONTEXT_PAIRS]: pairs({ ...summed, "a -> b": 9 }) }, "merge dev");
      expect(checkDocs(pr(wrong, [tip, "completed"]))).toMatchObject({ state: "stale" });
    });

    it("doesn't carry over a context-pairs bump beside another shared file", () => {
      const pairs = (n) => JSON.stringify({ allowed: { "a -> b": n } }) + "\n";
      mkdirSync(join(repo, "loops/checks"), { recursive: true });
      git("checkout", "-q", "dev");
      commit({ [CONTEXT_PAIRS]: pairs(1) }, "the pairs");
      git("checkout", "-q", "prd/x");
      git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
      const tip = commit({ [CONTEXT_PAIRS]: pairs(2) }, "bump");
      git("checkout", "-q", "dev");
      commit({ [CONTEXT_PAIRS]: pairs(3), "mine.txt": lines(7) }, "dev work");
      git("checkout", "-q", "prd/x");
      expect(() => git("merge", "-q", "--no-ff", "-m", "merge dev", "dev")).toThrow();
      const head = commit({ [CONTEXT_PAIRS]: pairs(4) }, "merge dev");
      expect(checkDocs(pr(head, [tip, "completed"]))).toMatchObject({
        state: "stale",
        notCarried: expect.stringContaining("dev changed mine.txt, which the PR touches"),
      });
    });

    it("isn't clean when a code file changed since too", () => {
      planCommit();
      const head = commit({ "mine.txt": lines(1, 5) }, "more work");
      const v = checkDocs(pr(head, [reviewed, "completed"]));
      expect(v.state).toBe("stale");
      expect(v.carriedFrom).toBeUndefined();
      expect(v.notCarried).toBe(
        `${head.slice(0, 7)} isn't a merge of dev, and changes mine.txt, not only docs; mine.txt changed since, not only docs`,
      );
    });

    // RISA-1759: PR #396 went stale over a merge of main and a docs commit.
    it("carries over a plain merge of dev and a docs commit both, naming the mixed carry", () => {
      mergeDev({ "other.txt": "dev\n" });
      const head = planCommit();
      const json = pr(head, [reviewed, "completed"]);
      expect(check(json).state).toBe("stale");
      const v = checkDocs(json);
      expect(v).toMatchObject({ state: "clean", findings: [], carriedFrom: reviewed, carriedOver: "mixed" });
      expect(verdictLine(v)).toBe(
        `codex: clean on ${head.slice(0, 7)} (carried from ${reviewed.slice(0, 7)}: only plain dev merges and docs commits since, the PR's code diff unchanged)`,
      );
    });

    it("doesn't carry over a merge of dev and a code commit of the branch's own, naming it", () => {
      mergeDev({ "other.txt": "dev\n" });
      planCommit();
      const head = commit({ "mine.txt": lines(1, 5) }, "more work");
      const v = checkDocs(pr(head, [reviewed, "completed"]));
      expect(v.state).toBe("stale");
      expect(v.carriedFrom).toBeUndefined();
      expect(v.notCarried).toMatch(
        new RegExp(`^${head.slice(0, 7)} isn't a merge of dev, and changes mine\\.txt, not only docs; `),
      );
    });

    describe("over a merge with CHANGELOG.md's Unreleased lines resolved", () => {
      const changelog = (...fixes) =>
        `# Changelog\n\n## Unreleased\n\n### Fixed\n\n${["- base fix", ...fixes].join("\n")}\n\n## 0.1.0\n\n- first\n`;
      let reviewedNow;
      beforeEach(() => {
        git("checkout", "-q", "dev");
        commit({ "CHANGELOG.md": changelog() }, "changelog");
        git("checkout", "-q", "prd/x");
        git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
        reviewedNow = commit({ "CHANGELOG.md": changelog("- branch fix"), "mine.txt": lines(1, 3) }, "work");
      });
      // dev adds its own Unreleased line (and files); the merge conflicts on CHANGELOG.md.
      const conflictingMerge = (files) => {
        git("checkout", "-q", "dev");
        commit({ "CHANGELOG.md": changelog("- dev fix"), ...files }, "dev work");
        git("checkout", "-q", "prd/x");
        expect(() => git("merge", "-q", "--no-ff", "-m", "merge dev", "dev")).toThrow();
        expect(applyInMerge(repo)).toBe(true);
      };

      it("carries when the only conflict was CHANGELOG's, resolved as sync-changelog does", () => {
        conflictingMerge({ "other.txt": "dev\n" });
        const head = commit({}, "merge dev");
        expect(readFileSync(join(repo, "CHANGELOG.md"), "utf8")).toBe(changelog("- dev fix", "- branch fix"));
        const v = checkDocs(pr(head, [reviewedNow, "completed"]));
        expect(v).toMatchObject({ state: "clean", carriedFrom: reviewedNow, carriedOver: "merges" });
      });

      it("doesn't carry when CHANGELOG's conflict was resolved some other way", () => {
        conflictingMerge({ "other.txt": "dev\n" });
        const head = commit({ "CHANGELOG.md": changelog("- branch fix", "- dev fix") }, "merge dev");
        expect(checkDocs(pr(head, [reviewedNow, "completed"])).notCarried).toMatch(
          /^[0-9a-f]{7} isn't a plain merge of dev/,
        );
      });

      it("doesn't carry when another conflict was resolved too", () => {
        conflictingMerge({ "mine.txt": lines().replace("line 1", "line 1 by dev") });
        // Both sides' line 1 kept: a resolution of the branch's code file.
        const both = lines(3).replace("line 1", "line 1 changed\nline 1 by dev");
        const head = commit({ "mine.txt": both }, "merge dev");
        expect(git("rev-list", "--parents", "-1", head).split(" ")).toHaveLength(3);
        expect(checkDocs(pr(head, [reviewedNow, "completed"])).notCarried).toMatch(
          /^[0-9a-f]{7} isn't a plain merge of dev/,
        );
      });
    });

    it("isn't clean when the head doesn't build on the reviewed commit", () => {
      git("checkout", "-qb", "redo", "dev");
      const head = commit({ "notes.md": "n\n" }, "docs");
      expect(checkDocs(pr(head, [reviewed, "completed"])).notCarried).toMatch(
        /doesn't build on .*; the head doesn't build on /,
      );
    });

    it("carries from the command line with --docs", () => {
      const head = planCommit();
      const file = join(repo, "..", `codex-docs-${head}.json`);
      writeFileSync(file, JSON.stringify(pr(head, [reviewed, "completed"])));
      try {
        const run = (...args) =>
          execFileSync("node", [CLI, file, "--line", `--repo=${repo}`, "--trunk=dev", ...args], {
            encoding: "utf8",
          });
        expect(run()).toMatch(/^codex: stale /);
        expect(run(`--docs=${docs}`)).toMatch(
          /^codex: clean on .* \(approved on .*: only docs changed since\)/,
        );
      } finally {
        rmSync(file, { force: true });
      }
    });
  });

  it("carries from the command line with --repo and --trunk only", () => {
    const head = mergeDev({ "other.txt": "dev\n" });
    const file = join(repo, "..", `codex-carry-${head}.json`);
    writeFileSync(file, JSON.stringify(pr(head, [reviewed, "completed"])));
    try {
      const run = (...args) => execFileSync("node", [CLI, file, "--line", ...args], { encoding: "utf8" });
      expect(run()).toMatch(/^codex: stale /);
      expect(run(`--repo=${repo}`, "--trunk=dev")).toMatch(/^codex: clean on .* \(carried from /);
    } finally {
      rmSync(file, { force: true });
    }
  });
});

describe("CI's lists", () => {
  // RISA-2717: a config that didn't load gave no lists, and so no carry, without a word.
  it("names a config that fails to load on stderr and gives no lists", () => {
    const dir = testTempDir("ci-lists-");
    const bad = join(dir, "risa.json");
    writeFileSync(bad, "{ not json\n");
    const said = [];
    const { RISA_CONFIG: was } = process.env;
    process.env.RISA_CONFIG = bad;
    try {
      expect(ciListPaths(undefined, (line) => said.push(line))).toEqual([]);
    } finally {
      if (was === undefined) delete process.env.RISA_CONFIG;
      else process.env.RISA_CONFIG = was;
    }
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(bad);
  });

  // RISA-2717: the keys had three copies (codex-review, arms-checkout's sync, lib.sh); dump's
  // hand-off of them to lib.sh is config.test.mjs's dump case.
  it("no copy of config.ts's CI list keys spells them all", () => {
    // A copy is a line naming every key (the old list's shape); a single key's read is fine.
    for (const file of ["codex-review.ts", "../commands/arms-checkout.ts", "../shared/lib.sh"]) {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      const copies = text.split("\n").filter((line) => CI_LIST_KEYS.every((key) => line.includes(key)));
      expect(copies, file).toEqual([]);
    }
  });
});
