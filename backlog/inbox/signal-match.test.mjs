// The watch's match: a report carrying a `[signal <key>]` tag finds the item
// whose title or notes carry the same tag, open, landed or archived.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as inboxFmt from "./inbox-format.ts";
import { runGroup, testTempDir } from "../../loops/test-support/test-temp.mjs";
import { FORM } from "../test-form.mjs";

const CLI = new URL("../../loops/commands/backlog-front.ts", import.meta.url).pathname;
const it_ = (id, title, extra = {}) => ({ id, title, status: "triaged", prd: "topic", notes: "", ...extra });

describe("similarItems with a signal tag", () => {
  const tagged = it_("B-4", "Nightly export stalls", {
    status: "landed",
    notes: "- Filed (2026-11-02, backlog): check stopped on its limit [signal check-limit:quick]",
  });

  it("ranks an item whose notes carry the tag first, scored 1, though its title shares no words", () => {
    const items = [it_("B-1", "The quick check stopped on its budget limit"), tagged];
    const matches = inboxFmt.similarItems(
      FORM,
      "The quick check stopped on its budget limit [signal check-limit:quick]",
      items,
    );
    expect(matches.map((m) => [m.id, m.score])).toEqual([
      ["B-4", 1],
      ["B-1", expect.any(Number)],
    ]);
    expect(matches[1].score).toBeLessThan(1);
  });

  it("matches the tag in a title too", () => {
    const items = [it_("B-7", "Job lost [signal job-lost:nightly-export]")];
    expect(inboxFmt.similarItems(FORM, "Something else [signal job-lost:nightly-export]", items)).toEqual([
      expect.objectContaining({ id: "B-7", score: 1 }),
    ]);
  });

  it("doesn't match a different key, nor a key that only begins the same", () => {
    const items = [tagged, it_("B-5", "Other", { notes: "- seen [signal check-limit:quick-extra]" })];
    expect(inboxFmt.similarItems(FORM, "A check stopped [signal check-limit:slice]", items)).toEqual([]);
    expect(
      inboxFmt.similarItems(FORM, "A check stopped [signal check-limit:quick]", items).map((m) => m.id),
    ).toEqual(["B-4"]);
  });

  it("scores text with no tag as before, notes unread", () => {
    const items = [tagged, it_("B-2", "Calendar export drops the time zone")];
    expect(inboxFmt.similarItems(FORM, "check stopped on its limit", items)).toEqual([]);
    const plain = inboxFmt.similarItems(FORM, "Calendar export drops time zones", items);
    const withoutNotes = inboxFmt.similarItems(
      FORM,
      "Calendar export drops time zones",
      items.map(({ notes: _n, ...i }) => i),
    );
    expect(plain).toEqual(withoutNotes);
    expect(plain.map((m) => m.id)).toEqual(["B-2"]);
  });
});

describe("backlog similar with a signal tag", () => {
  it("lists a landed item and an archived item carrying the tag", () => {
    const repo = join(realpathSync(testTempDir("signal-match-")), "repo");
    const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
    execFileSync("git", ["init", "-q", "-b", "dev", repo]);
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    mkdirSync(join(repo, "plans"));
    const tag = "[signal flake:lib/calendar.test.mjs]";
    writeFileSync(
      join(repo, "plans/backlog.md"),
      "# Backlog\n\n## Items\n\n### B-1 · bug · Weekly summary skips Sundays\n\n" +
        `- status: landed\n- prd: summary\n- owner:\n- commit: abc1234\n\n- Filed (2026-11-01, backlog): flaky ${tag}\n` +
        "\n### B-3 · feature · Family photo album\n\n- status: inbox\n- prd:\n- owner:\n- commit:\n",
    );
    writeFileSync(
      join(repo, "plans/backlog-archive.md"),
      "# Backlog archive\n\n## Items\n\n### B-2 · bug · Reminder email arrives late\n\n" +
        `- status: live\n- prd:\n- owner:\n- commit: def5678\n\n- Noted (2026-10-20, backlog): seen again ${tag}\n`,
    );
    git("add", ".");
    git("commit", "-q", "-m", "init");
    const r = runGroup("node", [CLI, "similar", `A test file flaked ${tag}`], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, BACKLOG_BY: "" },
    });
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe(
      "B-1  landed  summary  Weekly summary skips Sundays\n" +
        "B-2  live (archived)  no topic  Reminder email arrives late\n",
    );
  });
});
