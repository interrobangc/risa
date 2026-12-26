// The tick's reads of one topic's items on a backlog kept in the planning store (topic-items.ts, RISA-5272): a
// claim another machine pushed since the tick's one fetch is seen by a step that asks for the claims. A temp bare
// repo stands in for the store. Names are fictional.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { gitInit } from "../test-support/git-init.mjs";
import { fast, remote, root, store, useStoreFixture } from "../test-support/private-store-fixture.mjs";
import { withTickMemo } from "../shared/tick-memo.ts";
import { claimedItemsOf, topicItemsNow } from "./topic-items.ts";

useStoreFixture();

const FILE = "sample/backlog.md";
const backlog = (/** @type {string} */ status, owner = "") =>
  "# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n" +
  `| \`jam\` | standing | — | — | small |\n\n## Items\n\n### B-1 · bug · Lid sticks\n\n- status: ${status}\n- prd: jam\n- owner: ${owner}\n- commit:\n`;
const push = (/** @type {string} */ text) =>
  store("other").writeFiles([FILE], () => ({ [FILE]: text }), "x", fast);

/** @type {string} */ let main;
beforeEach(() => {
  main = join(root, "repo");
  mkdirSync(main);
  gitInit(["-q", "-b", "dev", main]);
  const config = join(main, "risa.json");
  const inbox = { repo: remote, planning: true };
  writeFileSync(
    config,
    JSON.stringify({ ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name: "sample", inbox }),
  );
  vi.stubEnv("RISA_CONFIG", config);
  vi.stubEnv("RISA_INBOX_STORE", join(root, "clones-here"));
  onTestFinished(() => void vi.unstubAllEnvs());
  push(backlog("triaged"));
});

it("sees a claim pushed since the tick's fetch, and with the store out of reach says nothing is known", () => {
  const items = topicItemsNow(main, () => {});
  withTickMemo(() => {
    expect(claimedItemsOf(items, main)("jam")).toEqual([]);
    push(backlog("in-progress", "prd/jam"));
    // The tick's own read is the copy it fetched; the claims' is the store's now.
    expect(items("jam")).toEqual([expect.objectContaining({ id: "B-1", status: "triaged" })]);
    expect(claimedItemsOf(items, main)("jam")).toEqual(["B-1"]);
    renameSync(remote, `${remote}.away`);
    expect(() => claimedItemsOf(items, main)("jam")).toThrow(/can't be read/);
  });
});
