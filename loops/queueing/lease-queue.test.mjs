// The waiters' order (./lease-queue.ts) against its second copy, loops/lease.sh's lease_waiter_ahead, which decides
// the takes until the lease core is rebuilt here (RISA-4798): both read the same marks, for the same taker.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LEASE_SH } from "../checks/lease.ts";
import { runShort, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { loadRunsFull, waitersAhead } from "./lease-queue.ts";
import { listLeases } from "./leases.ts";

const SLOTS = 2;
const SOURCED = `source "$1"
lease_waiting=$2/me lease_waiting_key=$3 lease_pid=$4 lease_load_run=$5
shift 5
for d in "$@"; do ! lease_waiter_ahead oven "$d" || echo "\${d##*/}"; done`;

/** What a queue key says, SECS from now. @param {number} secs */
const at = (secs) => `${Math.floor(Date.now() / 1000) + secs}000000005`;

it("puts the same waiters ahead of a taker as lease.sh does", () => {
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
    landing: { order: at(-10), expect: 900, priority: 1 },
    load: { order: at(-90), expect: 20, load: 1 },
    long: { order: at(-90), expect: 900 },
    short: { order: at(-10), expect: 100 },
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
    const here = waitersAhead(leases, my, rule).map((l) => l.path.slice(waiting.length + 1)).sort(); // prettier-ignore
    const dirs = Object.keys(waiters).map((w) => join(waiting, w));
    const args = [LEASE_SH, waiting, me.order, String(me.pid), me.load ? "1" : "", ...dirs];
    const shell = runShort("bash", ["-c", SOURCED, "ahead", ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        RISA_LEASE_ROOT: root,
        RISA_MACHINE_CONFIG: "",
        RISA_OVEN_SLOTS: String(SLOTS),
        RISA_LEASE_EXPECT: String(me.expect),
        RISA_LEASE_PRIORITY: me.priority ? "1" : "",
      },
    });
    expect(shell.stderr).toBe("");
    expect(shell.stdout.split("\n").filter(Boolean).sort()).toEqual(here);
    return here;
  };

  expect(ahead({})).toEqual(["aged", "landing", "load", "short", "tie"]);
  expect(ahead({ expect: 1000 })).toEqual(["aged", "landing", "load", "long", "short", "tie", "unsaid"]);
  expect(ahead({ order: at(-800) })).toEqual(["landing"]);
  expect(ahead({ priority: 1 })).toEqual([]);
  // Load runs hold all they may: one that waits is ahead of another load run alone (RISA-2611).
  record(join(root, "oven", "1"), { load: 1 });
  expect(ahead({})).toEqual(["aged", "landing", "short", "tie"]);
  expect(ahead({ load: 1 })).toEqual(["aged", "landing", "load", "short", "tie"]);
});
