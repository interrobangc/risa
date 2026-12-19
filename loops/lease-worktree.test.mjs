// `lease.sh`: one worktree's takers share a lease and a place in the queue.
// The set-up they share, and its throwaway lease root: test-support/lease-fixture.ts.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runGroup, spawnGroup } from "./test-support/test-temp.mjs";
import { describe, expect, it } from "vitest";
import { LEASE_SH } from "./checks/lease.ts";
import {
  ROOT_VAR,
  PAUSE_VAR,
  POLLS,
  root,
  env,
  children,
  sleep,
  start,
  until,
  holdLine,
  cli,
  SLOW,
  useLeaseFixture,
} from "./test-support/lease-fixture.ts";

useLeaseFixture();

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
    const other = spawnGroup("sleep", ["30"]);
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
    const r = runGroup(
      "bash",
      [LEASE_SH, "take", "grouplock", "--worktree", "locked", "--wait", "1", "--pid", String(process.pid)],
      { env, encoding: "utf8", limit: 15 },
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
