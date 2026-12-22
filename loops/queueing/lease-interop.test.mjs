// An older release's lease.sh and this one on one lease root: a worktree that hasn't synced still
// runs the old script, and Caretook writes a lease by hand. The old one is unpacked from its tag, so
// the clone needs its tags: a missing one fails here, never skips. Tests ./lease.ts through lease.sh.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  SLOW,
  cli,
  dir,
  hold,
  holdLine,
  root,
  start,
  until,
  useLeaseFixture,
} from "../test-support/lease-fixture.ts";
import { runGroup } from "../test-support/test-temp.mjs";

/** The last release whose lease.sh was the whole lease core. */
const OLD = "v0.34.4";
const REPO = new URL("../..", import.meta.url).pathname;

useLeaseFixture();

describe(`leases shared with ${OLD}`, SLOW, () => {
  /** @type {string} */
  let old;
  beforeAll(() => {
    const at = join(root, "old");
    mkdirSync(at);
    const script = 'set -o pipefail; git -C "$1" archive "$2" loops | tar -x -C "$3"';
    const r = runGroup("bash", ["-c", script, "unpack", REPO, OLD, at], { encoding: "utf8" });
    expect(r.status, `${OLD} can't be unpacked (git fetch --tags): ${r.stderr}`).toBe(0);
    old = join(at, "loops/lease.sh");
  });

  /** Kind KIND's settings: one slot. @param {string} kind */
  const one = (kind) => ({ [`RISA_${kind.toUpperCase()}_SLOTS`]: "1" });
  const ways = /** @type {[string, () => string | undefined, () => string | undefined][]} */ ([
    ["the new one waits behind the old", () => old, () => undefined],
    ["the old one waits behind the new", () => undefined, () => old],
  ]);

  it.each(ways)(
    "never hold more than the slots between them, in queue order: %s",
    async (_, first, second) => {
      const kind = first() ? "mixa" : "mixb";
      const extra = one(kind);
      const a = await hold(kind, "first", extra, first());
      const b = start(["hold", kind, "--label", "second"], extra, second());
      await until(() => b.err.includes(`All 1 ${kind} leases are taken; waiting`));
      // Queued last, and polling fastest: it sees the freed slot first, and leaves it to the one ahead.
      const c = start(["hold", kind, "--label", "third"], { ...extra, RISA_LEASE_POLL: "0.05" }, first());
      await until(() => c.err.includes(`All 1 ${kind} leases are taken; waiting`));
      expect([holdLine(b), holdLine(c)]).toEqual([null, null]);
      a.child.stdin.end();
      await until(() => holdLine(b));
      expect(holdLine(c)).toBeNull();
      b.child.stdin.end();
      await until(() => holdLine(c));
      c.child.stdin.end();
      expect(await Promise.all([a, b, c].map((p) => p.exit))).toEqual([0, 0, 0]);
      expect(existsSync(dir(kind, 1))).toBe(false);
    },
  );

  it.each(ways)("take over each other's dead holder: %s", async (_, first, second) => {
    const kind = first() ? "deada" : "deadb";
    const a = await hold(kind, "doomed", one(kind), first());
    a.child.kill("SIGKILL");
    await a.exit;
    const b = await hold(kind, "next", one(kind), second());
    expect(b.err).toMatch(new RegExp(`Taking over stale ${kind} lease 1: \\S+: doomed`));
    b.child.stdin.end();
    await b.exit;
  });

  it.each(ways)("share one lease between a worktree's takers, handed on: %s", async (_, first, second) => {
    const kind = first() ? "joina" : "joinb";
    const extra = { [`RISA_${kind.toUpperCase()}_SLOTS`]: "2" };
    /** @param {string} label @param {string | undefined} script */
    const holdIn = async (label, script) => {
      const p = start(["hold", kind, "--worktree", "wt", "--label", label], extra, script);
      await until(() => holdLine(p));
      return p;
    };
    const a = await holdIn("suite", first());
    const b = await holdIn("retry", second());
    expect(holdLine(b)?.[1]).toBe("1");
    a.child.stdin.end();
    await a.exit;
    expect(readFileSync(join(dir(kind, 1), "name"), "utf8")).toMatch(new RegExp(`^pid=${b.child.pid}$`, "m"));
    b.child.stdin.end();
    await b.exit;
    expect(existsSync(dir(kind, 1))).toBe(false);
  });

  it("honour a lease written by hand, with no command or start time", () => {
    const own = join(root, "by-hand");
    const extra = { RISA_BROWSER_LEASES: own, RISA_BROWSER_SLOTS: "1", RISA_BROWSER_POLL: "1" };
    mkdirSync(join(own, "1"), { recursive: true });
    /** @param {number} pid */
    const write = (pid) =>
      writeFileSync(
        join(own, "1/name"),
        `kind=browser\nworktree=wt-hand\ncheck=by hand\npid=${pid}\nstarted=${Math.floor(Date.now() / 1000)}\n`,
      );
    write(process.pid);
    const refused = cli(["take", "browser", "--wait", "1", "--pid", String(process.ppid)], extra);
    expect(refused.status).toBe(75);
    expect(refused.err).toMatch(/lease 1: wt-hand: by hand/);
    write(/** @type {number} */ (runGroup("true").pid));
    expect(cli(["take", "browser", "--wait", "1", "--pid", String(process.pid)], extra).status).toBe(0);
  });
});
