// queueing's one reader of lease files, over real files and processes in a temp folder: who counts
// as alive, what a list holds, and who gets a lease its holder lets go of.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runShort, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { leaseRoot } from "../shared/lease-root.ts";
import { dropDeadMarks, dropStale, leaseLine, letGo, listLeases } from "./leases.ts";

let root, loops, kinds;
const ENV = {};

beforeEach(() => {
  loops = testTempDir("leases-");
  root = join(loops, ".lease");
  kinds = join(loops, "kinds.json");
  writeFileSync(
    kinds,
    JSON.stringify({
      oven: { slots: 2, dirEnv: "OVENS", oldDir: ".oven", oldDirEnv: "OLD_OVENS" },
      mixer: {},
    }),
  );
});

/** Writes the record FIELDS as DIR's name file. */
const record = (dir, fields) => {
  mkdirSync(dir, { recursive: true });
  const lines = Object.entries({ kind: "oven", worktree: "bakery", check: "bake", ...fields });
  writeFileSync(join(dir, "name"), lines.map(([k, v]) => `${k}=${v}\n`).join(""));
  return dir;
};
const slot = (n) => join(root, "oven", String(n));
const read = (extra = {}) => listLeases(root, { kinds, env: ENV, ...extra });
const nameOf = (dir) => readFileSync(join(dir, "name"), "utf8");

