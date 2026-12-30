// The tick's reads of one topic's items on a backlog kept in the planning store (topic-items.ts, RISA-5272): a
// claim another machine pushed since the tick's one fetch is seen by a step about to rotate a topic. A temp bare
// repo stands in for the store. Names are fictional.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { gitInit } from "../test-support/git-init.mjs";
import { fast, remote, root, store, useStoreFixture } from "../test-support/private-store-fixture.mjs";
import { withTickMemo } from "../shared/tick-memo.ts";
import { landIdleStep } from "./step-land-idle.ts";
import { claimedItemsOf, storeNow, topicItemsNow } from "./topic-items.ts";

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

/** The land-idle step on a standing topic nudged and idle twice its window, its claims as the tick's store has them. */
const landIdle = (/** @type {boolean} */ dryRun) => {
  const now = Date.now();
  const ago = (/** @type {number} */ min) => new Date(now - min * 60_000).toISOString();
  const sessions = join(root, "loops", "sessions");
  const state = join(root, "loops", "state.json");
  const beats = join(root, "loops", ".heartbeat", "prd-jam");
  mkdirSync(sessions, { recursive: true });
  mkdirSync(beats, { recursive: true });
  const beat = { session: "prd-jam", pid: 4242, running: {}, firstAt: ago(200), lastEnd: ago(90) };
  writeFileSync(join(beats, "4242.json"), JSON.stringify({ ...beat, stoppedAt: ago(90) }));
  const started = ago(200);
  writeFileSync(
    state,
    JSON.stringify({ landIdle: { jam: { landedAt: started, since: "start", nudgedAt: 1 } } }),
  );
  const record = { pid: 4242, kind: "prd", topic: "jam", started, managed: true };
  const facts = {
    p: { main, sessions, state },
    g: {
      records: [{ name: "prd-jam", record, live: true }],
      facts: { now, rows: [{ topic: "jam", state: "running", flags: ["standing"], waiting: 0 }], asks: [] },
    },
    env: { ...process.env, RISA_RUN_LOG: join(root, "no-log.jsonl") },
    mode: { dryRun },
    handed: { sendNotices: () => {}, orderItems: () => ({ items: new Map(), unread: [] }) },
  };
  /** @type {string[]} */ const lines = [];
  const open = { drain: { state: "normal" }, gates: {} };
  const step = /** @type {any} */ (landIdleStep);
  step.step(facts, open, (/** @type {string} */ l) => lines.push(l));
  const kept = JSON.parse(readFileSync(state, "utf8")).landIdle.jam;
  return { said: lines.join("\n"), rotated: "rotatedAt" in kept };
};

it("reads the tick's own copy, and a claim pushed since once the store is fetched again", () => {
  const items = topicItemsNow(main, {
    sendNotices: () => {},
    orderItems: () => ({ items: new Map(), unread: [] }),
  });
  const claimed = claimedItemsOf(items);
  withTickMemo(() => {
    expect(storeNow(main)).toBe(true);
    push(backlog("in-progress", "prd/jam"));
    expect(claimed("jam")).toEqual([]);
    expect(storeNow(main)).toBe(true);
    expect(claimed("jam")).toEqual(["B-1"]);
  });
  expect(() => claimedItemsOf(() => null)("jam")).toThrow(/can't be read/);
});

it("an idle topic is rotated only on the store as it is then: not with an item claimed since, nor with it out of reach", () => {
  push(backlog("dropped"));
  withTickMemo(() => {
    expect(storeNow(main)).toBe(true);
    push(backlog("in-progress", "prd/jam"));
    // A dry run goes by the tick's copy and fetches nothing.
    expect(landIdle(true).said).toContain("would rotate jam");
    renameSync(remote, `${remote}.away`);
    expect(landIdle(false)).toEqual({ said: expect.stringContaining("couldn't be fetched"), rotated: false });
    renameSync(`${remote}.away`, remote);
    expect(landIdle(false)).toEqual({ said: expect.stringContaining("has work now"), rotated: false });
  });
});
