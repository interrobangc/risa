// lease.sh and checks/lease.ts against a throwaway lease root (RISA_LEASE_ROOT),
// so these never take one of the machine's real leases.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, spawnGroup, tempDir } from "./test-support/test-temp.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { CHECK_VARS } from "./test-support/test-env.mjs";
import { useCompileCache } from "./test-support/compile-cache.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { LEASE_SH, takeLease } from "./checks/lease.ts";

const FRONT = new URL("./commands/cli.ts", import.meta.url).pathname;
// check's glue (ddd-command-router-1-3-2 moved its arm out of prd.sh).
// The variable naming the lease root lease.sh reads, named once (the boundary lint counts each).
const ROOT_VAR = "RISA_LEASE_ROOT";
// The test hook's variable: a marker pauses a take after its mkdir, write:<marker> before its name file.
const PAUSE_VAR = "RISA_LEASE_TEST_PAUSE";
// The variable a landing's check takes its lease with, ahead of slice checks (RISA-1285).
const PRIORITY_VAR = "RISA_LEASE_PRIORITY";

// Waiters poll fast here (lease.sh takes a fractional poll), so a "still
// waiting" check needs only a few polls, not seconds.
const POLL_MS = 200;
const POLLS = 3 * POLL_MS;

let root, env;
const compileCache = useCompileCache();
const children = [];

