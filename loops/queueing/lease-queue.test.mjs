// The waiters' order (./lease-queue.ts), over the marks the waiters write.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runShort, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { loadRunsFull, waitersAhead } from "./lease-queue.ts";
import { listLeases } from "./leases.ts";

const SLOTS = 2;
/** What a queue key says, SECS from now. @param {number} secs */
const at = (secs) => `${Math.floor(Date.now() / 1000) + secs}000000005`;

it("puts waiters ahead of a taker by priority, age, how short they are, then their turn", () => {
  const root = testTempDir("lease-queue-");
  const waiting = join(root, "oven", ".waiting");
  const kinds = join(root, "kinds.json");
  writeFileSync(kinds, "{}");
  const record = (/** @type {string} */ dir, /** @type {object} */ fields) => {
    mkdirSync(dir, { recursive: true });
    const all = Object.entries({
      kind: "oven",
      pid: process.pid,
      worktree: "bakery",
      project: null,
      check: "bake",
      ...fields,
    });
    writeFileSync(join(dir, "name"), all.map(([k, v]) => `${k}=${v}\n`).join(""));
  };
  const cat = () => Number(spawnGroup("cat", [], { stdio: ["pipe", "ignore", "ignore"] }).pid);
  const pids = [cat(), cat()].sort((a, b) => a - b);
  const mine = { pid: pids[1], order: at(-60), expect: 300 };
  const waiters = {
    aged: { order: at(-700), expect: 900 },
    dead: { pid: runShort("true", []).pid, order: at(-90), expect: 10 },
    keyless: { expect: 10 },
    // Queued in the taker's second, after it, though its pid is lower.
    later: { ...mine, pid: pids[0], order: mine.order.replace(/5$/, "9") },
    landing: { order: at(-10), expect: 900, priority: 1 },
    load: { order: at(-90), expect: 20, load: 1 },
    long: { order: at(-90), expect: 900 },
    short: { order: at(-10), expect: 240 },
    taking: { order: at(-90), expect: 10, taking: 1 },
    tie: { ...mine, pid: pids[0] },
    unsaid: { order: at(-90) },
  };
  for (const [name, fields] of Object.entries(waiters)) record(join(waiting, name), fields);

  const ahead = (/** @type {object} */ taker) => {
    const me = { ...mine, ...taker };
    record(join(waiting, "me"), me);
    const leases = listLeases(root, { kinds, env: {} });
    const my = leases.find((l) => l.path === join(waiting, "me"));
    if (!my) throw new Error("the taker's own mark isn't listed");
    const rule = { passSecs: 600, expectSecs: 600, loadFull: loadRunsFull(leases, SLOTS), now: Date.now() };
    return waitersAhead(leases, my, rule).map((l) => l.path.slice(waiting.length + 1)).sort(); // prettier-ignore
  };

  expect(ahead({})).toEqual(["aged", "landing", "load", "short", "tie"]);
  expect(ahead({ expect: 1000 })).toEqual([
    "aged",
    "landing",
    "later",
    "load",
    "long",
    "short",
    "tie",
    "unsaid",
  ]);
  expect(ahead({ order: at(-800) })).toEqual(["landing"]);
  expect(ahead({ priority: 1 })).toEqual([]);
  // Load runs hold all they may: one that waits is ahead of another load run alone (RISA-2611).
  record(join(root, "oven", "1"), { load: 1 });
  expect(ahead({})).toEqual(["aged", "landing", "short", "tie"]);
  expect(ahead({ load: 1 })).toEqual(["aged", "landing", "load", "short", "tie"]);
});
