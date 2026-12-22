// The order of `lease.sh`'s queue: a landing's check first, then arrival and expected time.
// The set-up they share, and its throwaway lease root: test-support/lease-fixture.ts.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, spawnGroup, tempDir } from "./test-support/test-temp.mjs";
import { describe, expect, it } from "vitest";
import { LEASE_SH } from "./checks/lease.ts";
import {
  ROOT_VAR,
  PAUSE_VAR,
  PRIORITY_VAR,
  EXPECT_VAR,
  POLLS,
  root,
  env,
  sleep,
  start,
  until,
  holdLine,
  hold,
  cli,
  SLOW,
  holdAll,
  useLeaseFixture,
} from "./test-support/lease-fixture.ts";

useLeaseFixture();

describe("a landing's check goes ahead of slice checks (RISA-1285)", SLOW, () => {
  it("gives a freed slot to a landing's check waiting behind a slice check, then the slice check its turn", async () => {
    const extra = { [ROOT_VAR]: join(root, "priority", "leases") };
    const landing = { ...extra, [PRIORITY_VAR]: "1" };
    const held = await holdAll("check", ["one", "two"], extra);
    const slice = start(["hold", "check", "--label", "slice check"], extra);
    await until(() => slice.err.includes("All 2 check leases are taken; waiting (up to"));
    const land = start(["hold", "check", "--label", "landing check"], landing);
    await until(() => land.err.includes("waiting as a landing's check, ahead of slice checks"));
    await until(() => slice.err.includes("Yielding to a landing's check: "));
    expect(slice.err).toMatch(
      /Yielding to a landing's check: \S+: landing check \(a landing's check, waiting/,
    );

    // The first freed slot goes to the landing, though the slice check waited longer.
    const one = held.find((h) => h.n === 1);
    one.child.stdin.end();
    await until(() => holdLine(land), 8000);
    expect(holdLine(land)[1]).toBe("1");
    // (no wait: the winner holds the one slot freed, so the loser has none to take)
    expect(holdLine(slice)).toBeNull();

    // With no landing waiting, the slice check takes the next one as before.
    const two = held.find((h) => h.n === 2);
    two.child.stdin.end();
    await until(() => holdLine(slice), 8000);
    expect(holdLine(slice)[1]).toBe("2");
    for (const h of [land, slice]) h.child.stdin.end();
    await Promise.all([...held, land, slice].map((h) => h.exit));
  });

  // RISA-3706: a landing's check that marks itself between a slice take's look at the queue
  // and its claim is still ahead of it: the slice gives the slot back.
  it("lets a landing's check that queued during a slice take's claim have the slot", async () => {
    const extra = { [ROOT_VAR]: join(root, "priority-claim", "leases") };
    const one = await hold("check", "one", extra);
    const marker = join(root, "priority-claim-slice");
    const slice = start(["hold", "check", "--label", "slice check"], {
      ...extra,
      [PAUSE_VAR]: `write:${marker}`,
    });
    await until(() => existsSync(marker));
    const land = start(["hold", "check", "--label", "landing check"], { ...extra, [PRIORITY_VAR]: "1" });
    await until(() => land.err.includes("waiting as a landing's check, ahead of slice checks"));
    writeFileSync(`${marker}.go`, "");
    await until(() => holdLine(land), 8000);
    expect(holdLine(land)[1]).toBe("2");
    await sleep(POLLS);
    expect(holdLine(slice)).toBeNull();
    expect(slice.child.exitCode).toBeNull();
    for (const h of [one, land, slice]) h.child.stdin.end();
    await Promise.all([one, land, slice].map((h) => h.exit));
    // Unpaused, a lone slice take claims at once.
    const lone = await hold("check", "lone slice check", extra);
    expect(lone.n).toBe(1);
    lone.child.stdin.end();
    await lone.exit;
  });

  // check's own setting of it (prd/ on, slice/ off) is asserted from a real run in
  // commands/arms-check.test.mjs; here only that the command doesn't inherit it.
  it("is not passed to the command", () => {
    const r = cli(["run", "check", "--", "sh", "-c", `echo "[\${${PRIORITY_VAR}-unset}]"`], {
      [ROOT_VAR]: join(root, "priority-run", "leases"),
      [PRIORITY_VAR]: "1",
    });
    expect(r.status).toBe(0);
    expect(r.out).toBe("[unset]\n");
  });
});

