// `lease.sh` and checks/lease.ts: taking, waiting and releasing.
// The set-up they share, and its throwaway lease root: test-support/lease-fixture.ts.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runGroup, spawnGroup, tempDir } from "./test-support/test-temp.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { CHECK_VARS } from "./test-support/test-env.mjs";
import { beforeAll, describe, expect, it } from "vitest";
import { LEASE_SH, takeLease } from "./checks/lease.ts";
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
  hold,
  cli,
  dir,
  SLOW,
  GIVE_UP,
  holdAll,
  useLeaseFixture,
} from "./test-support/lease-fixture.ts";

useLeaseFixture();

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
    const take = runGroup("bash", [LEASE_SH, "take", "noconfig", "--wait", "5", "--pid", pid], {
      env: bad,
      encoding: "utf8",
    });
    expect(take.stderr).not.toContain("config");
    expect(take.status).toBe(0);
    expect(existsSync(join(take.stdout.trim(), "name"))).toBe(true);
    const release = runGroup("bash", [LEASE_SH, "release", "noconfig", "--pid", pid], { env: bad });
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
    const ps = runGroup("ps", ["-p", String(live.child.pid), "-o", "lstart="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    }).stdout;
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
    expect(runGroup("ls", ["-A", h.path], { encoding: "utf8" }).stdout.trim()).toBe("name");
    h.child.stdin.end();
    expect(await h.exit).toBe(0);
  });
});

describe("releasing", SLOW, () => {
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

    const watched = spawnGroup("sleep", ["30"]);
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
    const shell = spawnGroup("bash", ["-c", "sleep 30; echo after"], { stdio: ["ignore", "pipe", "pipe"] });
    children.push(shell);
    let err = "";
    shell.stderr.on("data", (d) => (err += d));
    const exit = new Promise((r) => shell.once("exit", (code, signal) => r(code ?? signal)));
    const kids = () => runGroup("pgrep", ["-P", String(shell.pid)], { encoding: "utf8" }).stdout.trim();
    await until(() => kids() !== "");
    const sleepPid = Number(kids());
    const r = runGroup(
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
    const r = runGroup(
      "bash",
      ["-c", 'source "$1"; lease_field "$2" pid; lease_field "$2/gone" pid', "field", LEASE_SH, dir],
      { env, encoding: "utf8" },
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("");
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
  const MKDIR = runGroup("bash", ["-c", "command -v mkdir"], { encoding: "utf8" }).stdout.trim();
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
      const child = spawnGroup("bash", ["-c", script, "excl", LEASE_SH, meet, id], {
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
