// The state tender's round (state-tender.ts run) and what its `ranked` scanner gives: on the hub in the
// round that connects, gone at the next publish for a project it no longer gives, and worked out afresh
// when the rest of the scan failed. The machine and its repos are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { connect } from "../store/hub-db.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { listFacts } from "./state-facts.ts";
import { tickSpan } from "../shared/tick-memo.ts";
import { run } from "./state-tender.ts";

const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
/** @type {any} */ let db;
/** @type {string} */ let url;
/** @type {string} */ let folder;
/** @type {() => Promise<void>} */ let drop;
beforeAll(async () => {
  folder = tempDir("tender-ranked-hub-");
  ({ url, drop } = await freshHub(join(folder, "hub")));
  db = await connect(url);
});
afterAll(async () => {
  await db?.end();
  await drop?.();
  removeTemp(folder);
});

const factOf = (/** @type {string} */ key, /** @type {number} */ round) => ({
  kind: "asks-ranked",
  key,
  fact: { round },
});

/**
 * Rounds of a tender on MACHINE over two repos, one per entry of RANKED (what the scanner gives that round, or
 * throws); SAID: the lines it logs each round; NAME: both repos' config name (none: no config); FAILING: the rounds whose own scan throws. Gives each round's ranked facts on the hub as
 * [key, round], the kinds there at the end, and the log.
 */
async function rounds(
  machine,
  ranked,
  { failing = [], hubUp = () => true, name = "", said = /** @type {string[][]} */ ([]) } = {},
) {
  const home = testTempDir("tender-ranked-");
  for (const folder of ["bakery", "cellar"]) {
    mkdirSync(join(home, folder));
    if (name) writeFileSync(join(home, folder, "risa.json"), JSON.stringify({ ...sample, name }));
  }
  const config = join(home, "machine.json");
  writeFileSync(
    config,
    JSON.stringify({ repos: ["bakery", "cellar"].map((n) => ({ path: join(home, n) })) }),
  );
  const env = {
    HOME: home,
    RISA_HUB_URL: url,
    RISA_HUB_CONNECT_SECS: process.env.RISA_HUB_CONNECT_SECS, // stretched for the load (RISA-5674)
    RISA_MACHINE_CONFIG: config,
    RISA_MACHINE_NAME: machine,
    RISA_CLAUDE_BIN: "no-such-claude-for-the-test",
  };
  let clock = Date.parse("2026-12-20T09:00:00.000Z");
  let round = 0;
  /** @type {any[]} */
  const seen = [];
  /** The clock at each round's start, from the first. */
  const starts = [0];
  const look = async () => {
    const { rows } = await listFacts(db, { machine, kind: "asks-ranked" });
    seen.push(rows.map((r) => [r.key, r.fact.round]));
  };
  /** The mark of the open round at each scan and each ranking, in order. @type {(object | null)[]} */
  const marks = [];
  const scanner = vi.fn(async (/** @type {any} */ { log }) => {
    marks.push(tickSpan());
    for (const line of said[round] ?? []) log(line);
    const given = ranked[round];
    if (given instanceof Error) throw given;
    return given;
  });
  await run(
    stubScanners({
      ranked: /** @type {any} */ (scanner),
      sessions: () => {
        marks.push(tickSpan());
        if (failing.includes(round)) throw new Error("no process table");
        return [];
      },
    }),
    {
      env,
      now: () => clock,
      connect: async () => {
        if (!hubUp(round)) throw new Error("no answer");
        return { ...db, end: async () => {} };
      },
      rounds: ranked.length,
      sleep: async (ms) => {
        await look();
        round++;
        clock += ms;
        starts.push((starts.at(-1) ?? 0) + ms);
      },
    },
  );
  await look();
  const { rows } = await listFacts(db, { machine });
  const log = readFileSync(join(home, ".risa", "state-tender.log"), "utf8");
  return { seen, kinds: [...new Set(rows.map((r) => r.kind))], log, scanner, home, starts, marks };
}

