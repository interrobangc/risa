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
// threads' page saying there's another (built by hand).
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runGroup } from "../test-support/test-temp.mjs";
import { isCodex } from "./codex-query.ts";
import { verdictFields, verdictLine, verdictText } from "./codex-review.ts";
import { noEnvironmentAt, outOfCreditsAt, verdict } from "./codex-verdict.ts";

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

  it("says when Codex answered the ask with an error of its own, until it is asked again (RISA-5012)", () => {
    const pr = fixture("stale");
    const says = (/** @type {string} */ login, /** @type {string} */ body, /** @type {string} */ createdAt) =>
      pr.comments.nodes.push({ author: { login }, body, createdAt, updatedAt: createdAt });
    says("a-human", "@codex review", "2099-01-01T09:41:55Z");
    expect(verdict(pr).erroredAt).toBeUndefined();
    says(
      "chatgpt-codex-connector",
      "Codex Review: Something went wrong. Try again later by commenting “@codex review”.\n\n```\nUnknown error\n```",
      "2099-01-01T09:45:05Z",
    );
    expect(verdict(pr)).toMatchObject({ state: "stale", erroredAt: "2099-01-01T09:45:05Z" });
    says("a-human", "@codex review", "2099-01-01T09:46:00Z");
    expect(verdict(pr).erroredAt).toBeUndefined();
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
    const run = (...args) => runGroup("node", [CLI, path("findings"), ...args], { encoding: "utf8" }).stdout;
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