describe("waiters take leases in queue order (RISA-1449)", SLOW, () => {
  it("gives the freed slots to the waiters in the order they queued, whatever their poll's phase", async () => {
    const extra = { RISA_FIFO_SLOTS: "1" };
    const h = await hold("fifo", "holder", extra);
    // A queues first but polls slowly; B, queued after it, polls fast and so
    // sees each freed slot first.
    const a = start(["hold", "fifo", "--label", "a"], { ...extra, RISA_FIFO_POLL: "1" });
    await until(() => a.err.includes("All 1 fifo leases are taken; waiting"));
    const b = start(["hold", "fifo", "--label", "b"], { ...extra, RISA_FIFO_POLL: "0.05" });
    await until(() => b.err.includes("All 1 fifo leases are taken; waiting"));
    const waiting = join(env[ROOT_VAR], "fifo", ".waiting");
    const order = (p) =>
      /^order=(\d+)$/m.exec(readFileSync(join(waiting, String(p.child.pid), "name"), "utf8"))[1];
    expect(BigInt(order(a)) < BigInt(order(b))).toBe(true);

    h.child.stdin.end();
    await until(() => holdLine(a), 8000);
    // (no wait: the winner holds the one slot freed, so the loser has none to take)
    expect(holdLine(b)).toBeNull();
    a.child.stdin.end();
    await until(() => holdLine(b), 8000);
    b.child.stdin.end();
    await Promise.all([h.exit, a.exit, b.exit]);
  });

  it("lets a dead waiter, ordinary or a landing's, block no one queued after it", async () => {
    const extra = { RISA_GONE_SLOTS: "1" };
    const h = await hold("gone", "holder", extra);
    const waiting = join(env[ROOT_VAR], "gone", ".waiting");
    for (const priority of [false, true]) {
      const dead = spawnGroup("sleep", ["30"]);
      dead.kill("SIGKILL");
      await new Promise((r) => dead.once("exit", r));
      mkdirSync(join(waiting, String(dead.pid)), { recursive: true });
      writeFileSync(
        join(waiting, String(dead.pid), "name"),
        `kind=gone\nworktree=wt-dead\ncheck=dead (waiting for a lease)\npid=${dead.pid}\ncmd=sleep\nstarted=1\norder=1\n${priority ? "priority=1\n" : ""}`,
      );
    }
    const b = start(["hold", "gone", "--label", "b"], extra);
    await until(() => b.err.includes("All 1 gone leases are taken; waiting"));
    h.child.stdin.end();
    await until(() => holdLine(b), 8000);
    expect(b.err).not.toContain("Yielding");
    b.child.stdin.end();
    await Promise.all([h.exit, b.exit]);
  });

  it("keys waiters by seconds and a counter where the time has no nanoseconds", () => {
    const here = realpathSync(tempDir("lease-order-"));
    const mark = join(here, "leases", "k", ".waiting", "7");
    mkdirSync(mark, { recursive: true });
    const script = [
      'source "$1"; unset EPOCHREALTIME',
      'date() { case $1 in +%s%N) echo 1800000000N ;; +%s) echo 1800000000 ;; *) command date "$@" ;; esac; }',
      'lease_order_key k; printf "order=1800000000000000005\\n" > "$2/name"; lease_order_key k',
    ].join("\n");
    const r = runGroup("bash", ["-c", script, "order", LEASE_SH, mark], {
      env: { ...env, [ROOT_VAR]: join(here, "leases") },
      encoding: "utf8",
    });
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("1800000000000000000\n1800000000000000006\n");
    removeTemp(here);
  });
});

