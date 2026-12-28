// lease.sh's short, load-free and browser slots, and what a take costs.
// The set-up they share, and its throwaway lease root: test-support/lease-fixture.ts.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runGroup, spawnGroup } from "./test-support/test-temp.mjs";
import { beforeAll, describe, expect, it } from "vitest";
import { LEASE_SH } from "./checks/lease.ts";
import {
  ROOT_VAR,
  PRIORITY_VAR,
  EXPECT_VAR,
  POLLS,
  root,
  env,
  children,
  sleep,
  start,
  until,
  holdLine,
  hold,
  cli,
  dir,
  SLOW,
  GIVE_UP,
  holdAll,
  useLeaseFixture,
} from "./test-support/lease-fixture.ts";

useLeaseFixture();

describe("a short check takes its own slot past long holders (RISA-1561)", SLOW, () => {
  // The check kind's defaults (2 shared slots, 1 for short checks, short under 180 s) in a root of its own.
  const setup = async () => {
    const extra = { [ROOT_VAR]: join(root, "short-own", "leases") };
    const held = await holdAll("check", ["long one", "long two"], { ...extra, [EXPECT_VAR]: "600" });
    expect(held.map((h) => h.n).sort()).toEqual([1, 2]);
    // A short taker gets the third slot at once, and says so.
    const short = await hold("check", "short one", { ...extra, [EXPECT_VAR]: "60" });
    expect(short.n).toBe(3);
    expect(short.err).toMatch(
      /The 2 shared check leases are taken or queued for; as a short check \(usual 1m00s, under 3m00s\), took check lease 3, the short checks' own\./,
    );
    // A long taker waits: the short checks' slot isn't for it.
    const long = start(["hold", "check", "--label", "long waiter"], { ...extra, [EXPECT_VAR]: "600" });
    await until(() => long.err.includes("All 2 check leases are taken; waiting"));
    // A second short taker waits for the short slot or a shared one.
    const second = start(["hold", "check", "--label", "short two"], { ...extra, [EXPECT_VAR]: "30" });
    await until(() => second.err.includes("Expected wait"));
    expect(second.err).toMatch(
      /All 2 check leases are taken, and the 1 kept for short checks too; waiting as a short check/,
    );
    expect(second.err).toMatch(/lease 3 \(short checks' own\): /);
    const holders = cli(["holders", "check"], extra).out;
    expect(holders).toMatch(/^check leases: 2 of 2 held$/m);
    expect(holders).toMatch(/^check leases for short checks: 1 of 1 held$/m);
    await sleep(POLLS);
    expect(holdLine(long)).toBeNull();
    expect(holdLine(second)).toBeNull();
    return { extra, held, short, long, second };
  };
  const end = async (all) => {
    for (const h of all) h.child.stdin.end();
    await Promise.all(all.map((h) => h.exit));
  };

  // One crowd, its slots freed one at a time: a shared one, the short checks' own, a shared one.
  it("gives a short taker the extra slot at once while a long one waits; a second short one takes a freed shared slot ahead of the long, a third the short slot once freed", async () => {
    const { extra, held, short, long, second } = await setup();
    held[0].child.stdin.end();
    await until(() => holdLine(second), 8000);
    expect(holdLine(second)[1]).toBe("1");
    // (no wait: the winner holds the one slot freed, so the loser has none to take)
    expect(holdLine(long)).toBeNull();
    const third = start(["hold", "check", "--label", "short three"], { ...extra, [EXPECT_VAR]: "30" });
    await until(() => third.err.includes("Expected wait"));
    short.child.stdin.end();
    await until(() => holdLine(third), 8000);
    expect(holdLine(third)[1]).toBe("3");
    expect(third.err).toMatch(/took check lease 3, the short checks' own, after waiting \d+m\d\ds\./);
    expect(holdLine(long)).toBeNull();
    held[1].child.stdin.end();
    await until(() => holdLine(long), 8000);
    expect(holdLine(long)[1]).toBe("2");
    await end([...held, short, long, second, third]);
  });

  it("has no short slot with RISA_CHECK_SHORT_SLOTS=0, and counts a check of 180 s or more as long", async () => {
    const extra = { [ROOT_VAR]: join(root, "short-none", "leases") };
    const held = await holdAll("check", ["one", "two"], extra);
    const off = start(["hold", "check", "--label", "off"], {
      ...extra,
      RISA_CHECK_SHORT_SLOTS: "0",
      [EXPECT_VAR]: "60",
    });
    const edge = start(["hold", "check", "--label", "edge"], { ...extra, [EXPECT_VAR]: "180" });
    await until(() => [off, edge].every((p) => p.err.includes("All 2 check leases are taken; waiting")));
    await sleep(POLLS);
    expect(holdLine(off)).toBeNull();
    expect(holdLine(edge)).toBeNull();
    expect(existsSync(dir("check", 3).replace(env[ROOT_VAR], extra[ROOT_VAR]))).toBe(false);
    await end([...held, off, edge]);
  });
});

describe("a slice check's leased times place it in the short slot (RISA-1614)", SLOW, () => {
  const BUDGET = new URL("./check-budget.ts", import.meta.url).pathname;
  // A fictional check log: passing slice checks of the same steps, their seconds
  // the time each ran under the lease; mostly long ones of 50 test files, and
  // four short ones of 5, so all slice checks' median is long.
  const line = (i, secs, files) =>
    [
      new Date(Date.UTC(2026, 10, 1, 10, i)).toISOString().replace(/\.000Z$/, "Z"),
      `fictional-${i}`,
      `slice/fictional/${i}`,
      "slice",
      "slice hand-off",
      secs,
      "10",
      "10",
      "0",
      files,
      "300",
      "0",
      "",
      "",
      "",
      "",
      "ok",
      `static:20,unit:${secs - 21},tooling:1`,
    ].join("\t");
  const expectFor = (log, files) => {
    const query = "--mode slice --branch slice/other/9 --steps static,unit,tooling".split(" ");
    const args = [BUDGET, "--expect", "1", ...query, "--log", log, "--files", String(files)];
    return runGroup("node", args, { encoding: "utf8" }).stdout.trim();
  };

  it("expects a check of few test files under RISA_LEASE_SHORT, and one of many at or over it", () => {
    const log = join(root, "short-expect.log");
    const runs = [...Array(12)].map((_, i) => line(i, 300 + i, 50));
    runs.push(...[60, 62, 64, 66].map((s, i) => line(20 + i, s, 5)));
    writeFileSync(log, runs.join("\n") + "\n");
    const short = expectFor(log, 6);
    const long = expectFor(log, 50);
    expect(Number(short)).toBeLessThan(180);
    expect(Number(long)).toBeGreaterThanOrEqual(180);
  });
});

describe("a check takes a load-free slot while the machine has cores to spare (RISA-1614)", SLOW, () => {
  // The stubbed load: 8 cores, load 4 leaves half free; load 4.5 rounds up to 5 busy.
  const IDLE = { RISA_LEASE_CORES: "8", RISA_LEASE_LOAD: "4.00" };
  const BUSY = { RISA_LEASE_CORES: "8", RISA_LEASE_LOAD: "4.50" };
  const LOAD_FREE =
    /The 2 shared check leases are taken and the 1-minute load leaves (\d+) of 8 cores free: took load-free check slot (\d+)\./;
  const fill = async (name, load = IDLE) => {
    const extra = { [ROOT_VAR]: join(root, name, "leases") };
    const held = await holdAll("check", ["one", "two"], { ...extra, ...load });
    expect(held.map((h) => h.n).sort()).toEqual([1, 2]);
    return { extra, held };
  };
  const end = async (all) => {
    for (const h of all) h.child.stdin.end();
    await Promise.all(all.map((h) => h.exit));
  };

  it("gives a third check the extra slot at once and says so, up to RISA_CHECK_SLOTS_MAX (default 4)", async () => {
    const { extra, held } = await fill("load-free");
    const third = await hold("check", "three", { ...extra, ...IDLE });
    expect(third.n).toBe(3);
    expect(third.err).toMatch(LOAD_FREE);
    expect(LOAD_FREE.exec(third.err).slice(1)).toEqual(["4", "3"]);
    const fourth = await hold("check", "four", { ...extra, ...IDLE });
    expect(fourth.n).toBe(4);
    const holders = cli(["holders", "check"], { ...extra, ...IDLE }).out;
    expect(holders).toMatch(/^check leases: 2 of 2 held$/m);
    expect(holders).toMatch(
      /^check leases taken while the load left cores free \(load-free extras\): 2 of 2 held$/m,
    );
    expect(holders).toMatch(/lease 3 \(load-free extra\): \S+: three /);
    // The fifth (long) waits: four is the most; a short one takes its own slot, numbered after them all.
    const fifth = start(["hold", "check", "--label", "five"], { ...extra, ...IDLE });
    await until(() => fifth.err.includes("All 2 check leases are taken; waiting"));
    const short = await hold("check", "short", { ...extra, ...IDLE, [EXPECT_VAR]: "60" });
    expect(short.n).toBe(5);
    expect(short.err).toMatch(/took check lease 5, the short checks' own\./);
    await sleep(POLLS);
    expect(holdLine(fifth)).toBeNull();
    // A freed load-free slot goes to the waiter.
    third.child.stdin.end();
    await until(() => holdLine(fifth), 8000);
    expect(holdLine(fifth)[1]).toBe("3");
    expect(fifth.err).toMatch(/took load-free check slot 3, after waiting \d+m\d\ds\./);
    await end([...held, third, fourth, fifth, short]);
  });

  it("waits as now while the load is high, and keeps to a lower RISA_CHECK_SLOTS_MAX", async () => {
    const { extra, held } = await fill("load-busy", BUSY);
    const busy = start(["hold", "check", "--label", "busy"], { ...extra, ...BUSY });
    const capped = { ...extra, ...IDLE, RISA_CHECK_SLOTS_MAX: "3" };
    await until(() => busy.err.includes("All 2 check leases are taken; waiting"));
    await sleep(POLLS);
    expect(holdLine(busy)).toBeNull();
    expect(existsSync(join(extra[ROOT_VAR], "check", "3"))).toBe(false);
    // With the busy waiter gone, a take seeing cores free gets slot 3, and no more under a max of 3.
    busy.child.kill("SIGKILL");
    await busy.exit;
    const third = await hold("check", "three", capped);
    expect(third.n).toBe(3);
    const fourth = start(["hold", "check", "--label", "four"], capped);
    await until(() => fourth.err.includes("All 2 check leases are taken; waiting"));
    await sleep(POLLS);
    expect(holdLine(fourth)).toBeNull();
    expect(existsSync(join(extra[ROOT_VAR], "check", "4"))).toBe(false);
    // RISA_CHECK_SLOTS_MAX below the shared slots gives no extra one.
    const low = start(["hold", "check", "--label", "low"], {
      ...extra,
      ...IDLE,
      RISA_CHECK_SLOTS_MAX: "1",
      RISA_CHECK_SHORT_SLOTS: "0",
    });
    await until(() => low.err.includes("All 2 check leases are taken; waiting"));
    await end([...held, third, fourth, low]);
  });

  it("lets a waiting landing's check go first: a slice check yields the extra slot to it", async () => {
    const { extra, held } = await fill("load-priority");
    // The landing's check sees a busy load, so it waits; the slice check, seeing cores free, still yields.
    const land = start(["hold", "check", "--label", "landing check"], {
      ...extra,
      ...BUSY,
      [PRIORITY_VAR]: "1",
    });
    await until(() => land.err.includes("waiting as a landing's check, ahead of slice checks"));
    const slice = start(["hold", "check", "--label", "slice check"], { ...extra, ...IDLE });
    await until(() => slice.err.includes("Yielding to a landing's check: "));
    await sleep(POLLS);
    expect(holdLine(slice)).toBeNull();
    expect(existsSync(join(extra[ROOT_VAR], "check", "3"))).toBe(false);
    // With the landing's check gone from the queue, the slice check takes the extra slot.
    land.child.kill("SIGKILL");
    await until(() => holdLine(slice), 8000);
    expect(holdLine(slice)[1]).toBe("3");
    expect(slice.err).toMatch(/took load-free check slot 3, after waiting/);
    await end([...held, slice]);
  });

  it("takes over a dead holder's extra slot", async () => {
    const { extra, held } = await fill("load-takeover");
    const capped = { ...extra, ...IDLE, RISA_CHECK_SLOTS_MAX: "3" };
    const dead = runGroup("true");
    const d = join(extra[ROOT_VAR], "check", "3");
    mkdirSync(d, { recursive: true });
    writeFileSync(
      join(d, "name"),
      `kind=check\nworktree=wt-dead\ncheck=dead\npid=${dead.pid}\ncmd=true\nstarted=1\n`,
    );
    expect(cli(["holders", "check"], capped).out).toMatch(
      /lease 3 \(load-free extra\): stale, wt-dead: dead/,
    );
    const third = await hold("check", "three", capped);
    expect(third.n).toBe(3);
    expect(third.err).toMatch(/Taking over stale check lease 3: wt-dead: dead/);
    expect(third.err).toMatch(/took load-free check slot 3\./);
    await end([...held, third]);
  });

  it("never gives a browser take an extra slot", async () => {
    const extra = { [ROOT_VAR]: join(root, "load-browser", "leases"), ...IDLE, RISA_CHECK_SLOTS_MAX: "4" };
    const held = await holdAll("browser", ["one", "two"], extra);
    const third = start(["hold", "browser", "--label", "three"], extra);
    await until(() => third.err.includes("All 2 browser leases are taken; waiting"));
    await sleep(POLLS);
    expect(holdLine(third)).toBeNull();
    expect(existsSync(join(extra[ROOT_VAR], "browser", "3"))).toBe(false);
    await end([...held, third]);
  });
});

describe("browser leases and the old path", SLOW, () => {
  it("lives under the lease root, and RISA_BROWSER_LEASES still moves it", () => {
    const pid = String(process.pid);
    const r = cli(["take", "browser", "--pid", pid]);
    expect(r.out.trim()).toBe(join(root, "leases", "browser", "1"));
    cli(["release", "browser", "--pid", pid]);
    const own = join(root, "own-browser");
    const o = cli(["take", "browser", "--pid", pid], { RISA_BROWSER_LEASES: own });
    expect(o.out.trim()).toBe(join(own, "1"));
    cli(["release", "browser", "--pid", pid], { RISA_BROWSER_LEASES: own });
    expect(existsSync(join(own, "1"))).toBe(false);
  });

  it("counts live holders under the old path until they're gone, and lists them", async () => {
    const old = join(root, "old-browser");
    const extra = { RISA_BROWSER_OLD_LEASES: old, RISA_BROWSER_SLOTS: "2" };
    // An unsynced worktree's flat browser.sh holding old lease 2 (a lease.sh name file).
    const holder = spawnGroup("bash", ["-c", "sleep 30; :", "browser.sh"]);
    children.push(holder);
    mkdirSync(join(old, "2"), { recursive: true });
    writeFileSync(
      join(old, "2", "name"),
      `kind=browser\nworktree=other-prd\ncheck=phase2.mjs\npid=${holder.pid}\ncmd=browser.sh\nstarted=${Math.floor(Date.now() / 1000)}\n`,
    );
    const pid = String(process.pid);
    const first = cli(["take", "browser", "--pid", pid], extra);
    expect(first.status).toBe(0);
    const full = cli(["take", "browser", "--wait", "1", "--pid", pid], { ...extra, ...GIVE_UP("browser") });
    expect(full.status).toBe(75);
    expect(full.err).toMatch(/old path .*other-prd: phase2\.mjs/);
    expect(cli(["holders", "browser"], extra).out).toMatch(/1 of 2 held[\s\S]*old path/);

    const gone = new Promise((r) => holder.once("exit", r));
    holder.kill("SIGKILL");
    await gone;
    const second = cli(["take", "browser", "--wait", "2", "--pid", pid], extra);
    expect(second.status).toBe(0);
    expect(existsSync(join(old, "2"))).toBe(true); // the old path is left as it was
    cli(["release", "browser", "--pid", pid], extra);
  });

  // The last place beside an old-path holder is counted and claimed under one mutex, .take.
  it("gives the last place beside an old-path holder to one of two takes at once", async () => {
    const [old, own] = [join(root, "old-race"), join(root, "own-race")];
    const extra = { RISA_BROWSER_OLD_LEASES: old, RISA_BROWSER_LEASES: own, RISA_BROWSER_SLOTS: "2" };
    mkdirSync(join(old, "1"), { recursive: true });
    writeFileSync(
      join(old, "1", "name"),
      `kind=browser\nworktree=other-prd\ncheck=old\npid=${process.pid}\n`,
    );
    const mutex = join(own, ".take");
    mkdirSync(mutex, { recursive: true });
    const both = ["a", "b"].map((l) => start(["hold", "browser", "--label", l], extra));
    const marks = () => (existsSync(join(own, ".waiting")) ? readdirSync(join(own, ".waiting")).length : 0);
    await until(() => marks() === 2);
    await sleep(POLLS);
    expect(both.map(holdLine)).toEqual([null, null]); // another has the mutex
    rmSync(mutex, { recursive: true });
    await until(() => both.some(holdLine) && both.some((p) => p.err.includes("waiting")));
    await sleep(POLLS);
    expect(both.filter(holdLine)).toHaveLength(1);
    expect(readdirSync(own).filter((n) => /^\d+$/.test(n))).toHaveLength(1);
    for (const p of both) p.child.kill("SIGTERM");
    await Promise.all(both.map((p) => p.exit));
  });

  it("keeps a holder whose program name differs from its process name (Linux's comm)", () => {
    const holder = spawnGroup("bash", ["-c", "exec -a lease-holder-prog sleep 30"]);
    children.push(holder);
    const extra = { RISA_BROWSER_SLOTS: "1", RISA_BROWSER_LEASES: join(root, "comm-browser") };
    const pid = String(holder.pid);
    runGroup("sh", ["-c", `until ps -p ${pid} -o command= | grep -q lease-holder-prog; do sleep 0.05; done`]);
    expect(cli(["take", "browser", "--pid", pid], extra).status).toBe(0);
    expect(
      cli(["take", "browser", "--wait", "1", "--pid", String(process.pid)], {
        ...extra,
        ...GIVE_UP("browser"),
      }).status,
    ).toBe(75);
    cli(["release", "browser", "--pid", pid], extra);
  });

  it("holds browser leases under lease.sh's own command line", async () => {
    const h = await hold("browser", "web:components");
    const command = runGroup("ps", ["-p", String(h.child.pid), "-o", "command="], {
      encoding: "utf8",
    }).stdout;
    expect(command).toMatch(/lease\.sh/);
    expect(command).not.toMatch(/browser\.sh\)/);
    h.child.stdin.end();
    await h.exit;
  });
});

describe("a take, a release and a poll start few processes (RISA-3575)", SLOW, () => {
  // PATH shims log each start of ps, sysctl, date, sed and sleep (a waiter's
  // polls); sysctl answers the cores itself, so Linux (no hw.ncpu) counts alike.
  let shims, log;
  beforeAll(() => {
    shims = join(root, "shims");
    log = join(root, "shims.log");
    mkdirSync(shims, { recursive: true });
    for (const c of ["ps", "date", "sed", "sleep"]) {
      const real = runGroup("bash", ["-c", `command -v ${c}`], { encoding: "utf8" }).stdout.trim();
      writeFileSync(join(shims, c), `#!/bin/sh\necho "${c} $*" >> "$SHIM_LOG"\nexec ${real} "$@"\n`, {
        mode: 0o755,
      });
    }
    writeFileSync(
      join(shims, "sysctl"),
      `#!/bin/sh\necho "sysctl $*" >> "$SHIM_LOG"\n[ "$*" = "-n hw.ncpu" ] && echo 8\n`,
      { mode: 0o755 },
    );
  });
  const shimmed = (extra) => ({ ...extra, PATH: `${shims}:${process.env.PATH}`, SHIM_LOG: log });
  const started = (cmd) => {
    const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n") : [];
    return lines.filter((l) => l.split(" ")[0] === cmd);
  };

  it("takes and releases a lease of an empty kind with at most one ps and no sysctl", () => {
    const extra = { [ROOT_VAR]: join(root, "forks-take", "leases"), RISA_LEASE_LOAD: "0.5" };
    rmSync(log, { force: true });
    const pid = String(process.pid);
    expect(cli(["take", "check", "--pid", pid], shimmed(extra)).status).toBe(0);
    expect(existsSync(join(extra[ROOT_VAR], "check", "1"))).toBe(true);
    expect(cli(["release", "check", "--pid", pid], shimmed(extra)).status).toBe(0);
    expect(existsSync(join(extra[ROOT_VAR], "check", "1"))).toBe(false);
    expect(started("ps").length).toBeLessThanOrEqual(1);
    expect(started("sysctl")).toEqual([]);
  });
});

describe("a take and a release start few subshells (RISA-3616)", SLOW, () => {
  // A listed project's worktree (a fictional repo in the temp dir, its machine
  // config and cache folder the test's own), the path every session's lease takes.
  let repo, wt, machine, cache;
  beforeAll(() => {
    repo = join(root, "subshells", "repo");
    wt = join(repo, ".loops", "w");
    mkdirSync(repo, { recursive: true });
    const git = (args, cwd = repo) => {
      const r = runGroup("git", args, { cwd, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    git(["init", "-q", "-b", "main"]);
    writeFileSync(join(repo, "risa.json"), "{}\n");
    git(["-c", "user.name=T", "-c", "user.email=t@example.test", "commit", "-q", "--allow-empty", "-m", "x"]);
    git(["worktree", "add", "-q", "-b", "slice/w", wt]);
    machine = join(root, "subshells", "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo, work: false }] }));
    cache = join(root, "subshells", "tmp");
    mkdirSync(cache);
  });
  // subshells(args, extra) → how many subshells a lease.sh call entered: under
  // bash -x each traced line names its shell's pid, so every pid past the
  // script's own is a $(…), a pipeline's part or a ( … ).
  const subshells = (args, extra) => {
    const r = runGroup("bash", ["-x", LEASE_SH, ...args], {
      cwd: wt,
      env: { ...env, ...extra, PS4: "+[$BASHPID] " },
      encoding: "utf8",
    });
    expect(r.status, r.stderr.slice(-2000)).toBe(0);
    return new Set([...r.stderr.matchAll(/^\++\[(\d+)\] /gm)].map((m) => m[1])).size - 1;
  };
  const takeAndRelease = (extra) => {
    const pid = String(process.pid);
    const n =
      subshells(["take", "check", "--pid", pid], extra) +
      subshells(["release", "check", "--pid", pid], extra);
    expect(existsSync(join(extra[ROOT_VAR], "check", "1"))).toBe(false);
    return n;
  };
  const base = {
    RISA_LEASE_LOAD: "0.5",
    TMPDIR: cache,
    RISA_MAIN: "",
    RISA_CONFIG: "",
    RISA_CONFIG_FOUND: "",
  };

  it("forks at most half of the 27 a listed worktree's take and release did", () => {
    const extra = { ...base, [ROOT_VAR]: join(root, "subshells", "listed"), RISA_MACHINE_CONFIG: machine };
    takeAndRelease(extra); // the first fills the cache (machine.ts's answer)
    expect(takeAndRelease(extra)).toBeLessThanOrEqual(13);
  });

  it("forks at most half of the 17 an unlisted take and release did", () => {
    const extra = { ...base, [ROOT_VAR]: join(root, "subshells", "unlisted"), RISA_MACHINE_CONFIG: "" };
    expect(takeAndRelease(extra)).toBeLessThanOrEqual(8);
  });
});