beforeAll(() => {
  root = realpathSync(tempDir("lease-test-"));
  env = {
    ...process.env,
    // The file's own cache, not the session's: node stalls at exit writing to a huge one (RISA-3883).
    ...compileCache(root),
    [ROOT_VAR]: join(root, "leases"),
    RISA_LEASE_POLL: String(POLL_MS / 1000),
    RISA_CHECK_LOG: join(root, "check-times.log"),
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
    // No machine config: the tests never read this machine's, and each lease.sh
    // start skips its repo lookup (about a fifth of a start).
    RISA_MACHINE_CONFIG: "",
  };
  for (const k of Object.keys(env)) {
    if (
      /^RISA_(BROWSER_LEASES|BROWSER_OLD_LEASES|BROWSER_SLOTS|CHECK_SLOTS|CHECK_SLOTS_MAX|CHECK_SHORT_SLOTS|LEASES|LEASE_PRIORITY|LEASE_EXPECT|LEASE_SHORT|LEASE_PASS|LEASE_LOAD|LEASE_CORES)$/.test(
        k,
      ) ||
      /_WAIT$/.test(k)
    )
      delete env[k];
  }
});
afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
});
afterAll(() => removeTemp(root));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// start(args, extra) → a running lease.sh, with its output so far and its exit. It runs
// in a process group of its own (spawnGroup), killed when the test finishes: a run's
// command (a poller waiting on a go-file) dies with it, never left behind (RISA-3501).
const start = (args, extra = {}) => {
  const child = spawnGroup("bash", [LEASE_SH, ...args], {
    env: { ...env, ...extra },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  const p = { child, out: "", err: "" };
  child.stdout.on("data", (d) => (p.out += d));
  child.stderr.on("data", (d) => (p.err += d));
  p.exit = new Promise((r) => child.once("exit", (code, signal) => r(code ?? signal)));
  return p;
};
// until(cond, ms, state) → once cond() holds; past ms (scaled for the load), fails with
// state()'s account of what it saw instead, so a CI-only timeout says which part stuck.
const until = async (cond, ms = 10_000, state) => {
  const end = Date.now() + scaledWait(ms);
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms${state ? `:\n${state()}` : ""}`);
    await sleep(50);
  }
};
const holdLine = (p) => /^lease (\d+) (.+)$/m.exec(p.out);
const hold = async (kind, label, extra) => {
  const p = start(["hold", kind, "--label", label], extra);
  await until(() => holdLine(p));
  const [, n, path] = holdLine(p);
  return { ...p, n: Number(n), path };
};
const cli = (args, extra = {}) => {
  const r = spawnSync("bash", [LEASE_SH, ...args], { env: { ...env, ...extra }, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, status: r.status };
};
const dir = (kind, n) => join(env[ROOT_VAR], kind, String(n));

const SLOW = { timeout: scaledWait(40_000) };
// A take or wait meant to give up after 1 s polls once a second, so its message
// reads a whole second (its limit counts wall time, RISA-2239).
const GIVE_UP = (kind) => ({ [`RISA_${kind.toUpperCase()}_POLL`]: "1" });
// holdAll(kind, labels, extra) → those holds, taken at once (each by its own
// start-up), in slot order (the first holds lease 1), as one at a time took them.
const holdAll = async (kind, labels, extra) =>
  (await Promise.all(labels.map((label) => hold(kind, label, extra)))).sort((x, y) => x.n - y.n);

describe("taking and waiting", SLOW, () => {
  it("lets three takers of a three-slot kind in, and the fourth waits for a release", async () => {
    const extra = { RISA_TRIO_SLOTS: "3" };
    const held = await holdAll("trio", ["one", "two", "three"], extra);
    expect(held.map((h) => h.n).sort()).toEqual([1, 2, 3]);

    const fourth = start(["hold", "trio", "--label", "four"], extra);
    await until(() => fourth.err.includes("All 3 trio leases are taken; waiting"));
    await sleep(POLLS);
    expect(holdLine(fourth)).toBeNull();
    const { out } = cli(["holders", "trio"], extra);
    expect(out).toMatch(/^trio leases: 3 of 3 held$/m);
    for (const label of ["one", "two", "three"])
      expect(out).toMatch(new RegExp(`lease \\d: \\S+: ${label} \\(pid \\d+`));

    const two = held.find((h) => h.n === 2);
    two.child.kill("SIGTERM");
    await until(() => holdLine(fourth), 8000);
    expect(holdLine(fourth)[1]).toBe("2");
    expect(fourth.err).toMatch(/Took trio lease 2 of 3 after waiting/);
    for (const h of [...held, fourth]) h.child.stdin.end();
    await Promise.all([...held, fourth].map((h) => h.exit));
    expect(cli(["holders", "trio"], extra).out).toMatch(/^trio leases: 0 of 3 held$/m);
  });

  it("gives up after --wait seconds with exit 75, naming the holders, and still takes a free slot at once", async () => {
    const h = await hold("solo", "holding it");
    const r = cli(["take", "solo", "--wait", "1"], GIVE_UP("solo"));
    expect(r.status).toBe(75);
    expect(r.err).toMatch(/lease 1: \S+: holding it/);
    h.child.stdin.end();
    await h.exit;
    const free = cli(["take", "solo", "--wait", "1", "--pid", String(process.pid)]);
    expect(free.status).toBe(0);
    expect(free.err).not.toContain("waiting");
    expect(cli(["release", "solo", "--pid", String(process.pid)]).status).toBe(0);
  });

  // RISA-2254: lease.sh sources only lib.sh's top; the project config's reads (a
  // Node start on a cache miss) cost every take a fifth of a second.
  it("takes and releases without reading the project config", () => {
    const bad = { ...env, RISA_CONFIG: join(root, "no-such-risa.json") };
    const pid = String(process.pid);
    const take = spawnSync("bash", [LEASE_SH, "take", "noconfig", "--wait", "5", "--pid", pid], {
      env: bad,
      encoding: "utf8",
    });
    expect(take.stderr).not.toContain("config");
    expect(take.status).toBe(0);
    expect(existsSync(join(take.stdout.trim(), "name"))).toBe(true);
    const release = spawnSync("bash", [LEASE_SH, "release", "noconfig", "--pid", pid], { env: bad });
    expect(release.status).toBe(0);
    expect(existsSync(take.stdout.trim())).toBe(false);
  });

  it("takes over a lease whose holder was killed", async () => {
    const h = await hold("killed", "doomed");
    h.child.kill("SIGKILL");
    await h.exit;
    expect(existsSync(join(h.path, "name"))).toBe(true); // a SIGKILL runs no trap
    expect(cli(["holders", "killed"]).out).toMatch(/lease 1: stale, \S+: doomed \(pid \d+.*isn't running/);

    const r = cli(["take", "killed", "--wait", "3", "--label", "next", "--pid", String(process.pid)]);
    expect(r.status).toBe(0);
    expect(r.err).toMatch(/Taking over stale killed lease 1: \S+: doomed/);
    expect(r.out.trim()).toBe(dir("killed", 1));
    expect(readFileSync(join(dir("killed", 1), "name"), "utf8")).toMatch(/^check=next$/m);
    expect(cli(["release", "killed", "--pid", String(process.pid)]).status).toBe(0);
    expect(existsSync(dir("killed", 1))).toBe(false);
  });

  // RISA-1486: a stale lease goes on the first poll after its holder does, by
  // whichever waiter polls first, and the slot still goes by the queue.
  it("takes over a lease whose holder died on a waiter's next poll, whatever its place in the queue", async () => {
    const extra = { RISA_NEXTPOLL_SLOTS: "1" };
    const h = await hold("nextpoll", "holder", extra);
    // a queues first and polls slowly; b queues behind it and polls fast.
    const a = start(["hold", "nextpoll", "--label", "a"], { ...extra, RISA_NEXTPOLL_POLL: "1.5" });
    await until(() => a.err.includes("All 1 nextpoll leases are taken; waiting"));
    const b = start(["hold", "nextpoll", "--label", "b"], { ...extra, RISA_NEXTPOLL_POLL: "0.05" });
    await until(() => b.err.includes("All 1 nextpoll leases are taken; waiting"));
    await sleep(POLLS); // a live holder is never taken over
    expect(a.err + b.err).not.toContain("Taking over");

    h.child.kill("SIGKILL");
    // b, polling every 50 ms, takes it over within a few polls, long before a's
    // next poll would, let alone a wait's limit.
    await until(() => /Taking over stale nextpoll lease 1/.test(b.err), 1500);
    expect(b.err).toMatch(/Taking over stale nextpoll lease 1: \S+: holder \(pid \d+.*isn't running/);
    await until(() => holdLine(a), 4000); // a, first in the queue, takes the freed slot
    expect(holdLine(b)).toBeNull();
    a.child.stdin.end();
    await until(() => holdLine(b), 8000);
    b.child.stdin.end();
    await Promise.all([a.exit, b.exit]);
  });

  it("records the holder's start time, and takes over a lease whose pid now runs another process", async () => {
    const extra = { RISA_REUSED_SLOTS: "1" };
    const live = await hold("reused", "live");
    const name = readFileSync(join(live.path, "name"), "utf8");
    const pstart = /^pstart=(.+)$/m.exec(name)[1];
    const ps = execFileSync("ps", ["-p", String(live.child.pid), "-o", "lstart="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    });
    expect(pstart).toBe(ps.trim().split(/\s+/).join(" "));
    // The same name file with another start time: the pid is a lease.sh
    // process, as a reused one may well be, but not the one that took it.
    writeFileSync(join(live.path, "name"), name.replace(/^pstart=.*$/m, "pstart=Mon Jan  1 00:00:00 2001"));
    expect(cli(["holders", "reused"], extra).out).toMatch(
      /lease 1: stale, \S+: live \(pid \d+.*isn't running/,
    );
    const r = cli(["take", "reused", "--wait", "3", "--label", "next", "--pid", String(process.pid)], extra);
    expect(r.status).toBe(0);
    expect(r.err).toMatch(/Taking over stale reused lease 1: \S+: live/);
    expect(readFileSync(join(dir("reused", 1), "name"), "utf8")).toMatch(/^check=next$/m);
    cli(["release", "reused", "--pid", String(process.pid)], extra);
    live.child.stdin.end();
    await live.exit;
  });

  it("lets two waiters on one stale lease make only one taker", async () => {
    const extra = { RISA_TWOSTALE_SLOTS: "1" };
    const h = await hold("twostale", "doomed", extra);
    h.child.kill("SIGKILL");
    await h.exit;
    const waiters = ["x", "y"].map((label) => start(["hold", "twostale", "--label", label], extra));
    await until(() => waiters.some(holdLine), 8000);
    await sleep(POLLS);
    expect(waiters.filter(holdLine)).toHaveLength(1);
    expect(cli(["holders", "twostale"], extra).out).toMatch(/^twostale leases: 1 of 1 held$/m);
    const [first, second] = holdLine(waiters[0]) ? waiters : [...waiters].reverse();
    first.child.stdin.end();
    await until(() => holdLine(second), 8000);
    second.child.stdin.end();
    await Promise.all(waiters.map((w) => w.exit));
  });

  // B-867: on CI a takeover removed a lease made a moment before, a second taker
  // made the slot again, and both went ahead. Here the test makes that
  // interleaving by hand: each taker stops after its mkdir, before writing its
  // name file (the test hook, `write:<marker>`), and goes on once MARKER.go exists.
  it.each([
    ["the first taker writes first", ["a", "b"]],
    ["the second taker writes first", ["b", "a"]],
  ])("never lets two takers hold one slot when it is made twice (%s)", async (_, order) => {
    const kind = `race-${order[0]}`;
    const takers = {};
    for (const who of ["a", "b"]) {
      const marker = join(root, `${kind}-${who}`);
      // (start's object, not a copy: its out and err grow as the taker writes)
      takers[who] = Object.assign(start(["hold", kind, "--label", who], { [PAUSE_VAR]: `write:${marker}` }), {
        marker,
      });
      await until(() => existsSync(marker));
      expect(existsSync(dir(kind, 1))).toBe(true);
      // a's slot goes as a takeover's rm -rf took it; b then makes it again.
      if (who === "a") rmSync(dir(kind, 1), { recursive: true });
    }
    const [first, second] = order.map((who) => takers[who]);
    writeFileSync(`${first.marker}.go`, "");
    await until(() => holdLine(first));
    expect(holdLine(first)[1]).toBe("1");
    writeFileSync(`${second.marker}.go`, "");
    await until(() => second.err.includes("All 1 race"));
    expect(holdLine(second)).toBeNull();
    expect(readFileSync(join(dir(kind, 1), "name"), "utf8")).toMatch(
      new RegExp(`^check=${order[0]}\\npid=${first.child.pid}$`, "m"),
    );
    expect(cli(["holders", kind]).out).toMatch(/^race-\w leases: 1 of 1 held$/m);

    first.child.stdin.end();
    expect(await first.exit).toBe(0);
    await until(() => holdLine(second), 8000);
    expect(readFileSync(join(dir(kind, 1), "name"), "utf8")).toMatch(new RegExp(`^check=${order[1]}$`, "m"));
    second.child.stdin.end();
    expect(await second.exit).toBe(0);
    expect(existsSync(dir(kind, 1))).toBe(false);
  });

  it("leaves a lone taker's name file whole, with no temp file beside it", async () => {
    const h = await hold("lone", "alone");
    expect(readFileSync(join(h.path, "name"), "utf8")).toMatch(/^check=alone\npid=\d+$/m);
    expect(execFileSync("ls", ["-A", h.path], { encoding: "utf8" }).trim()).toBe("name");
    h.child.stdin.end();
    expect(await h.exit).toBe(0);
  });
});

describe("waiting for a worktree's lease to go (lease.sh wait, pnpm prd wait)", SLOW, () => {
  const wt = { lease_worktree: "wt-a" };
  // pnpm prd wait names the worktree it runs in: outside git, its directory's name.
  const prdWait = (args, extra = {}) => {
    const cwd = join(root, "wt-a");
    mkdirSync(cwd, { recursive: true });
    const child = spawnGroup(process.execPath, [FRONT, "wait", ...args], {
      cwd,
      env: { ...env, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    const p = { child, out: "", err: "" };
    child.stdout.on("data", (d) => (p.out += d));
    child.stderr.on("data", (d) => (p.err += d));
    p.exit = new Promise((r) => child.once("exit", (code, signal) => r(code ?? signal)));
    return p;
  };

  // waitHelp() → risa wait --help's text, read once for the cases that read it.
  let help;
  const waitHelp = () =>
    (help ??= spawnSync(process.execPath, [FRONT, "wait", "--help"], { env, encoding: "utf8" }).stdout);

  // checkLine(worktree, code, extra) → a check log line as check-run.sh writes it.
  const checkLine = (worktree, code, { step = "", failed = "" } = {}) =>
    [
      "2026-11-28T10:00:00Z",
      worktree,
      "slice/x/1",
      "slice",
      "slice hand-off",
      "42",
      "1.0",
      "1.2",
      String(code),
      "3",
      "90",
      "0",
      step,
      failed,
      "",
      "",
      "",
      "unit:40",
    ].join("\t") + "\n";

  it("returns once the worktree's check lease is released, printing the result it recorded", async () => {
    // An older result, and another worktree's, aren't this check's.
    writeFileSync(env.RISA_CHECK_LOG, checkLine("wt-a", 1, { step: "unit", failed: "old.test.mjs" }));
    const h = await hold("check", "pnpm check (quick)", wt);
    const w = start(["wait", "check", "--worktree", "wt-a", "--timeout", "30"]);
    // The holder's line comes after the waiting line, maybe in a later chunk (RISA-2682).
    await until(() => /wt-a: pnpm check \(quick\) \(pid \d+/.test(w.out));
    expect(w.out).toContain("Waiting (up to 0m30s) for wt-a's check:");
    await sleep(POLLS);
    expect(w.child.exitCode).toBeNull();
    appendFileSync(env.RISA_CHECK_LOG, checkLine("wt-b", 1) + checkLine("wt-a", 0));
    h.child.stdin.end();
    await h.exit;
    expect(await w.exit).toBe(0);
    expect(w.out).toMatch(/wt-a's check is done \(waited/);
    expect(w.out).toContain(`Its result, in ${env.RISA_CHECK_LOG}:`);
    expect(w.out).toContain('passed: the slice check "slice hand-off", 42 s, started 2026-11-28T10:00:00Z');
    expect(w.out).toContain("2026-11-28T10:00:00Z | wt-a | slice/x/1 | slice");
    expect(w.out).not.toMatch(/failed \(exit|old\.test/);
  });

  it("waits for a check that runs no test files, which holds no lease, and prints its own result (RISA-2949)", async () => {
    writeFileSync(env.RISA_CHECK_LOG, checkLine("wt-a", 1, { step: "unit", failed: "old.test.mjs" }));
    const go = join(root, "no-lease-go");
    const run = start(
      [
        "run",
        "check",
        "--worktree",
        "wt-a",
        "--label",
        "pnpm check (slice)",
        "--",
        "sh",
        "-c",
        `while [ ! -f "${go}" ]; do sleep 0.05; done`,
      ],
      { RISA_LEASE_NO_TESTS: "1" },
    );
    // The record is written before the take's line, so a wait begun at the line finds it (RISA-3707).
    const unleased = join(env[ROOT_VAR], "check", ".unleased");
    await until(() => run.err.includes("RISA-2939"));
    expect(
      readdirSync(unleased).some((p) => /^started=/m.test(readFileSync(join(unleased, p, "name"), "utf8"))),
    ).toBe(true);
    const w = start(["wait", "check", "--worktree", "wt-a", "--timeout", "30"]);
    await until(() => w.out.includes("Waiting (up to 0m30s) for wt-a's check:"));
    await sleep(POLLS);
    expect(w.child.exitCode).toBeNull();
    appendFileSync(env.RISA_CHECK_LOG, checkLine("wt-a", 0));
    writeFileSync(go, "");
    expect(await run.exit).toBe(0);
    expect(await w.exit).toBe(0);
    expect(w.out).toContain('passed: the slice check "slice hand-off"');
    expect(w.out).not.toMatch(/failed \(exit|old\.test/);
  });

  it("waits for a browser run's record from before its take, and prints the run's result (RISA-2000)", async () => {
    const event = (check, result) =>
      JSON.stringify({ time: "2026-11-28T10:00:00Z", kind: "browser", check, result, worktree: "wt-a" }) +
      "\n";
    writeFileSync(env.RISA_RUN_LOG, event("old", "pass"));
    // A run that has marked itself and not yet taken its lease (commands/browser.sh).
    const script =
      'source "$1"; lease_worktree=wt-a; lease_unleased_mark browser starting "no lease yet"; echo marked; ' +
      "read -r _; lease_unleased_drop; read -r _";
    const run = spawnGroup("bash", ["-c", script, "starting", LEASE_SH], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    children.push(run);
    let ran = "";
    run.stdout.on("data", (d) => (ran += d));
    await until(() => ran.includes("marked"));
    expect(readdirSync(join(env[ROOT_VAR], "browser", ".unleased"))).toEqual([String(run.pid)]);
    const w = start(["wait", "browser", "--worktree", "wt-a", "--timeout", "30"]);
    await until(() => w.out.includes("Waiting (up to 0m30s) for wt-a's browser:"));
    await sleep(POLLS);
    expect(w.child.exitCode).toBeNull();
    appendFileSync(env.RISA_RUN_LOG, event("login", "fail"));
    run.stdin.write("\n"); // the record goes; the pid lives on
    expect(await w.exit).toBe(1);
    expect(w.out).toContain("  login: fail\n");
    expect(w.out).not.toContain('"check":"old"');
    run.stdin.end();
  });

  it("lease_unleased_drop leaves the same run's lease, and lease_release still frees it (RISA-2000)", () => {
    const leases = join(root, "drop-browser");
    const script =
      'source "$1"; lease_worktree=wt-a; lease_unleased_mark browser starting "no lease yet"; ' +
      'lease_take browser "drop" || exit 9; p=$lease_path; lease_unleased_drop; ' +
      "[[ -f $p/name && -z $lease_unleased ]] || exit 10; " +
      '[[ -z $(ls -A "${p%/*}/.unleased" 2>/dev/null) ]] || exit 11; ' +
      "lease_release; [[ ! -e $p ]] || exit 12";
    const r = runGroup("bash", ["-c", script, "drop", LEASE_SH], {
      env: { ...env, RISA_BROWSER_LEASES: leases },
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
  });

  it("says a check that vanished recorded no result, and exits 1 (not 75)", async () => {
    writeFileSync(env.RISA_CHECK_LOG, checkLine("wt-a", 0));
    const h = await hold("check", "pnpm check (quick)", wt);
    const w = start(["wait", "check", "--worktree", "wt-a", "--timeout", "30"]);
    await until(() => w.out.includes("Waiting (up to 0m30s) for wt-a's check:"));
    h.child.kill("SIGKILL");
    await h.exit;
    expect(await w.exit).toBe(1);
    expect(w.err.trim()).toBe("the check ended with no result recorded: rerun it");
    expect(w.out).not.toContain("Its result");
  });

  it("prints a failed check's outcome, and with no check to wait for, the last one recorded", async () => {
    writeFileSync(
      env.RISA_CHECK_LOG,
      checkLine("wt-a", 1, { step: "unit", failed: "a.test.mjs,b.test.mjs" }),
    );
    const r = cli(["wait", "check", "--worktree", "wt-a", "--timeout", "1"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("wt-a holds no check lease.");
    expect(r.out).toContain("Its last check result");
    expect(r.out).toContain("failed (exit 1): the slice check");
    expect(r.out).toContain("; step unit; failed: a.test.mjs,b.test.mjs");
    const none = cli(["wait", "check", "--worktree", "wt-c", "--timeout", "1"]);
    expect(none.status).toBe(0);
    expect(none.out).toBe("wt-c holds no check lease.\n");
  });

  it("prints the browser checks' results from the run log", async () => {
    const event = (worktree, check, result) =>
      JSON.stringify({
        time: "2026-11-28T10:00:00Z",
        kind: "browser",
        check,
        result,
        seconds: 30,
        worktree,
      }) + "\n";
    writeFileSync(env.RISA_RUN_LOG, event("wt-a", "old", "fail"));
    const h = await hold("browser", "browser check", wt);
    const w = start(["wait", "browser", "--worktree", "wt-a", "--timeout", "30"]);
    await until(() => w.out.includes("for wt-a's browser:"));
    appendFileSync(env.RISA_RUN_LOG, event("wt-a", "login", "pass") + event("wt-b", "other", "fail"));
    h.child.stdin.end();
    await h.exit;
    expect(await w.exit).toBe(0);
    expect(w.out).toContain("  login: pass\n");
    expect(w.out).not.toMatch(/"check":"(old|other)"/);
  });

  it("reads a suite's results since its lease was taken, so a wait begun mid-suite sees an early failure", async () => {
    const event = (check, result) =>
      JSON.stringify({ time: "2026-11-28T10:00:00Z", kind: "browser", check, result, worktree: "wt-a" }) +
      "\n";
    writeFileSync(env.RISA_RUN_LOG, event("before", "fail"));
    const h = await hold("browser", "browser suite", wt);
    expect(readFileSync(join(h.path, "name"), "utf8")).toMatch(/^from=\d+$/m);
    // The suite's first check fails before anyone waits; the second passes after.
    appendFileSync(env.RISA_RUN_LOG, event("signup", "fail"));
    const w = start(["wait", "browser", "--worktree", "wt-a", "--timeout", "30"]);
    await until(() => w.out.includes("for wt-a's browser:"));
    await sleep(POLLS);
    appendFileSync(env.RISA_RUN_LOG, event("login", "pass"));
    h.child.stdin.end();
    await h.exit;
    expect(await w.exit).toBe(1);
    expect(w.out).toContain("  signup: fail\n");
    expect(w.out).toContain("  login: pass\n");
    expect(w.out).not.toContain('"check":"before"');
  });

  it("exits 75 at its timeout while the lease is held, and ignores other worktrees' holders", async () => {
    const h = await hold("check", "held by a", wt);
    const w = prdWait(["--timeout", "1"], GIVE_UP("check"));
    expect(await w.exit).toBe(75);
    expect(w.err).toMatch(/wt-a: held by a/);
    const other = cli(["wait", "check", "--worktree", "wt-b", "--timeout", "1"]);
    expect(other.status).toBe(0);
    expect(other.out).toMatch(/wt-b holds no check lease/);
    h.child.stdin.end();
    await h.exit;
    expect(cli(["wait", "check", "--worktree", "wt-a", "--timeout", "1"]).status).toBe(0);
  });

  it("defaults to a 160 s timeout, under the harness's foreground limit, and exits 75 at it", async () => {
    // The wait's clock is wall time (RISA-2239), so this reads the limit it
    // announces, then ends it by a release; the timeout test covers giving up.
    const h = await hold("check", "held by a", wt);
    const w = prdWait([]);
    await until(() => /Waiting \(up to 2m40s\) for wt-a's check:/.test(w.out));
    h.child.stdin.end();
    await h.exit;
    expect(await w.exit).toBe(1); // done, with no result recorded
    const help = waitHelp();
    expect(help).toMatch(/\(default 160 s,\s+under the harness's ~170 s foreground limit\)/);
  });

  it("counts a check still queued for a lease, and forgets it once it takes one or is killed", async () => {
    const extra = { RISA_QUEUE_SLOTS: "1" };
    const first = await hold("queue", "first", { ...extra, lease_worktree: "wt-other" });
    const queued = start(["hold", "queue", "--label", "queued"], { ...extra, ...wt });
    await until(() => queued.err.includes("All 1 queue leases are taken; waiting"));
    const w = cli(["wait", "queue", "--worktree", "wt-a", "--timeout", "1"], {
      ...extra,
      ...GIVE_UP("queue"),
    });
    expect(w.status).toBe(75);
    expect(w.err).toMatch(/wt-a: queued \(waiting for a lease\)/);

    first.child.stdin.end();
    await until(() => holdLine(queued), 8000);
    const waiting = join(env[ROOT_VAR], "queue", ".waiting");
    expect(existsSync(join(waiting, String(queued.child.pid)))).toBe(false);
    queued.child.stdin.end();
    await Promise.all([first.exit, queued.exit]);

    const blocker = await hold("queue", "blocker", { ...extra, lease_worktree: "wt-other" });
    const doomed = start(["hold", "queue", "--label", "doomed"], { ...extra, ...wt });
    await until(() => doomed.err.includes("waiting"));
    doomed.child.kill("SIGKILL");
    await doomed.exit;
    expect(cli(["wait", "queue", "--worktree", "wt-a", "--timeout", "1"], extra).status).toBe(0);
    blocker.child.stdin.end();
    await blocker.exit;
  });

  it("is in risa wait --help, defaulting to the check kind", () => {
    const help = waitHelp();
    expect(help).toMatch(/^ {4}wait \[check\|browser\|<kind>\] \[--timeout <s>\]/m);
    expect(help).toContain("never `pgrep -f`");
  });
});

describe("releasing", SLOW, () => {
  it("releases a hold on SIGTERM", async () => {
    const h = await hold("term", "held");
    expect(existsSync(h.path)).toBe(true);
    h.child.kill("SIGTERM");
    expect(await h.exit).toBe(143);
    expect(existsSync(h.path)).toBe(false);
  });

  // B-742: a TERM between the lease's mkdir and lease_path= left the directory behind.
  it.each([
    ["hold", ["hold", "window", "--label", "held"]],
    ["run", ["run", "window", "--", "true"]],
  ])("leaves no lease when %s is TERMed between making the lease and recording it", async (_, args) => {
    const marker = join(root, `window-${args[0]}`);
    const p = start(args, { [PAUSE_VAR]: marker });
    await until(() => existsSync(marker));
    expect(existsSync(dir("window", 1))).toBe(true); // made, not yet recorded
    p.child.kill("SIGTERM");
    expect(await p.exit).toBe(143);
    expect(existsSync(dir("window", 1))).toBe(false);
  });

  it("releases a hold when its stdin closes or its watched pid exits", async () => {
    const h = await hold("eof", "held");
    h.child.stdin.end();
    expect(await h.exit).toBe(0);
    expect(existsSync(h.path)).toBe(false);

    const watched = spawn("sleep", ["30"]);
    children.push(watched);
    const w = start(["hold", "eof", "--watch", String(watched.pid)]);
    await until(() => holdLine(w));
    watched.kill("SIGKILL");
    expect(await w.exit).toBe(0);
    expect(existsSync(dir("eof", 1))).toBe(false);
  });

  it("run holds the lease while its command runs, exits with its code, and stops it on SIGTERM", async () => {
    const r = cli(["run", "runk", "--label", "fake", "--", "sh", "-c", 'ls "$0"; exit 3', dir("runk", 1)]);
    expect(r.status).toBe(3);
    expect(r.out).toMatch(/^name$/m); // the lease existed while the command ran
    expect(existsSync(dir("runk", 1))).toBe(false);

    const marker = join(root, "run-marker");
    const p = start(["run", "runk", "--", "sh", "-c", `echo $$ > ${marker}; sleep 30`]);
    await until(() => existsSync(marker) && readFileSync(marker, "utf8").trim() !== "");
    const pid = Number(readFileSync(marker, "utf8"));
    p.child.kill("SIGTERM");
    expect(await p.exit).toBe(143);
    expect(existsSync(dir("runk", 1))).toBe(false);
    await until(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 3000);
  });

  // RISA-3689: after a give, a new taker's lease has no name file for a moment.
  it("leaves a given lease to its new taker, not yet named, when the run exits", async () => {
    const gave = join(root, "given-gave");
    const go = join(root, "given-go");
    const marker = join(root, "given-write");
    const cmd = `set -- $RISA_LEASE_HELD; bash "$0" give "$1" "$2" --pid "$3" && touch ${gave}; until [ -e ${go} ]; do sleep 0.05; done`;
    const r = start(["run", "given", "--", "sh", "-c", cmd, LEASE_SH]);
    await until(() => existsSync(gave));
    const h = start(["hold", "given"], { [PAUSE_VAR]: `write:${marker}` });
    await until(() => existsSync(marker));
    writeFileSync(go, "");
    expect(await r.exit).toBe(0);
    expect(existsSync(dir("given", 1))).toBe(true);
    writeFileSync(`${marker}.go`, "");
    await until(() => holdLine(h));
    expect(holdLine(h)[1]).toBe("1");
  });

  // RISA-1222: children first let the shell reap its killed sleep and print "Terminated: 15".
  it("lease_kill_tree ends a shell and its child, the shell first, with nothing on its stderr", async () => {
    const shell = spawn("bash", ["-c", "sleep 30; echo after"], { stdio: ["ignore", "pipe", "pipe"] });
    children.push(shell);
    let err = "";
    shell.stderr.on("data", (d) => (err += d));
    const exit = new Promise((r) => shell.once("exit", (code, signal) => r(code ?? signal)));
    const kids = () => spawnSync("pgrep", ["-P", String(shell.pid)], { encoding: "utf8" }).stdout.trim();
    await until(() => kids() !== "");
    const sleepPid = Number(kids());
    const r = spawnSync(
      "bash",
      ["-c", 'source "$1"; lease_kill_tree "$2"', "kill-tree", LEASE_SH, String(shell.pid)],
      {
        env,
        encoding: "utf8",
      },
    );
    expect(r.status).toBe(0);
    expect(await exit).toBe("SIGTERM");
    await until(() => {
      try {
        process.kill(sleepPid, 0);
        return false;
      } catch {
        return true;
      }
    }, 3000);
    expect(err).not.toMatch(/Terminated/);
  });

  // RISA-1389: a waiter's folder going before the read prints no error.
  it("lease_field reads a name file that is gone as nothing, with nothing on stderr", () => {
    const dir = realpathSync(tempDir("lease-field-"));
    const r = spawnSync(
      "bash",
      ["-c", 'source "$1"; lease_field "$2" pid; lease_field "$2/gone" pid', "field", LEASE_SH, dir],
      { env, encoding: "utf8" },
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("");
  });
});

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

// RISA-4065: a timing pass polled 3 h for a 1-minute load of 4 while other loops' checks
// kept the load up. A quiet run holds new check takes off until the load falls (stubbed
// here by a file the test rewrites as held checks end), or its ceiling passes.
describe("a quiet run gets a quiet machine (RISA-4065)", SLOW, () => {
  const RUN_SH = new URL("./lease-run.sh", import.meta.url).pathname;
  // quiet(name, extra, args, then) → `lease run --quiet ARGS` whose command writes the load
  // it ran at, then runs THEN (a shell line).
  const quiet = (name, extra, args = [], then = ":") => {
    const seen = join(root, `${name}.seen`);
    const child = spawnGroup(
      "bash",
      [
        RUN_SH,
        "run",
        "--quiet",
        ...args,
        "--label",
        name,
        "--",
        "bash",
        "-c",
        `echo "$RISA_QUIET_LOAD $RISA_QUIET" > "${seen}"; ${then}`,
      ],
      { env: { ...env, ...extra }, stdio: ["ignore", "ignore", "pipe"] },
    );
    children.push(child);
    const p = { err: "", seen: () => (existsSync(seen) ? readFileSync(seen, "utf8").trim() : null) };
    child.stderr.on("data", (d) => (p.err += d));
    p.exit = new Promise((r) => child.once("exit", (code, signal) => r(code ?? signal)));
    return p;
  };

  it("holds new check takes off while the load is high, runs once it falls, then lets them in", async () => {
    const load = join(root, "quiet-load");
    writeFileSync(load, "20.00 20.00 20.00\n");
    const extra = {
      [ROOT_VAR]: join(root, "quiet", "leases"),
      RISA_CHECK_SLOTS: "3",
      RISA_LEASE_LOAD_FILE: load,
      RISA_LEASE_CORES: "16",
    };
    const held = await holdAll("check", ["one", "two"], extra);
    const q = quiet("quiet", extra);
    await until(
      () => q.err.includes("waiting for the 1-minute load"),
      10_000,
      () => q.err,
    );
    expect(existsSync(join(extra[ROOT_VAR], "check", "3"))).toBe(true); // the quiet run holds the third slot
    // The load falls within twice the bound (RISA-4073): from here the quiet run holds new takes off.
    writeFileSync(load, "7.00 18.00 20.00\n");
    const slice = start(["hold", "check", "--label", "slice check"], extra);
    await until(
      () => slice.err.includes("A quiet run holds new check takes off"),
      10_000,
      () => slice.err,
    );
    // A held check ends and its slot is free, yet the slice check takes none while the load is high.
    held[0].child.stdin.end();
    await held[0].exit;
    writeFileSync(load, "6.00 18.00 20.00\n");
    await sleep(POLLS);
    expect(holdLine(slice)).toBeNull();
    expect(q.seen()).toBeNull();
    // The other ends: the load falls under the bound (a quarter of 16 cores) and the quiet run runs.
    held[1].child.stdin.end();
    await held[1].exit;
    writeFileSync(load, "3.50 12.00 20.00\n");
    expect(await q.exit).toBe(0);
    expect(q.seen()).toBe("3.50 1");
    // Its hold ended with it: the slice check takes a slot.
    await until(() => holdLine(slice), 8000);
    slice.child.stdin.end();
    await slice.exit;
  });

  // RISA-4073: a quiet run held every check off for its whole 20-minute ceiling at a load
  // that never neared its bound. Above twice the bound it holds nothing off.
  it("lets a check take a free slot while the load stays well above the quiet run's bound", async () => {
    const load = join(root, "quiet-high-load");
    writeFileSync(load, "20.00 20.00 20.00\n");
    const extra = {
      [ROOT_VAR]: join(root, "quiet-high", "leases"),
      RISA_CHECK_SLOTS: "3",
      RISA_LEASE_LOAD_FILE: load,
      RISA_LEASE_CORES: "16",
    };
    const held = await holdAll("check", ["one", "two"], extra);
    const q = quiet("high", extra);
    await until(
      () => q.err.includes("waiting for the 1-minute load"),
      10_000,
      () => q.err,
    );
    const slice = start(["hold", "check", "--label", "slice check"], extra);
    await sleep(POLLS);
    held[0].child.stdin.end();
    await held[0].exit;
    await until(() => holdLine(slice), 8000);
    expect(slice.err).not.toContain("quiet run");
    expect(q.seen()).toBeNull(); // still waiting for its quiet machine, holding its slot
    slice.child.stdin.end();
    await slice.exit;
  });

  // RISA-4067: two quiet runs at once each waited behind the other's mark to their ceiling.
  it("lets two quiet runs at once run one after the other", async () => {
    const load = join(root, "quiet-two-load");
    const order = join(root, "quiet-two-order");
    writeFileSync(load, "20.00 20.00 20.00\n");
    const extra = {
      [ROOT_VAR]: join(root, "quiet-two", "leases"),
      RISA_CHECK_SLOTS: "1",
      RISA_CHECK_SHORT_SLOTS: "0",
      RISA_CHECK_WAIT: "15",
      RISA_LEASE_LOAD_FILE: load,
      RISA_LEASE_CORES: "16",
    };
    const one = await hold("check", "one", extra);
    const step = (name) => `echo "start ${name}" >> "${order}"; sleep 0.3; echo "end ${name}" >> "${order}"`;
    const runs = ["a", "b"].map((name) => quiet(`two-${name}`, extra, [], step(name)));
    // Both marked and queued before either takes: the case that waited.
    await until(
      () => runs.every((q) => q.err.includes("(up to")),
      10_000,
      () => runs.map((q) => q.err).join("\n--\n"),
    );
    expect(readdirSync(join(extra[ROOT_VAR], "check", ".quiet"))).toHaveLength(2);
    writeFileSync(load, "1.00 1.00 1.00\n");
    one.child.stdin.end();
    await one.exit;
    expect(await Promise.all(runs.map((q) => q.exit))).toEqual([0, 0]);
    const lines = readFileSync(order, "utf8").trim().split("\n");
    expect(lines.map((l) => l.split(" ")[0])).toEqual(["start", "end", "start", "end"]);
    expect(lines[0].split(" ")[1]).toBe(lines[1].split(" ")[1]);
  });

  // RISA-4068: with a landing's check queued, the hold went unread, and a short check took
  // the short slot past the waiting quiet run.
  it("keeps a short check off the short slot while a quiet run waits behind a landing", async () => {
    const load = join(root, "quiet-landing-load");
    writeFileSync(load, "6.00 6.00 6.00\n"); // within the quiet run's near bound: its hold stands
    const extra = {
      [ROOT_VAR]: join(root, "quiet-landing", "leases"),
      RISA_CHECK_SLOTS: "1",
      RISA_LEASE_LOAD_FILE: load,
      RISA_LEASE_CORES: "16",
    };
    await hold("check", "one", extra);
    const landing = start(["hold", "check", "--label", "landing"], { ...extra, [PRIORITY_VAR]: "1" });
    await until(
      () => landing.err.includes("as a landing's check"),
      10_000,
      () => landing.err,
    );
    const q = quiet("landing-quiet", extra, ["--expect", "600"]);
    await until(
      () => q.err.includes("(up to"),
      10_000,
      () => q.err,
    );
    const short = start(["hold", "check", "--label", "short"], { ...extra, RISA_LEASE_EXPECT: "10" });
    await until(
      () => holdLine(short) || short.err.includes("A quiet run holds new check takes off"),
      10_000,
      () => short.err,
    );
    await sleep(POLLS);
    expect(holdLine(short)).toBeNull();
  });

  it("runs past its ceiling anyway and records the load it ran at", async () => {
    const load = join(root, "quiet-busy-load");
    writeFileSync(load, "40.00 40.00 40.00\n");
    const q = quiet("busy", {
      [ROOT_VAR]: join(root, "quiet-busy", "leases"),
      RISA_LEASE_LOAD_FILE: load,
      RISA_LEASE_CORES: "16",
      RISA_LEASE_QUIET_MAX: "1",
    });
    expect(await q.exit).toBe(0);
    expect(q.seen()).toBe("40.00 0");
    expect(q.err).toMatch(/past its ceiling .* at a 1-minute load of 40\.00/);
  });
});

describe("a check that queued for its lease meets no load gate (RISA-2611)", SLOW, () => {
  const CHECK_RUN = new URL("./check-run.sh", import.meta.url).pathname;
  const LIB = new URL("./shared/lib.sh", import.meta.url).pathname;
  // A busy machine: the gate check-run.sh hands its command (lib.sh's check_gate, which
  // check-hook.sh calls after its static step; on here, vitest's config turns it off) waits RISA_LOAD_WAIT.
  const setup = (name) => {
    const at = join(root, name);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "load"), "9 9 9\n");
    return {
      at,
      extra: {
        [ROOT_VAR]: join(at, "leases"),
        RISA_LOAD_FILE: join(at, "load"),
        RISA_LOAD_GATE: "on",
        RISA_LOAD_BUSY: "4",
        RISA_LOAD_WAIT: "1",
        RISA_LOAD_POLL: "0.2",
        RISA_CHECK_POLL: "0.02",
      },
    };
  };
  // A slice check as check runs it: check-run.sh under `lease.sh run check`, its command
  // meeting the gate as check-hook.sh does, then writing its label to ORDER.
  const check = (label, order, extra) =>
    start(
      [
        "run",
        "check",
        "--label",
        label,
        "--",
        CHECK_RUN,
        "slice",
        label,
        "--",
        "bash",
        "-c",
        `source "${LIB}"; check_gate; echo "${label}" >> "${order}"`,
      ],
      extra,
    );
  // A slice check's command output is quiet: check-run.sh's own line names the gate's wait.
  const BUSY = /Waited \S+ for the load/;

  it("pays the gate with a free lease, as before", async () => {
    const { at, extra } = setup("gate-free");
    const lone = check("lone", join(at, "order"), extra);
    expect(await lone.exit).toBe(0);
    expect(lone.out).toMatch(BUSY);
  });

  it("skips it for the queued checks of 6 on 2 leases, the landing's first", async () => {
    const { at, extra } = setup("gate-queued");
    const order = join(at, "order");
    const held = await holdAll("check", ["one", "two"], extra);
    // Each slice's take beats into a state folder of its own at the end of each waiting round.
    const slices = [3, 4, 5].map((n) => {
      const state = join(at, `state-${n}`);
      mkdirSync(state);
      return Object.assign(check(`slice ${n}`, order, { ...extra, RISA_CHECK_STATE: state }), { state });
    });
    await until(() => slices.every((p) => p.err.includes("Expected wait")));
    const land = check("landing", order, { ...extra, [PRIORITY_VAR]: "1" });
    await until(() => land.err.includes("waiting as a landing's check"));
    // A slice's round that began before the landing queued could still claim the freed slot
    // past it (RISA-3332): wait for two beats of each slice, so its next round began after.
    const beat = (p) => {
      const st = statSync(join(p.state, "lease-wait"), { bigint: true, throwIfNoEntry: false });
      return st ? `${st.ino}:${st.mtimeNs}` : "";
    };
    const beats = slices.map((p) => ({ last: beat(p), seen: 0 }));
    await until(() =>
      slices.every((p, i) => {
        const now = beat(p);
        if (now !== beats[i].last) Object.assign(beats[i], { last: now, seen: beats[i].seen + 1 });
        return beats[i].seen >= 2;
      }),
    );
    // One slot freed at a time: two at once let a slice's command start beside the landing's and race its line.
    held[0].child.stdin.end();
    await until(() => existsSync(order) && readFileSync(order, "utf8").length > 0);
    held[1].child.stdin.end();
    const codes = await Promise.all([...slices, land].map((p) => p.exit));
    expect(codes.every((c) => c === 0)).toBe(true);
    for (const p of [...slices, land]) {
      expect(p.out).not.toMatch(BUSY);
      expect(p.out).toMatch(/queued for its lease and took a slot another check freed: no load gate wait/);
    }
    expect(readFileSync(order, "utf8").split("\n")[0]).toBe("landing");
    await Promise.all(held.map((h) => h.exit));
  });
});

describe("an outer check's state (RISA-3610)", SLOW, () => {
  it("never reaches a test: a queued take beats only into the state folder its case sets", async () => {
    // The global setup drops CHECK_VARS, so the fixture env spread from process.env holds none.
    for (const name of CHECK_VARS) {
      expect(process.env).not.toHaveProperty(name);
      expect(env).not.toHaveProperty(name);
    }
    const state = join(root, "beat-state");
    mkdirSync(state);
    const h = await hold("beatk", "holding it");
    const waiter = start(["hold", "beatk", "--label", "queued"], { RISA_CHECK_STATE: state });
    await until(() => existsSync(join(state, "lease-wait")));
    expect(readFileSync(join(state, "lease-wait"), "utf8")).toMatch(/^\d+ beatk \d+$/m);
    h.child.stdin.end();
    await until(() => holdLine(waiter));
    waiter.child.stdin.end();
    await Promise.all([h.exit, waiter.exit]);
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
      const dead = spawn("sleep", ["30"]);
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
    const r = spawnSync("bash", ["-c", script, "order", LEASE_SH, mark], {
      env: { ...env, [ROOT_VAR]: join(here, "leases") },
      encoding: "utf8",
    });
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("1800000000000000000\n1800000000000000006\n");
    removeTemp(here);
  });
});

// The variable a take gives its expected time in (seconds), placing it in the queue (RISA-1516).
const EXPECT_VAR = "RISA_LEASE_EXPECT";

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
    await Promise.all([h, land, slice].map((p) => p.exit));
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

describe("a short check takes its own slot past long holders (RISA-1561)", SLOW, () => {
  // The check kind's defaults (2 shared slots, 1 for short checks, short under 180 s) in a root of its own.
  const setup = async (name) => {
    const extra = { [ROOT_VAR]: join(root, name, "leases") };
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

  it("gives a short taker the extra slot at once while a long one waits; a second short one takes it once freed", async () => {
    const { held, short, long, second } = await setup("short-own");
    short.child.stdin.end();
    await until(() => holdLine(second), 8000);
    expect(holdLine(second)[1]).toBe("3");
    expect(second.err).toMatch(/took check lease 3, the short checks' own, after waiting \d+m\d\ds\./);
    // (no wait: the winner holds the one slot freed, so the loser has none to take)
    expect(holdLine(long)).toBeNull();
    held[0].child.stdin.end();
    await until(() => holdLine(long), 8000);
    expect(holdLine(long)[1]).toBe("1");
    await end([...held, short, long, second]);
  });

  it("gives a second short taker a freed shared slot ahead of the long waiter", async () => {
    const { held, short, long, second } = await setup("short-shared");
    held[0].child.stdin.end();
    await until(() => holdLine(second), 8000);
    expect(holdLine(second)[1]).toBe("1");
    // (no wait: the winner holds the one slot freed, so the loser has none to take)
    expect(holdLine(long)).toBeNull();
    await end([...held, short, long, second]);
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

describe(
  "under load: the wait counts slowed holders, and a short lease run takes the short slot (RISA-1844, RISA-1842)",
  SLOW,
  () => {
    const LEASE_RUN_SH = new URL("./lease-run.sh", import.meta.url).pathname;

    it("counts a holder past its usual time slowed by the load, and no load gate after its turn", async () => {
      // 4 cores at load 44: usual times count twice, the most; a 5-minute load over 8 would gate a check
      // for RISA_LOAD_WAIT, but a queued one meets no gate (RISA-2611).
      const extra = {
        [ROOT_VAR]: join(root, "load-wait", "leases"),
        RISA_LEASE_LOAD: "44",
        RISA_LEASE_CORES: "4",
        RISA_LOAD_WAIT: "120",
        RISA_LOAD_GATE: "on", // vitest's config turns it off
        RISA_LOAD_BUSY: "",
      };
      const held = await holdAll("check", ["over", "long"], { ...extra, [EXPECT_VAR]: "600" });
      // The first holder, 100 s usual, began 110 s ago: 200 s at this load, so 90 s left, not the 60 s floor.
      const name = join(held[0].path, "name");
      const was = readFileSync(name, "utf8");
      const now = Math.floor(Date.now() / 1000);
      writeFileSync(
        name,
        was.replace(/^expect=.*$/m, "expect=100").replace(/^started=.*$/m, `started=${now - 110}`),
      );
      const waiter = start(["hold", "check", "--label", "waiter"], { ...extra, [EXPECT_VAR]: "600" });
      await until(() => waiter.err.includes("Expected wait"));
      // 90 s left, no load gate after it: about 1m30s (a few seconds may pass).
      expect(waiter.err).toMatch(/over its usual 1m40s, 1m[23]\ds left at this load/);
      expect(waiter.err).toMatch(/Expected wait: about 1m[23]\ds \([^)]*2\.00x[^)]*\)\.\n/);
      for (const h of [...held, waiter]) h.child.stdin.end();
      await Promise.all([...held, waiter].map((h) => h.exit));
    });

    it("slows a usual time by what checks really lose to the load, not by the load over the cores (RISA-3877)", async () => {
      const extra = {
        [ROOT_VAR]: join(root, "load-real", "leases"),
        RISA_SOLO_SLOTS: "1",
        RISA_LEASE_CORES: "16",
        [EXPECT_VAR]: "900",
      };
      const [holder] = await holdAll("solo", ["fresh"], { ...extra, RISA_LEASE_LOAD: "158" });
      const told = async (load) => {
        const w = start(["hold", "solo", "--label", `at-${load}`], { ...extra, RISA_LEASE_LOAD: load });
        await until(() => w.err.includes("Expected wait"));
        w.child.kill("SIGTERM");
        await w.exit;
        return w;
      };
      // Load 158 on 16 cores is 9.87 times them: 900 s counts as 28m12s, where it was told 2h28m.
      const busy = await told("158");
      expect(busy.err).toContain("usual times at 1.88x for the 1-minute load 158.00 on 16 cores");
      expect(waitSecs(busy)).toBeGreaterThan(900);
      expect(waitSecs(busy)).toBeLessThanOrEqual(1692);
      // Under the cores a usual time counts as it is.
      const quiet = await told("12");
      expect(quiet.err).not.toContain("usual times at");
      expect(waitSecs(quiet)).toBeLessThanOrEqual(900);
      holder.child.stdin.end();
      await holder.exit;
    });

    // overrun(name, ago) → one solo lease, 100 s usual, rewritten as begun `ago` s back, no load.
    const overrun = async (name, ago) => {
      const extra = {
        [ROOT_VAR]: join(root, name, "leases"),
        RISA_SOLO_SLOTS: "1",
        RISA_LEASE_LOAD: "0.5",
        RISA_LEASE_CORES: "4",
      };
      const [holder] = await holdAll("solo", ["over"], { ...extra, [EXPECT_VAR]: "100" });
      const file = join(holder.path, "name");
      const now = Math.floor(Date.now() / 1000);
      writeFileSync(file, readFileSync(file, "utf8").replace(/^started=.*$/m, `started=${now - ago}`));
      return { extra, holder };
    };
    const waitSecs = (p) => {
      const [, m, s] = /Expected wait: about (\d+)m(\d+)s/.exec(p.err);
      return Number(m) * 60 + Number(s);
    };

    it("counts a holder long past its usual time as half its run more, never as free (RISA-1824)", async () => {
      const { extra, holder } = await overrun("overrun-long", 700);
      const waiter = start(["hold", "solo", "--label", "waiter"], { ...extra, [EXPECT_VAR]: "60" });
      await until(() => waiter.err.includes("Expected wait"));
      // Run 700 s: about 350 s more, not 0m00s.
      expect(waiter.err).toMatch(/over its usual 1m40s, 5m5\ds left at this load/);
      expect(waitSecs(waiter)).toBeGreaterThanOrEqual(300);
      // A taker behind that waiter waits the waiter's minute after the holder's floor figure.
      const taker = start(["hold", "solo", "--label", "taker"], { ...extra, [EXPECT_VAR]: "60" });
      await until(() => taker.err.includes("Expected wait"));
      expect(taker.err).toMatch(/then 1 waiter\(s\) ahead/);
      expect(waitSecs(taker)).toBeGreaterThanOrEqual(300 + 60);
      for (const h of [holder, waiter, taker]) h.child.stdin.end();
      await Promise.all([holder, waiter, taker].map((h) => h.exit));
    });

    it("counts a holder just past its usual time as at least a minute more (RISA-1824)", async () => {
      const { extra, holder } = await overrun("overrun-short", 105);
      const waiter = start(["hold", "solo", "--label", "waiter"], { ...extra, [EXPECT_VAR]: "60" });
      await until(() => waiter.err.includes("Expected wait"));
      expect(waiter.err).toMatch(/over its usual 1m40s, 1m00s left at this load/);
      expect(waitSecs(waiter)).toBeGreaterThanOrEqual(60);
      for (const h of [holder, waiter]) h.child.stdin.end();
      await Promise.all([holder, waiter].map((h) => h.exit));
    });

    it("gives a lease run --expect 60 the short checks' slot at once past long holders and long waiters", async () => {
      const extra = { [ROOT_VAR]: join(root, "run-short", "leases") };
      const held = await holdAll("check", ["one", "two"], { ...extra, [EXPECT_VAR]: "600" });
      const waiters = ["three", "four"].map((l) =>
        start(["hold", "check", "--label", l], { ...extra, [EXPECT_VAR]: "600" }),
      );
      await until(() => waiters.every((w) => w.err.includes("Expected wait")));
      const r = spawnSync(
        "bash",
        [LEASE_RUN_SH, "run", "--expect", "60", "--wait", "5", "--", "sh", "-c", "echo ran"],
        {
          env: { ...env, ...extra },
          encoding: "utf8",
        },
      );
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("ran\n");
      expect(r.stderr).toMatch(/took check lease 3, the short checks' own\./);
      for (const h of [...held, ...waiters]) h.child.stdin.end();
      await Promise.all([...held, ...waiters].map((h) => h.exit));
    });

    it("runs a check of no test files at once with both check leases and the short slot held; one with tests waits (RISA-2939)", async () => {
      const extra = { [ROOT_VAR]: join(root, "no-tests", "leases"), ...GIVE_UP("check") };
      const held = await holdAll("check", ["one", "two"], { ...extra, [EXPECT_VAR]: "600" });
      held.push(await hold("check", "short", { ...extra, [EXPECT_VAR]: "60" }));
      expect(held.map((h) => h.n)).toEqual([1, 2, 3]);
      const runCheck = (more) =>
        spawnSync("bash", [LEASE_SH, "run", "check", "--wait", "1", "--", "sh", "-c", "echo ran"], {
          env: { ...env, ...extra, [EXPECT_VAR]: "60", ...more },
          encoding: "utf8",
        });
      const none = runCheck({ RISA_LEASE_NO_TESTS: "1" });
      expect(none.status).toBe(0);
      expect(none.stdout).toBe("ran\n");
      const tests = runCheck({});
      expect(tests.status).toBe(75);
      expect(tests.stdout).toBe("");
      for (const h of held) h.child.stdin.end();
      await Promise.all(held.map((h) => h.exit));
    });
  },
);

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
    return execFileSync("node", args, { encoding: "utf8" }).trim();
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
    const dead = spawnSync("true");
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

describe("pnpm prd check's check lease", SLOW, () => {
  // Every run's command holds until the test creates `go`, so nothing ends
  // while the test looks: no real-time race between a 2 s fake check, the
  // takers' start-up (slow under load) and `holders` (B-654). The late case
  // spawns its fifth taker only once the first four have settled (two started,
  // two told to wait), a state, not a fixed sleep; both cases give the four
  // start-ups the same budget, since they are the same work (B-824: the late
  // case's first wait had half of it and was the only one that timed out on CI).
  // Each case has its own lease root, so nothing an earlier test left can count.
  it.each([
    ["all at once", false],
    ["one taker slowed", true],
  ])(
    "makes the runs beyond the default limit of two wait, and holders shows who holds what (%s)",
    async (name, late) => {
      const here = join(root, `check-${late ? "late" : "once"}`);
      const extra = { [ROOT_VAR]: join(here, "leases") };
      mkdirSync(here);
      const log = join(here, "log");
      const go = join(here, "go");
      writeFileSync(log, "");
      // A fake pnpm check: note its start, hold until `go`, note its end.
      const fake = [
        "sh",
        "-c",
        `echo start >> ${log}; while [ ! -e ${go} ]; do sleep 0.05; done; echo end >> ${log}`,
      ];
      const run = () => start(["run", "check", "--label", "pnpm check", "--", ...fake], extra);
      const lines = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
      // A waiter announces itself once, by what it saw at its first try: all taken,
      // or a lease just freed (a racing taker's) with another taker's waiting mark
      // ahead of it in the queue (RISA-3961: CI's run 0 said the second and the case
      // waited 20 s for a third "all taken" it never prints).
      const waiting = (r) =>
        /All 2 check leases are taken; waiting|A check lease is free, but an earlier waiter is ahead in the queue; waiting/.test(
          r.err,
        );
      // A taker that announced a wait can take on its next poll: one that found a slot
      // "(being taken)" by a racer that then yielded to the queue (RISA-3961: CI's run
      // 50329056830, run 2 waited, then "Took check lease 2"), so the count is of those
      // still waiting, not of every announcement.
      const took = (r) => /Took check lease \d+ of 2/.test(r.err);
      const settled = (n) => () =>
        lines().length === 2 && runs.filter((r) => waiting(r) && !took(r)).length === n;
      // What each taker saw, for a timeout: the log, each run's exit and stderr, holders.
      const state = () =>
        [
          `${name}: log ${JSON.stringify(lines())}`,
          ...runs.map(
            (r, i) =>
              `run ${i} (pid ${r.child.pid}, exit ${r.child.exitCode ?? r.child.signalCode ?? "-"}): ${JSON.stringify(r.err)}`,
          ),
          cli(["holders", "check"], extra).out,
        ].join("\n");
      const runs = [];
      for (let i = 0; i < 4; i++) runs.push(run());
      if (late) await until(settled(2), 20_000, state);
      runs.push(run());
      // Each taker's own state: two started, three told they wait.
      await until(settled(3), 20_000, state);
      const { out } = cli(["holders"], extra);
      expect(out).toMatch(/^check leases: 2 of 2 held$/m);
      expect(out.match(/lease \d: \S+: pnpm check \(pid \d+/g)).toHaveLength(2);
      expect(out).toMatch(/^browser leases: 0 of 2 held$/m);
      expect(lines()).toEqual(["start", "start"]); // nobody ran past the limit while waiting

      writeFileSync(go, "");
      // The three waiters then take in turn: a timeout here says which one stuck.
      const ended = (r) => r.child.exitCode !== null || r.child.signalCode !== null;
      await until(() => runs.every(ended), 20_000, state);
      expect(await Promise.all(runs.map((r) => r.exit))).toEqual([0, 0, 0, 0, 0]);
      // The three beyond the limit waited, and took after it (a racer may have waited a poll too).
      expect(runs.filter((r) => waiting(r) && took(r)).length).toBeGreaterThanOrEqual(3);
      let running = 0;
      let most = 0;
      for (const line of lines()) {
        running += line === "start" ? 1 : -1;
        most = Math.max(most, running);
      }
      expect(most).toBe(2);
      expect(lines()).toHaveLength(10);
    },
    // Its own limit: up to three 20 s waits (the slowed case), each scaled.
    scaledWait(80_000),
  );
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
    const holder = spawn("bash", ["-c", "sleep 30; :", "browser.sh"]);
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

  it("keeps a holder whose program name differs from its process name (Linux's comm)", () => {
    const holder = spawn("bash", ["-c", "exec -a lease-holder-prog sleep 30"]);
    children.push(holder);
    const extra = { RISA_BROWSER_SLOTS: "1", RISA_BROWSER_LEASES: join(root, "comm-browser") };
    const pid = String(holder.pid);
    spawnSync("sh", [
      "-c",
      `until ps -p ${pid} -o command= | grep -q lease-holder-prog; do sleep 0.05; done`,
    ]);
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
    const command = execFileSync("ps", ["-p", String(h.child.pid), "-o", "command="], { encoding: "utf8" });
    expect(command).toMatch(/lease\.sh/);
    expect(command).not.toMatch(/browser\.sh\)/);
    h.child.stdin.end();
    await h.exit;
  });
});

describe("takeLease (Node)", SLOW, () => {
  it("takes a lease, waits behind holders, and releases", async () => {
    const extra = { ...env, RISA_NODEK_SLOTS: "1" };
    const first = await takeLease("nodek", { label: "vitest one", env: extra, stderr: "pipe" });
    expect(first.n).toBe(1);
    expect(readFileSync(join(first.path, "name"), "utf8")).toMatch(/^check=vitest one$/m);

    let second;
    const pending = takeLease("nodek", { label: "vitest two", env: extra, stderr: "pipe" }).then(
      (l) => (second = l),
    );
    // Waiting once its waiting mark is down; then a few polls without the lease.
    const waiting = join(env[ROOT_VAR], "nodek", ".waiting");
    await until(() => existsSync(waiting) && readdirSync(waiting).length > 0);
    await sleep(POLLS);
    expect(second).toBeUndefined();
    await first.release();
    await pending;
    expect(second.n).toBe(1);
    await second.release();
    expect(existsSync(dir("nodek", 1))).toBe(false);
  });

  it("rejects when lease.sh gives up, and takes nothing with RISA_LEASES=off", async () => {
    const extra = { ...env, RISA_NODEK_SLOTS: "1" };
    const held = await takeLease("nodek", { env: extra, stderr: "pipe" });
    // The give-up ends cleanly: it rejects on lease.sh's 75, and its lease.sh is gone (RISA-1278).
    const gaveUp = await takeLease("nodek", {
      wait: 1,
      env: { ...extra, ...GIVE_UP("nodek") },
      stderr: "pipe",
    }).catch((e) => e);
    expect(gaveUp.message).toMatch(/exited with 75/);
    expect(() => process.kill(gaveUp.pid, 0)).toThrow();
    expect(readdirSync(join(env[ROOT_VAR], "nodek", ".waiting"))).toEqual([]);
    await held.release();
    expect(existsSync(dir("nodek", 1))).toBe(false);
    const off = await takeLease("nodek", { env: { ...extra, RISA_LEASES: "off" }, stderr: "pipe" });
    expect(off).toMatchObject({ n: 0, path: null });
    await off.release();
  });
});

// On CI's ubuntu-26.04 the mkdir command (Rust coreutils) isn't exclusive: two takers
// at once both "made" one lease or mutex. Each is made with _mkdir_excl (RISA-1593).
describe("takes where the mkdir command isn't exclusive (RISA-1593)", SLOW, () => {
  const MKDIR = execFileSync("bash", ["-c", "command -v mkdir"], { encoding: "utf8" }).trim();
  let bin;
  beforeAll(() => {
    // A mkdir like ubuntu-26.04's when two run at once: one that "makes" a folder
    // already there (the create fails, the folder is there, it calls that made).
    bin = join(root, "mkdir-shim");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "mkdir"),
      `#!/bin/sh\nfor a; do last=$a; done\n"${MKDIR}" "$@" 2>/dev/null || [ -d "$last" ]\n`,
      { mode: 0o755 },
    );
  });

  /** Two shells that source lease.sh with the shim first on PATH, meet at a barrier,
   * then run TAKE at once (EXTRA added to their env), printing "took" when it succeeds;
   * how many did, or with LINES the "won " lines TAKE printed. */
  const twoAtOnce = async (
    /** @type {string} */ name,
    /** @type {string} */ take,
    /** @type {Record<string, string>} */ extra = {},
    /** @type {boolean} */ lines = false,
  ) => {
    const meet = join(root, `meet-${name}`);
    mkdirSync(meet);
    const script =
      'source "$1"; touch "$2/$3"; until [[ -e $2/a && -e $2/b ]]; do sleep 0.01; done; ' +
      `if ${take}; then echo took; fi`;
    const runs = ["a", "b"].map((id) => {
      const child = spawn("bash", ["-c", script, "excl", LEASE_SH, meet, id], {
        env: { ...env, PATH: `${bin}:${env.PATH}`, ...extra },
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.push(child);
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      return new Promise((r) => child.once("exit", (code) => r({ code, out })));
    });
    const results = await Promise.all(runs);
    expect(results.map((r) => r.code)).toEqual([0, 0]);
    if (lines) return results.flatMap((r) => r.out.split("\n").filter((l) => l.startsWith("won ")));
    return results.filter((r) => r.out.includes("took")).length;
  };

  // RISA-2254: _mkdir_excl makes the folder through perl's mkdir(2), not Node's; with
  // a node that fails, a take through Node would win nothing.
  it("two _mkdir_excl racers, with no node to start, each folder won exactly once", async () => {
    const nodeless = join(root, "nodeless");
    mkdirSync(nodeless);
    writeFileSync(join(nodeless, "node"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
    const locks = join(root, "excl-race");
    mkdirSync(locks);
    const take = `for i in $(seq 20); do _mkdir_excl "${locks}/$i" && echo "won $i"; done; true`;
    const won = await twoAtOnce("race", take, { PATH: `${nodeless}:${bin}:${env.PATH}` }, true);
    expect(won.sort()).toEqual([...Array(20).keys()].map((i) => `won ${i + 1}`).sort());
  });

  it("two lease_claims of one slot: only one takes it", async () => {
    const leases = join(env[ROOT_VAR], "exclclaim");
    mkdirSync(leases, { recursive: true });
    expect(await twoAtOnce("claim", `lease_claim exclclaim "${leases}" 1`)).toBe(1);
  });

  it("two lease_take_counted calls on one slot: only one takes it", async () => {
    mkdirSync(join(env[ROOT_VAR], "exclcounted"), { recursive: true });
    expect(await twoAtOnce("counted", "lease_take_counted exclcounted t 1 0")).toBe(1);
  });
});

describe("one worktree's takers share a lease and a place in the queue (RISA-1784)", SLOW, () => {
  const holdIn = async (worktree, label, extra) => {
    const p = start(["hold", "browser", "--worktree", worktree, "--label", label], extra);
    await until(
      () => holdLine(p),
      10_000,
      () => p.err,
    );
    return { ...p, n: Number(holdLine(p)[1]) };
  };
  const mentions = (out, worktree) => out.split(worktree).length - 1;

  it("gives a second taker of a worktree holding a lease that lease, not the free slot, and hands it over when the first goes", async () => {
    const extra = { RISA_BROWSER_SLOTS: "2", RISA_BROWSER_LEASES: join(root, "join-held") };
    const a = await holdIn("wt-one", "suite", extra);
    const b = await holdIn("wt-one", "retry", extra);
    expect(b.n).toBe(a.n);
    expect(existsSync(join(extra.RISA_BROWSER_LEASES, String(3 - a.n)))).toBe(false);
    const { out } = cli(["holders", "browser"], extra);
    expect(out).toMatch(/^browser leases: 1 of 2 held$/m);
    expect(mentions(out, "wt-one")).toBe(1);

    a.child.stdin.end();
    await a.exit;
    const name = join(extra.RISA_BROWSER_LEASES, String(a.n), "name");
    expect(readFileSync(name, "utf8")).toMatch(new RegExp(`^pid=${b.child.pid}$`, "m"));
    b.child.stdin.end();
    await b.exit;
    expect(existsSync(join(extra.RISA_BROWSER_LEASES, String(a.n)))).toBe(false);
  });

  it("queues three takers of one worktree as one waiter, and gives them one lease when it frees", async () => {
    const extra = { RISA_BROWSER_SLOTS: "1", RISA_BROWSER_LEASES: join(root, "join-queued") };
    const x = await holdIn("wt-other", "suite", extra);
    const waiting = join(extra.RISA_BROWSER_LEASES, ".waiting");
    const takers = [];
    for (const label of ["suite", "retry", "child"]) {
      const p = start(["hold", "browser", "--worktree", "wt-two", "--label", label], extra);
      await until(
        () => p.err.includes("browser lease"),
        10_000,
        () => p.err,
      );
      takers.push(p);
    }
    await sleep(POLLS);
    expect(readdirSync(waiting)).toHaveLength(1);

    x.child.stdin.end();
    await until(
      () => takers.every((p) => holdLine(p)),
      10_000,
      () => takers.map((p) => p.err).join("\n"),
    );
    expect(new Set(takers.map((p) => holdLine(p)[1]))).toEqual(new Set(["1"]));
    const { out } = cli(["holders", "browser"], extra);
    expect(out).toMatch(/^browser leases: 1 of 1 held$/m);
    expect(mentions(out, "wt-two")).toBe(1);
    for (const p of takers) p.child.stdin.end();
    await Promise.all([x.exit, ...takers.map((p) => p.exit)]);
  });

  it("forgets a joiner released from another process, so the holder's release hands it nothing", async () => {
    const extra = { RISA_BROWSER_SLOTS: "2", RISA_BROWSER_LEASES: join(root, "join-release") };
    const h = await holdIn("wt-rel", "suite", extra);
    const other = spawn("sleep", ["30"]);
    children.push(other);
    const pid = String(other.pid);
    const t = cli(["take", "browser", "--worktree", "wt-rel", "--pid", pid], extra);
    expect(t.out.trim()).toBe(join(extra.RISA_BROWSER_LEASES, String(h.n)));
    expect(cli(["release", "browser", "--pid", pid], extra).status).toBe(0);
    expect(existsSync(join(extra.RISA_BROWSER_LEASES, String(h.n), "joined", pid))).toBe(false);
    h.child.stdin.end();
    await h.exit;
    expect(existsSync(join(extra.RISA_BROWSER_LEASES, String(h.n)))).toBe(false);
  });

  it("counts a live joiner of a killed holder as the worktree's in wait", async () => {
    const h = start(["hold", "joinwait", "--worktree", "wt-kill", "--label", "suite"]);
    await until(() => holdLine(h));
    const j = start(["hold", "joinwait", "--worktree", "wt-kill", "--label", "retry"]);
    await until(() => holdLine(j));
    h.child.kill("SIGKILL");
    await h.exit;
    expect(cli(["wait", "joinwait", "--worktree", "wt-kill", "--timeout", "1"]).status).toBe(75);
    j.child.stdin.end();
    await j.exit;
  });

  it("lets no taker of a group slip past another's claim between its key and its mark", async () => {
    const extra = { RISA_BROWSER_SLOTS: "2", RISA_BROWSER_LEASES: join(root, "join-race") };
    const markA = join(root, "join-race-a"),
      markB = join(root, "join-race-b");
    // A has the earlier key but writes its waiting mark only after B has claimed slot 1.
    const a = start(["hold", "browser", "--worktree", "wt-race", "--label", "a"], {
      ...extra,
      [PAUSE_VAR]: `mark:${markA}`,
    });
    await until(() => existsSync(markA));
    const b = start(["hold", "browser", "--worktree", "wt-race", "--label", "b"], {
      ...extra,
      [PAUSE_VAR]: `write:${markB}`,
    });
    await until(() => existsSync(markB));
    writeFileSync(`${markA}.go`, "");
    await sleep(POLLS);
    writeFileSync(`${markB}.go`, "");
    await until(
      () => holdLine(a) && holdLine(b),
      10_000,
      () => `${a.err}\n${b.err}`,
    );
    expect(holdLine(a)[1]).toBe(holdLine(b)[1]);
    expect(readdirSync(extra.RISA_BROWSER_LEASES).filter((f) => /^\d+$/.test(f))).toHaveLength(1);
    for (const p of [a, b]) p.child.stdin.end();
    await Promise.all([a.exit, b.exit]);
  });

  it("hands a killed holder's lease to its live joiner before a third taker of the worktree claims a slot", async () => {
    const extra = { RISA_BROWSER_SLOTS: "2", RISA_BROWSER_LEASES: join(root, "join-killed") };
    const a = await holdIn("wt-gone", "suite", extra);
    const b = await holdIn("wt-gone", "retry", extra);
    a.child.kill("SIGKILL");
    await a.exit;
    const c = await holdIn("wt-gone", "child", extra);
    expect(c.n).toBe(b.n);
    expect(existsSync(join(extra.RISA_BROWSER_LEASES, String(3 - b.n)))).toBe(false);
    for (const p of [b, c]) p.child.stdin.end();
    await Promise.all([b.exit, c.exit]);
  });

  it("gives up at --wait while another take of its worktree holds the group's lock", () => {
    const kindDir = join(env[ROOT_VAR], "grouplock");
    mkdirSync(join(kindDir, ".group-worktree_locked"), { recursive: true });
    const r = spawnSync(
      "bash",
      [LEASE_SH, "take", "grouplock", "--worktree", "locked", "--wait", "1", "--pid", String(process.pid)],
      { env, encoding: "utf8", timeout: 15_000 },
    );
    expect(r.status).toBe(75);
    expect(readdirSync(join(kindDir, ".waiting"))).toEqual([]);
  });

  it("lets no taker of the worktree claim a slot while its holder hands the lease to a joiner", async () => {
    const extra = { RISA_BROWSER_SLOTS: "2", RISA_BROWSER_LEASES: join(root, "join-handover") };
    const marker = join(root, "join-handover-pause");
    const a = start(["hold", "browser", "--worktree", "wt-hand", "--label", "suite"], {
      ...extra,
      [PAUSE_VAR]: `release:${marker}`,
    });
    await until(() => holdLine(a));
    const b = await holdIn("wt-hand", "retry", extra);
    a.child.stdin.end();
    await until(() => existsSync(marker));
    const c = start(["hold", "browser", "--worktree", "wt-hand", "--label", "child"], extra);
    await sleep(POLLS);
    writeFileSync(`${marker}.go`, "");
    await until(
      () => holdLine(c),
      10_000,
      () => c.err,
    );
    expect(holdLine(c)[1]).toBe(String(b.n));
    expect(existsSync(join(extra.RISA_BROWSER_LEASES, String(3 - b.n)))).toBe(false);
    for (const p of [b, c]) p.child.stdin.end();
    await Promise.all([a.exit, b.exit, c.exit]);
  });

  it("keeps the lease of a taker that joins while its holder releases with no joiner yet", async () => {
    const extra = { RISA_BROWSER_SLOTS: "1", RISA_BROWSER_LEASES: join(root, "join-drop") };
    const marker = join(root, "join-drop-pause");
    const a = start(["hold", "browser", "--worktree", "wt-drop", "--label", "suite"], {
      ...extra,
      [PAUSE_VAR]: `drop:${marker}`,
    });
    await until(() => holdLine(a));
    a.child.stdin.end();
    await until(() => existsSync(marker));
    const b = start(["hold", "browser", "--worktree", "wt-drop", "--label", "retry"], extra);
    await sleep(POLLS * 2);
    writeFileSync(`${marker}.go`, "");
    await a.exit;
    await until(
      () => holdLine(b),
      10_000,
      () => b.err,
    );
    expect(existsSync(join(extra.RISA_BROWSER_LEASES, holdLine(b)[1], "name"))).toBe(true);
    const other = spawnGroup("sleep", ["30"]);
    const c = cli(
      ["take", "browser", "--worktree", "wt-else", "--wait", "0", "--pid", String(other.pid)],
      extra,
    );
    expect(c.status).toBe(75);
    b.child.stdin.end();
    await b.exit;
  });

  it("leaves no lease to a joiner that releases while its holder hands the lease to it (RISA-2260)", async () => {
    const extra = { RISA_BROWSER_SLOTS: "1", RISA_BROWSER_LEASES: join(root, "join-gone") };
    const marker = join(root, "join-gone-pause");
    const a = start(["hold", "browser", "--worktree", "wt-gone2", "--label", "suite"], {
      ...extra,
      [PAUSE_VAR]: `hand:${marker}`,
    });
    await until(() => holdLine(a));
    const joiner = spawnGroup("sleep", ["30"]);
    const pid = String(joiner.pid);
    expect(cli(["take", "browser", "--worktree", "wt-gone2", "--pid", pid], extra).status).toBe(0);
    a.child.stdin.end();
    await until(() => existsSync(marker));
    const r = start(["release", "browser", "--pid", pid], extra);
    await sleep(POLLS);
    writeFileSync(`${marker}.go`, "");
    expect(await r.exit).toBe(0);
    await a.exit;
    const other = spawnGroup("sleep", ["30"]);
    const c = cli(
      ["take", "browser", "--worktree", "wt-else2", "--wait", "0", "--pid", String(other.pid)],
      extra,
    );
    expect(c.status, c.err).toBe(0);
  });

  it("takes over another worktree's stale lease under its own kind's group lock, at once", async () => {
    // No lease root to fall back on: a group lock taken under any other kind's directory fails.
    const extra = {
      RISA_BROWSER_SLOTS: "1",
      RISA_BROWSER_LEASES: join(root, "stale-kind"),
      [ROOT_VAR]: join(root, "no-root"),
    };
    const a = start(["hold", "browser", "--worktree", "wt-stale", "--label", "suite"], extra);
    await until(() => holdLine(a));
    a.child.kill("SIGKILL");
    await a.exit;
    const other = spawnGroup("sleep", ["30"]);
    // --wait 0: a take that waited for the lock instead of taking over gives up with 75.
    const c = cli(["take", "browser", "--wait", "0", "--pid", String(other.pid)], extra);
    expect(c.status, c.err).toBe(0);
  });

  it("leaves a stale lease that a release handed to a live joiner while its take-over waited for the lock", async () => {
    const extra = { RISA_BROWSER_SLOTS: "1", RISA_BROWSER_LEASES: join(root, "over-recheck") };
    const marker = join(root, "over-recheck-pause");
    const a = start(["hold", "browser", "--worktree", "wt-over", "--label", "suite"], extra);
    await until(() => holdLine(a));
    const n = holdLine(a)[1];
    const joiner = spawnGroup("sleep", ["30"]);
    const pid = String(joiner.pid);
    expect(cli(["take", "browser", "--worktree", "wt-over", "--pid", pid], extra).status).toBe(0);
    a.child.kill("SIGKILL");
    await a.exit;
    const t = start(["take", "browser", "--wait", "1", "--pid", String(process.pid)], {
      ...extra,
      [PAUSE_VAR]: `over:${marker}`,
    });
    await until(
      () => existsSync(marker),
      10_000,
      () => t.err,
    );
    expect(cli(["release", "browser", "--pid", String(a.child.pid)], extra).status).toBe(0);
    writeFileSync(`${marker}.go`, "");
    expect(await t.exit).toBe(75);
    const name = join(extra.RISA_BROWSER_LEASES, n, "name");
    expect(readFileSync(name, "utf8")).toMatch(new RegExp(`^pid=${pid}$`, "m"));
  });

  // staleWithJoiner(wt, extra) → a lease of worktree wt whose holder was killed
  // while a joiner (a live sleep) runs on, as its slot and the joiner's pid.
  const staleWithJoiner = async (wt, extra) => {
    const a = start(["hold", "browser", "--worktree", wt, "--label", "suite"], extra);
    await until(() => holdLine(a));
    const n = holdLine(a)[1];
    const pid = String(spawnGroup("sleep", ["30"]).pid);
    expect(cli(["take", "browser", "--worktree", wt, "--pid", pid], extra).status).toBe(0);
    a.child.kill("SIGKILL");
    await a.exit;
    return { n, pid };
  };
  // overUnderOwn(wt, n, extra) → a bash that sources lease.sh, takes worktree
  // wt's group lock as a --worktree take does, then takes over lease n.
  const overUnderOwn = (wt, n, extra, wait = "") => {
    const script =
      'source "$1"; lease_group="worktree:$2"; lease_group_lock browser || exit 9; ' +
      `${wait} lease_take_over browser "$3"; lease_group_unlock`;
    const child = spawnGroup("bash", ["-c", script, "over-own", LEASE_SH, wt, n], {
      env: { ...env, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const p = { child, err: "" };
    child.stderr.on("data", (d) => (p.err += d));
    p.exit = new Promise((r) => child.once("exit", (code, signal) => r(code ?? signal)));
    return p;
  };
  const lockDirs = (kindDir) => readdirSync(kindDir).filter((f) => /^\.(group-|takeover)/.test(f));

  it("holds the stale lease's group lock through a hand-over by a take holding its own (RISA-2266)", async () => {
    const extra = { RISA_BROWSER_SLOTS: "1", RISA_BROWSER_LEASES: join(root, "over-other") };
    const marker = join(root, "over-other-pause");
    const { n, pid } = await staleWithJoiner("wt-other-b", extra);
    const t = overUnderOwn("wt-other-a", n, { ...extra, [PAUSE_VAR]: `hand:${marker}` });
    await until(
      () => existsSync(marker),
      10_000,
      () => t.err,
    );
    const r = start(["release", "browser", "--pid", pid], extra);
    await sleep(POLLS);
    expect(r.child.exitCode).toBe(null); // the joiner's release waits out the hand-over
    writeFileSync(`${marker}.go`, "");
    expect(await t.exit, t.err).toBe(0);
    expect(await r.exit).toBe(0);
    expect(existsSync(join(extra.RISA_BROWSER_LEASES, n))).toBe(false); // no stale owner
    expect(lockDirs(extra.RISA_BROWSER_LEASES)).toEqual([]);
  });

  it("finishes a take-over quietly when its mutex is gone by its end (RISA-1841)", async () => {
    const extra = { RISA_BROWSER_SLOTS: "1", RISA_BROWSER_LEASES: join(root, "over-gone") };
    const marker = join(root, "over-gone-pause");
    const a = start(["hold", "browser", "--worktree", "wt-gone", "--label", "suite"], extra);
    await until(() => holdLine(a));
    a.child.kill("SIGKILL");
    await a.exit;
    const other = spawnGroup("sleep", ["30"]);
    const t = start(["take", "browser", "--wait", "1", "--pid", String(other.pid)], {
      ...extra,
      [PAUSE_VAR]: `over:${marker}`,
    });
    await until(
      () => existsSync(marker),
      10_000,
      () => t.err,
    );
    rmSync(join(extra.RISA_BROWSER_LEASES, ".takeover"), { recursive: true });
    writeFileSync(`${marker}.go`, "");
    expect(await t.exit, t.err).toBe(0);
    expect(t.err).not.toMatch(/rmdir/);
    expect(lockDirs(extra.RISA_BROWSER_LEASES)).toEqual([]);
  });

  it("leaves a take-over mutex whose age can't be read, and takes one over 30 s old (RISA-1841)", () => {
    const kindDir = join(root, "over-unread");
    const mutex = join(kindDir, ".takeover");
    // A second waiter's take-over of a lease that isn't there: it takes and drops the mutex, or leaves it.
    const waiter = (unreadable) =>
      runGroup(
        "bash",
        [
          "-c",
          `source "$1"; ${unreadable ? "file_mtime() { return 1; };" : ""} lease_take_over browser 1`,
          "over-unread",
          LEASE_SH,
        ],
        { env: { ...env, RISA_BROWSER_LEASES: kindDir }, encoding: "utf8" },
      );
    mkdirSync(mutex, { recursive: true });
    const old = new Date(Date.now() - 120_000);
    utimesSync(mutex, old, old);
    const left = waiter(true);
    expect(left.status, left.stderr).toBe(0);
    expect(existsSync(mutex)).toBe(true); // a live taker's, as far as anyone can tell
    const taken = waiter(false);
    expect(taken.status, taken.stderr).toBe(0);
    expect(existsSync(mutex)).toBe(false); // removed, taken and dropped in the one call
  });

  it("finishes two takes that each take over the other's group's stale lease (RISA-2266)", async () => {
    const extra = { RISA_BROWSER_SLOTS: "2", RISA_BROWSER_LEASES: join(root, "over-cross") };
    const a = await staleWithJoiner("wt-cross-a", extra);
    const b = await staleWithJoiner("wt-cross-b", extra);
    const meet = join(root, "over-cross-meet");
    mkdirSync(meet);
    const wait = `touch "${meet}/$2"; for ((i = 0; i < 1000; i++)); do [[ -e ${meet}/wt-cross-a && -e ${meet}/wt-cross-b ]] && break; sleep 0.01; done; ((i < 1000)) || exit 8;`;
    const x = overUnderOwn("wt-cross-a", b.n, extra, wait);
    const y = overUnderOwn("wt-cross-b", a.n, extra, wait);
    expect(await x.exit, x.err).toBe(0);
    expect(await y.exit, y.err).toBe(0);
    expect(lockDirs(extra.RISA_BROWSER_LEASES)).toEqual([]);
  });

  it("reads the results since a killed holder's lease was taken while a joiner runs on", async () => {
    const log = join(root, "join-run-log.jsonl");
    const extra = { RISA_BROWSER_LEASES: join(root, "join-from"), RISA_RUN_LOG: log };
    const event = (check, result) =>
      JSON.stringify({ time: "2026-11-28T10:00:00Z", kind: "browser", check, result, worktree: "wt-from" }) +
      "\n";
    writeFileSync(log, event("before", "fail"));
    const a = await holdIn("wt-from", "suite", extra);
    appendFileSync(log, event("signup", "fail"));
    const b = await holdIn("wt-from", "retry", extra);
    a.child.kill("SIGKILL");
    await a.exit;
    appendFileSync(log, event("login", "pass"));
    const w = start(["wait", "browser", "--worktree", "wt-from", "--timeout", "30"], extra);
    await until(
      () => w.out.includes("for wt-from's browser:"),
      10_000,
      () => w.out + w.err,
    );
    b.child.stdin.end();
    await b.exit;
    expect(await w.exit).toBe(1);
    expect(w.out).toContain("  signup: fail\n");
    expect(w.out).not.toContain('"check":"before"');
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
      const real = execFileSync("bash", ["-c", `command -v ${c}`], { encoding: "utf8" }).trim();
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

  it("reads the cores once over a waiter's polls", async () => {
    // One shared slot and one load-free (the load leaves cores free), both held: a check waits.
    const extra = {
      [ROOT_VAR]: join(root, "forks-wait", "leases"),
      RISA_CHECK_SLOTS: "1",
      RISA_CHECK_SLOTS_MAX: "2",
      RISA_CHECK_SHORT_SLOTS: "0",
      RISA_LEASE_LOAD: "0.5",
    };
    const one = await hold("check", "one", { ...extra, RISA_LEASE_CORES: "8" });
    const two = await hold("check", "two", { ...extra, RISA_LEASE_CORES: "8" });
    expect([one.n, two.n]).toEqual([1, 2]);
    rmSync(log, { force: true });
    // The waiter polls until five sleeps have started, not for a fixed --wait: under
    // load a round slows and a 2 s wait saw one poll (RISA-3961, slice 245).
    const w = start(["take", "check", "--wait", "600", "--pid", String(process.pid)], shimmed(extra));
    await until(
      () => started("sleep").length >= 5,
      20_000,
      () => readFileSync(log, "utf8") + w.err,
    );
    w.child.kill("SIGTERM");
    await w.exit;
    expect(holdLine(w)).toBeNull();
    expect(started("sysctl").filter((l) => l === "sysctl -n hw.ncpu")).toHaveLength(1);
    for (const h of [one, two]) h.child.stdin.end();
    await Promise.all([one.exit, two.exit]);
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