describe("a short check goes ahead of long ones short of the age bound (RISA-1516)", SLOW, () => {
  const taken = (p) => p.err.includes("leases are taken; waiting");
  const slots = (kind) => ({ [`RISA_${kind.toUpperCase()}_SLOTS`]: "2" });

  it("gives a freed slot to a short waiter before a long one queued first, and says what each waits behind", async () => {
    const extra = slots("sjf");
    const held = await holdAll("sjf", ["long one", "long two"], { ...extra, [EXPECT_VAR]: "600" });
    const long = start(["hold", "sjf", "--label", "long waiter"], { ...extra, [EXPECT_VAR]: "600" });
    await until(() => long.err.includes("Expected wait"));
    // The wait line names both holders, their time left by their usual time, and the expected wait.
    expect(long.err).toMatch(
      /Waiting behind lease 1, \S+ \(\d+m\d\ds left of its usual 10m00s\); lease 2, \S+ \(\d+m\d\ds left of its usual 10m00s\); place 1 of 1 in the queue\. Expected wait: about (9m5\d|10m00)s\./,
    );
    const short = start(["hold", "sjf", "--label", "short waiter"], { ...extra, [EXPECT_VAR]: "60" });
    await until(() => short.err.includes("Expected wait"));
    expect(short.err).toMatch(
      /Waiting behind lease 1, .*; lease 2, .*; ahead of 1 longer waiter\(s\) queued before it \(shortest expected first\); place 1 of 2 in the queue\. Expected wait: about (9m5\d|10m00)s\./,
    );
    expect(readFileSync(join(held[0].path, "name"), "utf8")).toMatch(/^expect=600$/m);

    // The first freed slot goes to the short check, though the long one queued first.
    held[0].child.stdin.end();
    await until(() => holdLine(short), 8000);
    // (no wait: the winner holds the one slot freed, so the loser has none to take)
    expect(holdLine(long)).toBeNull();
    held[1].child.stdin.end();
    await until(() => holdLine(long), 8000);
    for (const h of [short, long]) h.child.stdin.end();
    await Promise.all([...held, short, long].map((h) => h.exit));
  });

  it("still gives the first freed slot to a landing's check, however long", async () => {
    const extra = slots("sjfland");
    const held = await holdAll("sjfland", ["one", "two"], extra);
    const short = start(["hold", "sjfland", "--label", "short"], { ...extra, [EXPECT_VAR]: "30" });
    await until(() => taken(short));
    const land = start(["hold", "sjfland", "--label", "landing"], {
      ...extra,
      [EXPECT_VAR]: "900",
      [PRIORITY_VAR]: "1",
    });
    await until(() => land.err.includes("Expected wait"));
    // Holders that record no usual time leave the wait unknown, but still named.
    expect(land.err).toMatch(
      /Waiting behind lease 1, \S+ \(usual time unknown\); lease 2, \S+ \(usual time unknown\); place 1 of \d in the queue\. Expected wait: unknown/,
    );
    await until(() => short.err.includes("Yielding to a landing's check"));
    held[0].child.stdin.end();
    await until(() => holdLine(land), 8000);
    // (no wait: the winner holds the one slot freed, so the loser has none to take)
    expect(holdLine(short)).toBeNull();
    held[1].child.stdin.end();
    await until(() => holdLine(short), 8000);
    for (const h of [land, short]) h.child.stdin.end();
    await Promise.all([...held, land, short].map((h) => h.exit));
  });

  it("gives a holder and a waiter that record no usual time the recorded checks', and a typecheck their static step's (RISA-4218)", async () => {
    const log = join(root, "usual-times.log");
    const row = (secs, exit, fixed) =>
      `2026-11-01T10:00:00Z\tw\tslice/w/1\tslice\twhy\t${secs}\t1\t1\t${exit}\t5\t9\t0\t\t\t\t\tok\tstatic:${fixed},unit:9`;
    // The failed run counts for nothing: medians 300 s and 60 s.
    writeFileSync(
      log,
      [row(200, 0, 50), row(300, 0, 60), row(400, 0, 70), row(9000, 1, 9000)].join("\n") + "\n",
    );
    const extra = {
      [ROOT_VAR]: join(root, "usual", "leases"),
      RISA_CHECK_LOG: log,
      RISA_CHECK_SLOTS: "1",
      RISA_CHECK_SHORT_SLOTS: "0",
    };
    const h = await hold("check", "stress", extra);
    const land = start(["hold", "check", "--label", "unsynced typecheck of prd/w"], {
      ...extra,
      [PRIORITY_VAR]: "1",
    });
    await until(() => land.err.includes("Expected wait"));
    const slice = start(["hold", "check", "--label", "slice"], { ...extra, [EXPECT_VAR]: "100" });
    await until(() => slice.err.includes("Expected wait"));
    expect(slice.err).toMatch(
      /Waiting behind lease 1, \S+ \(\d+m\d\ds left of its usual 5m00s by recent checks\); then 1 waiter\(s\) ahead: \S+ \(usual 1m00s by recent checks\); place 2 of 2 in the queue\. Expected wait: about [56]m\d\ds\./,
    );
    for (const p of [slice, land]) p.child.kill("SIGTERM");
    h.child.stdin.end();
    // A CI run once stood here to the case's limit: say which didn't end, and what it had printed.
    const left = () => Object.entries({ h, land, slice }).filter(([, p]) => p.child.exitCode === null && p.child.signalCode === null); // prettier-ignore
    await until(
      () => left().length === 0,
      10_000,
      () => left().map(([name, p]) => `${name} still runs: ${p.out}${p.err}`).join("\n"), // prettier-ignore
    );
  });

  it("queues a longer check behind a shorter one queued first, counting it in the wait and naming its place (RISA-4040)", async () => {
    const extra = { RISA_SJFAGE_SLOTS: "1" };
    const h = await hold("sjfage", "holder", { ...extra, [EXPECT_VAR]: "100" });
    const short = start(["hold", "sjfage", "--label", "short"], { ...extra, [EXPECT_VAR]: "1" });
    await until(() => taken(short));
    const long = start(["hold", "sjfage", "--label", "long"], { ...extra, [EXPECT_VAR]: "2" });
    await until(() => long.err.includes("Expected wait"));
    expect(long.err).toMatch(
      /Waiting behind lease 1, \S+ \(1m\d\ds left of its usual 1m40s\); then 1 waiter\(s\) ahead: \S+ \(usual 0m01s\); place 2 of 2 in the queue\. Expected wait: about 1m\d\ds\./,
    );
    h.child.stdin.end();
    await until(() => holdLine(short), 8000);
    // (no wait: the winner holds the one slot freed, so the loser has none to take)
    expect(holdLine(long)).toBeNull();
    short.child.stdin.end();
    await until(() => holdLine(long), 8000);
    long.child.stdin.end();
    await Promise.all([h.exit, long.exit, short.exit]);
  });

  it("lets no check pass a long lease run that has waited RISA_LEASE_PASS, and a landing's check still first (RISA-2611, RISA-4040)", async () => {
    // Scaled: a 9 s run (as --expect 900) and 1 s slice checks, passed only within 2 s.
    const extra = { ...slots("sjfpass"), RISA_LEASE_PASS: "2" };
    const held = await holdAll("sjfpass", ["slice one", "slice two"], { ...extra, [EXPECT_VAR]: "9" });
    const run = start(["hold", "sjfpass", "--label", "lease run"], { ...extra, [EXPECT_VAR]: "9" });
    await until(() => taken(run));
    // 2.5 s later: the run has waited past the age bound, so the shorter check waits its turn.
    await sleep(2500);
    const slice = start(["hold", "sjfpass", "--label", "slice three"], { ...extra, [EXPECT_VAR]: "1" });
    await until(() => slice.err.includes("then 1 waiter(s) ahead"));
    const land = start(["hold", "sjfpass", "--label", "landing"], { ...extra, [PRIORITY_VAR]: "1" });
    await until(() => run.err.includes("Yielding to a landing's check"));
    held[0].child.stdin.end();
    await until(() => holdLine(land), 8000);
    held[1].child.stdin.end();
    await until(() => holdLine(run), 8000);
    // (no wait: the winner holds the one slot freed, so the loser has none to take)
    expect(holdLine(slice)).toBeNull();
    slice.child.kill("SIGTERM");
    for (const h of [land, run]) h.child.stdin.end();
    await Promise.all([...held, land, run, slice].map((h) => h.exit));
  });

  it("is not passed to the command", () => {
    const r = cli(["run", "check", "--", "sh", "-c", `echo "[\${${EXPECT_VAR}-unset}]"`], {
      [ROOT_VAR]: join(root, "expect-run", "leases"),
      [EXPECT_VAR]: "60",
    });
    expect(r.status).toBe(0);
    expect(r.out).toBe("[unset]\n");
  });
});