/** A live process, with the start time ps prints for it. */
const running = () => {
  const { pid } = spawnGroup("cat", [], { stdio: ["pipe", "ignore", "ignore"] });
  const env = { ...process.env, LC_ALL: "C" };
  const ps = runShort("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env });
  return { pid, cmd: "cat", pstart: ps.stdout.trim().split(/\s+/).join(" ") };
};
const deadPid = () => runShort("true", []).pid;

describe("leases of several projects (RISA-5771)", () => {
  const at = (/** @type {string} */ main) => listLeases({ main, root }, { kinds, env: ENV });

  it("are all listed, another project's named with it, one that records none taken as the asker's", () => {
    record(slot(1), { pid: process.pid, main: "/work/cafe" });
    record(slot(2), { pid: process.pid, main: "/work/mill" });
    record(slot(3), { pid: process.pid });
    expect(at("/work/cafe").map((l) => l.project)).toEqual([null, "mill", null]);
    expect(at("/work/cafe").map((l) => leaseLine(l).split(":")[0])).toEqual(["bakery", "mill/bakery", "bakery"]); // prettier-ignore
    expect(at("/work/mill").map((l) => l.project)).toEqual(["cafe", null, null]);
  });

  it("are in one folder beside the machine config, in the checkout's own with none, and where RISA_LEASE_ROOT says", () => {
    const [cafe, mill] = ["/work/cafe", "/work/mill"];
    expect(leaseRoot(cafe, { HOME: "/home/sam" })).toBe("/home/sam/.risa/leases");
    expect(leaseRoot(mill, { HOME: "/home/sam" })).toBe("/home/sam/.risa/leases");
    expect(leaseRoot(mill, { HOME: "/home/sam", RISA_MACHINE_CONFIG: "/etc/r/machine.json" })).toBe("/etc/r/leases"); // prettier-ignore
    expect(leaseRoot(cafe, { RISA_MACHINE_CONFIG: "" })).toBe("/work/cafe/.loops/.lease");
    expect(leaseRoot(cafe, { RISA_LEASE_ROOT: "/elsewhere" })).toBe("/elsewhere");
  });
});

describe("who is alive", () => {
  it("is a holder whose pid runs as the process it recorded, never a dead or reused pid", () => {
    const live = running();
    record(slot(1), live);
    record(slot(2), { pid: deadPid(), cmd: "cat", pstart: live.pstart });
    record(slot(3), { ...live, pstart: "Mon Jan 1 00:00:00 2001" });
    record(slot(4), { ...live, cmd: "another-program" });
    expect(read().map((l) => [l.slot, l.alive])).toEqual([
      [1, true],
      [2, false],
      [3, false],
      [4, false],
    ]);
  });

  it("judges a hand-written lease with no cmd or pstart by its pid alone", () => {
    record(slot(1), { pid: process.pid });
    record(slot(2), { pid: deadPid() });
    expect(read().map((l) => l.alive)).toEqual([true, false]);
  });

  it("counts a slot with no record yet as being taken for a minute, then as left behind", () => {
    mkdirSync(slot(1), { recursive: true });
    mkdirSync(slot(2), { recursive: true });
    const past = new Date(Date.now() - 90_000);
    utimesSync(slot(2), past, past);
    expect(read()).toMatchObject([
      { slot: 1, recorded: false, alive: true },
      { slot: 2, recorded: false, alive: false },
    ]);
  });
});

describe("the list", () => {
  it("holds holders, joiners and waiters of every kind, each with what it recorded", () => {
    const pid = process.pid;
    record(slot(1), { pid, started: 1000, expect: 300, group: "bakery" });
    record(join(slot(1), "joined", String(pid)), { pid, check: "ice" });
    record(join(root, "oven", ".waiting", String(pid)), { pid, worktree: "cafe" });
    record(join(root, "stand", "1"), { kind: "stand", pid });
    mkdirSync(join(root, "oven", ".take"));
    expect(read()).toMatchObject([
      { role: "holder", kind: "oven", slot: 1, worktree: "bakery", label: "bake", started: 1000, expect: 300, group: "bakery" }, // prettier-ignore
      { role: "joiner", kind: "oven", slot: 1, label: "ice", expect: null },
      { role: "waiter", kind: "oven", slot: null, worktree: "cafe" },
      { role: "holder", kind: "stand", slot: 1 },
    ]);
    expect(read({ only: ["stand"] })).toHaveLength(1);
  });

  it("reads those running without a lease when asked, and drops the marks of the dead alone", () => {
    const mark = (folder, pid, fields) => record(join(root, "oven", folder, String(pid)), { pid, ...fields });
    const gone = deadPid();
    const order = "1800000000000000005";
    mark(".unleased", process.pid, { from: 0 });
    mark(".waiting", process.pid, { order, priority: 1, taking: 1, load: 1 });
    mark(".unleased", gone, { from: 7 });
    mark(".waiting", gone, { started: 1000 });
    record(slot(1), { pid: gone, from: 42 });
    expect(read().filter((l) => l.role === "unleased")).toEqual([]);
    const all = read({ unleased: true });
    expect(all.find((l) => l.role === "waiter" && l.alive)).toMatchObject({ order: [1800000000, 5], priority: true, taking: true, loadRun: true }); // prettier-ignore
    expect(all.find((l) => l.role === "waiter" && !l.alive)).toMatchObject({ order: [1000, 0], priority: false, taking: false }); // prettier-ignore
    dropDeadMarks(all);
    expect(read({ unleased: true }).map((l) => [l.role, l.from, l.alive])).toEqual([
      ["holder", 42, false],
      ["waiter", null, true],
      ["unleased", 0, true],
    ]);
  });

  it("reads the old folder's holders, unless the leases were moved", () => {
    const old = record(join(loops, ".oven", "2"), { pid: process.pid });
    expect(read()).toMatchObject([{ slot: 2, path: old, old: true, alive: true }]);
    expect(read({ env: { RISA_LEASE_ROOT: root } })).toEqual([]);
    expect(read({ env: { RISA_LEASE_ROOT: root, OLD_OVENS: join(loops, ".oven") } })).toHaveLength(1);
  });

  it("follows a kind whose folder was moved, and is empty with no leases at all", () => {
    expect(read()).toEqual([]);
    const moved = join(loops, "elsewhere");
    record(join(moved, "1"), { pid: process.pid });
    expect(read({ env: { OVENS: moved } })).toMatchObject([{ kind: "oven", slot: 1, old: false }]);
  });
});

describe("letting go", () => {
  const joined = (dir, fields) => record(join(dir, "joined", String(fields.pid)), fields);

  it("hands a lease to a live joiner, past a dead one, keeping what the lease itself recorded", () => {
    const holder = running();
    const dir = record(slot(1), { ...holder, group: "bakery", started: 1000, from: 42 });
    joined(dir, { pid: deadPid(), cmd: "cat", check: "gone" });
    joined(dir, { pid: process.pid, check: "ice" });
    expect(letGo({ path: dir, pid: holder.pid })).toBe("handed");
    expect(read()).toMatchObject([{ role: "holder", pid: process.pid, label: "ice", started: 1000, group: "bakery" }]); // prettier-ignore
    expect(nameOf(dir)).toContain("from=42\n");
    // No joiner, no name moved aside and no mutex is left.
    expect(readdirSync(dir).sort()).toEqual(["joined", "name"]);
    expect(readdirSync(join(dir, "joined"))).toEqual([]);
    expect(readdirSync(join(root, "oven"))).toEqual(["1"]);
  });

  it("removes a lease nobody joined, and keeps one another has taken since", () => {
    const dir = record(slot(1), { pid: process.pid });
    expect(letGo({ path: dir, pid: process.pid + 1 })).toBe("kept");
    expect(letGo({ path: dir, pid: process.pid })).toBe("removed");
    expect(existsSync(dir)).toBe(false);
    expect(letGo({ path: dir, pid: process.pid })).toBe("removed");
  });

  it("drops a dead holder's lease, or hands it on, and never a live one's", () => {
    record(slot(1), { pid: deadPid() });
    record(slot(2), { pid: deadPid(), group: "bakery" });
    joined(slot(2), { pid: process.pid });
    record(slot(3), { pid: process.pid });
    expect([1, 2, 3].map((n) => dropStale(slot(n)))).toEqual(["removed", "handed", "kept"]);
    expect(read()).toMatchObject([
      { slot: 2, pid: process.pid },
      { slot: 3, pid: process.pid },
    ]);
  });

  it("leaves a lease, dead or live, while another of its group holds the group's mutex", () => {
    record(slot(1), { pid: deadPid(), group: "bakery" });
    record(slot(2), { pid: process.pid, group: "bakery" });
    mkdirSync(join(root, "oven", ".group-bakery"));
    expect(dropStale(slot(1), { groupWaitMs: 100 })).toBe("kept");
    expect(letGo({ path: slot(2), pid: process.pid }, { groupWaitMs: 100 })).toBe("kept");
    expect(read().map((l) => l.slot)).toEqual([1, 2]);
  });

  it("finishes a hand-over its holder was killed in, with the lease's whole record", () => {
    const dir = record(slot(1), { pid: deadPid(), group: "bakery", started: 1000 });
    joined(dir, { pid: process.pid });
    renameSync(join(dir, "name"), join(dir, "name.released"));
    const past = new Date(Date.now() - 90_000);
    utimesSync(dir, past, past);
    expect(dropStale(dir)).toBe("handed");
    expect(read()).toMatchObject([{ pid: process.pid, worktree: "bakery", group: "bakery", started: 1000 }]);
  });

  it("leaves a dead lease another is taking over, but not behind a mutex a killed one left", () => {
    record(slot(1), { pid: deadPid() });
    const mutex = join(root, "oven", ".takeover");
    mkdirSync(mutex);
    expect(dropStale(slot(1))).toBe("kept");
    const past = new Date(Date.now() - 40_000);
    utimesSync(mutex, past, past);
    expect(dropStale(slot(1))).toBe("removed");
    expect(existsSync(mutex)).toBe(false);
  });
});
