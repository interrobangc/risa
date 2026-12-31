import { describe, expect, it } from "vitest";
import { findingsCommand, findingsFrom, lastMerged, noteOf, statsOf } from "./coderabbit-findings.ts";

const bot = { login: "coderabbitai[bot]" };
const other = { login: "sample-dev" };

const comments = [
  {
    id: 9001,
    user: bot,
    path: "src/sample.ts",
    line: 12,
    html_url: "https://example.test/sample/pull/41#discussion_r9001",
    body: "_⚠️ Potential issue_ | _🟠 Major_\n\n**The sample loop skips its last entry.**\n\nmore",
  },
  { id: 9002, user: other, path: "src/sample.ts", line: 3, body: "looks fine" },
  { id: 9005, user: bot, path: "src/sample.ts", line: 12, in_reply_to_id: 9001, body: "Thanks, resolved." },
  {
    id: 9003,
    user: bot,
    path: "src/other.ts",
    line: null,
    original_line: 7,
    html_url: "https://example.test/sample/pull/41#discussion_r9003",
    body: "_🧹 Nitpick_ | _🔵 Trivial_\n\n**Rename the sample helper.**",
  },
  {
    id: 9004,
    user: bot,
    path: "src/third.ts",
    line: 40,
    html_url: "https://example.test/sample/pull/41#discussion_r9004",
    body: '<!-- coderabbit-ai-generated:v1 -->\n\n**<picture><img src="minor-16.svg" alt=""></picture> Minor** · **Functional Correctness**\n\n**Check the sample count.**\n\nmore',
  },
];

describe("coderabbit findings", () => {
  it("gives one finding per CodeRabbit inline comment and ignores others'", () => {
    const found = findingsFrom(41, JSON.stringify(comments));
    expect(found.map((f) => f.id)).toEqual([9001, 9003, 9004]);
    expect(found[0]).toMatchObject({ pr: 41, path: "src/sample.ts", line: 12, severity: "major" });
    expect(found[1]).toMatchObject({ line: 7, severity: "trivial" });
    expect(found[2]).toMatchObject({ severity: "minor", title: "Check the sample count." });
    // gh --paginate --jq '.[]' gives one object a line
    const ndjson = comments.map((c) => JSON.stringify(c)).join("\n");
    expect(findingsFrom(41, ndjson).map((f) => f.id)).toEqual([9001, 9003, 9004]);
  });

  it("picks the last PRs by merge time, not creation", () => {
    const prs = [
      { number: 50, mergedAt: "2026-01-02T10:00:00Z" },
      { number: 49, mergedAt: "2026-01-05T10:00:00Z" },
      { number: 48, mergedAt: "2026-01-04T10:00:00Z" },
    ];
    expect(lastMerged(prs, 2)).toEqual([49, 48]);
  });

  it("files only comments not already filed, keyed by the comment's id", () => {
    const [first] = findingsFrom(41, JSON.stringify(comments));
    const items = [{ id: "RISA-1", status: "triaged", notes: `- 2026-01-02 (x): ${noteOf(first)}` }];
    const added = [];
    const backlog = (args) => {
      if (args[0] === "list") return { status: 0, stdout: JSON.stringify(items), stderr: "" };
      added.push(args);
      return { status: 0, stdout: "RISA-2", stderr: "" };
    };
    const run = () => ({ ok: true, out: JSON.stringify(comments) });
    findingsCommand(["--pr", "41"], { run, backlog });
    expect(added).toEqual([]);
    findingsCommand(["--pr", "41", "--file"], { run, backlog });
    expect(added).toHaveLength(2);
    const add = added[0];
    expect(add.slice(0, 2)).toEqual(["add", "bug"]);
    expect(add[add.indexOf("--prd") + 1]).toBe("fixes-bug-later");
    expect(add[add.indexOf("--status") + 1]).toBe("triaged");
    expect(add[add.indexOf("--note") + 1]).toContain("coderabbit-comment:9003");
    // In the topic the project's config names (RISA-4756).
    findingsCommand(["--pr", "41", "--file"], { run, backlog, topic: "sample-findings" });
    expect(added.at(-1)).toContain("sample-findings");
  });

  it("counts filed, fixed and dismissed findings of PRs merged in the window", () => {
    const prs = [
      { number: 41, reviews: [{ author: { login: "coderabbitai" }, state: "COMMENTED" }] },
      { number: 42, reviews: [{ author: other, state: "APPROVED" }] },
    ];
    const note = (id, pr) => `- n: (coderabbit-comment:${id} pr:#${pr})`;
    const items = [
      { id: "RISA-1", status: "landed", notes: note(1, 41) },
      { id: "RISA-2", status: "dropped", notes: note(2, 41) },
      { id: "RISA-3", status: "triaged", notes: note(3, 42) },
      { id: "RISA-4", status: "done", notes: note(4, 30) }, // its PR merged before the window
      { id: "RISA-5", status: "done", notes: "no finding" },
    ];
    expect(statsOf(prs, items)).toEqual({ merged: 2, reviewed: 1, filed: 3, fixed: 1, dismissed: 1 });
  });
});