describe("a long wait re-estimates itself (RISA-3508)", SLOW, () => {
  const count = (text, what) => text.split(what).length - 1;
  const waitBehind = async (name, usual) => {
    const extra = { [ROOT_VAR]: join(root, name, "leases") };
    const held = await holdAll("check", ["one", "two"], { ...extra, [EXPECT_VAR]: usual });
    const waiter = start(["hold", "check", "--label", "waiter"], { ...extra, RISA_LEASE_REESTIMATE: "1" });
    await until(() => waiter.err.includes("Expected wait"));
    return { held, waiter };
  };
  const end = async (all) => {
    for (const h of all) h.child.stdin.end();
    await Promise.all(all.map((h) => h.exit));
  };

  it("estimates again once the holders pass their usual time, and only once while they're inside it", async () => {
    // 5 s usual: the first estimate is the few seconds left, and once past it the holders count
    // at least a minute more each (RISA-1824), so the re-estimate comes after seconds, not a minute.
    const over = await waitBehind("reestimate-over", "5");
    await until(
      () => count(over.waiter.err, "Expected wait") >= 2 && over.waiter.err.includes("Still waiting after"),
    );
    expect(holdLine(over.waiter)).toBeNull();
    await end([...over.held, over.waiter]);

    const inside = await waitBehind("reestimate-inside", "600");
    await sleep(2500);
    expect(holdLine(inside.waiter)).toBeNull();
    expect(count(inside.waiter.err, "Expected wait")).toBe(1);
    expect(inside.waiter.err).not.toContain("Still waiting after");
    await end([...inside.held, inside.waiter]);
  });
});