it("shares one round's reads with the scan, never the round before's (RISA-5652)", async () => {
  const marks = await rounds("galley", [[], []]).then(({ marks }) => marks);
  expect(marks).toHaveLength(4);
  const [scan, rank, nextScan, nextRank] = marks;
  expect(scan).not.toBeNull();
  expect([rank === scan, nextRank === nextScan, nextScan === scan]).toEqual([true, true, false]);
  expect(tickSpan()).toBeNull();
});

it("is on the hub in the round that connects, given the repos, the machine and the round's time", async () => {
  const { seen, scanner, home } = await rounds("galley", [[factOf("bakery", 0)]]);
  expect(seen).toEqual([[["bakery", 0]]]);
  expect(scanner).toHaveBeenCalledTimes(1);
  const [given] = scanner.mock.calls[0];
  expect(given.checkouts).toEqual(["bakery", "cellar"].map((n) => [n, join(home, n)]));
  expect(given).toMatchObject({ machine: "galley", now: Date.parse("2026-12-20T09:00:00.000Z") });
});

it("drops a project the scanner no longer gives at the next round, another's staying", async () => {
  const both = [factOf("bakery", 0), factOf("cellar", 0)];
  const { seen } = await rounds("pantry", [both, [factOf("cellar", 0)], both]);
  expect(seen).toEqual([
    [
      ["bakery", 0],
      ["cellar", 0],
    ],
    [["cellar", 0]],
    [
      ["bakery", 0],
      ["cellar", 0],
    ],
  ]);
});

it("is worked out afresh in a round whose own scan failed, the last facts kept beside it", async () => {
  const { seen, kinds, scanner, starts } = await rounds(
    "scullery",
    [[factOf("bakery", 0)], [factOf("bakery", 1)], []],
    { failing: [1, 2] },
  );
  expect(seen).toEqual([[["bakery", 0]], [["bakery", 1]], []]);
  expect(kinds).toContain("tender");
  // The time is the round's own, not the last good scan's.
  expect(scanner.mock.calls.map(([o]) => o.now - scanner.mock.calls[0][0].now)).toEqual(starts);
});

it("that throws leaves no fact of its own, is logged once, and the others are still published", async () => {
  const boom = new Error("boom");
  const { seen, kinds, log } = await rounds("larder", [[factOf("bakery", 0)], boom, boom]);
  expect(seen).toEqual([[["bakery", 0]], [], []]);
  expect(kinds).toEqual(["dispatcher", "tender"]);
  expect(log.split("the ranking failed: boom")).toHaveLength(2);
});

it("logs a project's unchanged line once while another's changes each round, and again once it was gone", async () => {
  const said = [
    ["bakery: left out", "cellar: try 1"],
    ["bakery: left out", "cellar: try 2"],
    ["cellar: try 3"],
    ["bakery: left out", "cellar: try 3"],
  ];
  const { log } = await rounds(
    "brewhouse",
    said.map(() => []),
    { said },
  );
  const lines = log.split("\n").flatMap((l) => l.match(/(?:bakery|cellar): .*$/) ?? []);
  expect(lines).toEqual([
    "bakery: left out",
    "cellar: try 1",
    "cellar: try 2",
    "cellar: try 3",
    "bakery: left out",
  ]);
});

it("isn't asked without a connection, and holds nothing from before one was lost", async () => {
  const { seen, scanner } = await rounds("attic", [[], [factOf("bakery", 1)]], { hubUp: (n) => n > 0 });
  expect(scanner).toHaveBeenCalledTimes(1);
  expect(seen).toEqual([[], [["bakery", 1]]]);
});

it("is given both of two checkouts of one name", async () => {
  const { scanner, home } = await rounds("cellarage", [[]], { name: "bakery" });
  const [given] = scanner.mock.calls[0];
  expect(given.checkouts).toEqual(["bakery", "cellar"].map((n) => ["bakery", join(home, n)]));
});
