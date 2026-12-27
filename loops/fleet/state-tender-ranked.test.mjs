// The state tender's round (state-tender.ts run) and what its `ranked` scanner gives: on the hub in the
// round that connects, gone at the next publish for a project it no longer gives, and worked out afresh
// when the rest of the scan failed. The machine and its repos are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { connect, migrate } from "../store/hub-db.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { listFacts } from "./state-facts.ts";
import { run } from "./state-tender.ts";

/** @type {any} */ let db;
beforeAll(async () => {
  db = await connect("pglite:", { cache: true });
  await migrate(db);
});
afterAll(() => db?.end());

const factOf = (/** @type {string} */ key, /** @type {number} */ round) => ({
  kind: "asks-ranked",
  key,
  fact: { round },
});

/**
 * Rounds of a tender on MACHINE over two repos, one per entry of RANKED (what the scanner gives that round, or
 * throws); FAILING: the rounds whose own scan throws. Gives each round's ranked facts on the hub as
 * [key, round], the kinds there at the end, and the log.
 */
async function rounds(machine, ranked, { failing = [], hubUp = () => true } = {}) {
  const home = testTempDir("tender-ranked-");
  for (const name of ["bakery", "cellar"]) mkdirSync(join(home, name));
  const config = join(home, "machine.json");
  writeFileSync(
    config,
    JSON.stringify({ repos: ["bakery", "cellar"].map((n) => ({ path: join(home, n) })) }),
  );
  const env = {
    HOME: home,
    RISA_HUB_URL: "pglite:",
    RISA_MACHINE_CONFIG: config,
    RISA_MACHINE_NAME: machine,
    RISA_CLAUDE_BIN: "no-such-claude-for-the-test",
  };
  let clock = Date.parse("2026-12-20T09:00:00.000Z");
  let round = 0;
  /** @type {any[]} */
  const seen = [];
  const look = async () => {
    const { rows } = await listFacts(db, { machine, kind: "asks-ranked" });
    seen.push(rows.map((r) => [r.key, r.fact.round]));
  };
  const scanner = vi.fn(async () => {
    const given = ranked[round];
    if (given instanceof Error) throw given;
    return given;
  });
  await run(
    stubScanners({
      ranked: /** @type {any} */ (scanner),
      sessions: () => {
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
      },
    },
  );
  await look();
  const { rows } = await listFacts(db, { machine });
  const log = readFileSync(join(home, ".risa", "state-tender.log"), "utf8");
  return { seen, kinds: [...new Set(rows.map((r) => r.kind))], log, scanner, home };
}

it("is on the hub in the round that connects, given the repos, the machine and the round's time", async () => {
  const { seen, scanner, home } = await rounds("galley", [[factOf("bakery", 0)]]);
  expect(seen).toEqual([[["bakery", 0]]]);
  expect(scanner).toHaveBeenCalledTimes(1);
  const [given] = scanner.mock.calls[0];
  expect([...given.repos]).toEqual(["bakery", "cellar"].map((n) => [n, join(home, n)]));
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
  const { seen, kinds, scanner } = await rounds(
    "scullery",
    [[factOf("bakery", 0)], [factOf("bakery", 1)], []],
    { failing: [1, 2] },
  );
  expect(seen).toEqual([[["bakery", 0]], [["bakery", 1]], []]);
  expect(kinds).toContain("tender");
  // The time is the round's own, not the last good scan's.
  expect(scanner.mock.calls.map(([o]) => o.now - scanner.mock.calls[0][0].now)).toEqual([0, 5000, 10_000]);
});

it("that throws leaves no fact of its own, is logged once, and the others are still published", async () => {
  const boom = new Error("boom");
  const { seen, kinds, log } = await rounds("larder", [[factOf("bakery", 0)], boom, boom]);
  expect(seen).toEqual([[["bakery", 0]], [], []]);
  expect(kinds).toEqual(["tender"]);
  expect(log.split("the ranking failed: boom")).toHaveLength(2);
});

it("isn't asked without a connection, and holds nothing from before one was lost", async () => {
  const { seen, scanner } = await rounds("attic", [[], [factOf("bakery", 1)]], { hubUp: (n) => n > 0 });
  expect(scanner).toHaveBeenCalledTimes(1);
  expect(seen).toEqual([[], [["bakery", 1]]]);
});
