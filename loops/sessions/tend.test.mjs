// sessions/tend.ts: `tend` through the front door on a temp .loops (its own asks, sessions and dispatcher
// state; never the real .loops). tendPlan over stub facts is tend-plan.test.mjs.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ON_HUB } from "../attention/asks-store.ts";
import { TRACKING } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { STUCK_SESSION } from "../dispatch/names.ts";
import { fileHere, hubMailbox, listHere, mailboxHub } from "../test-support/hub-mailbox-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { asksBackoff, channelProject, watchLoop } from "./tend-backoff.ts";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const MIN = 60_000;
// A hub-backed case runs many hub calls (each `tend` child lists from the hub): three times the usual.
const HUB_TEST = scaledWait(BASE.testTimeout * 3);

// Every node start of the front door shares one compile cache (RISA-4566).
const compileCache = useCompileCache();

describe("tend through the front door", () => {
  const FRONT = new URL("../commands/cli.ts", import.meta.url).pathname;
  const root = tempDir("tend-test-");
  /** @type {import("node:child_process").ChildProcess[]} */
  const children = [];
  let loops, asks, sessions, env, main;
  /** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
  beforeAll(async () => {
    hub = await mailboxHub("tend-hub-");
    // The first listing fills the compile cache, the hub child's modules too: here, not in a case.
    setup();
    await send("A plain note for the backlog session");
    json();
  });
  afterAll(async () => {
    await hub?.drop();
  });
  const setup = () => {
    main = mkdtempSync(join(root, "main-"));
    loops = join(main, ".loops");
    asks = join(loops, ".asks");
    sessions = join(loops, ".sessions");
    mkdirSync(asks, { recursive: true });
    mkdirSync(sessions, { recursive: true });
    // The checkout's mailbox is on the file's one hub, as the machine "studio" the sends come from.
    const moved = hubMailbox(main, { ...hub, machine: "studio" });
    env = {
      ...process.env,
      RISA_ASKS_DIR: asks,
      RISA_SESSIONS_DIR: sessions,
      RISA_MESSAGES_DIR: moved.box,
      RISA_MACHINE_NAME: "studio",
      ...moved.env,
      ...compileCache(root),
      RISA_TEND_POLL: "1",
    };
    delete env.RISA_TENDER_NUDGE_MIN;
    delete env.RISA_REPORT_MIN;
    delete env.RISA_UNDONE_MIN;
  };
  beforeEach(setup);
  afterEach(() => {
    for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const run = (args) =>
    spawnSync(process.execPath, [FRONT, "tend", ...args], { cwd: root, encoding: "utf8", env });
  const json = (args = []) => {
    const r = run(["--json", ...args]);
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  };
  /** run beside others, for reads that don't change what another reads; EXTRA joins the env. */
  const runBeside = (args, extra = {}) =>
    new Promise((resolve) => {
      const child = spawnGroup(process.execPath, [FRONT, "tend", ...args], {
        cwd: root,
        env: { ...env, ...extra },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.once("close", (status) => resolve({ status, stdout, stderr }));
    });
  const jsonBeside = async (extra) => {
    const r = await runBeside(["--json"], extra);
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  };
  const since = Date.now() - 40 * MIN;
  const fileStall = () => {
    writeFileSync(
      join(asks, "a1.json"),
      JSON.stringify({
        id: "a1",
        kind: "question",
        topic: "demo",
        session: STUCK_SESSION,
        text: "prd-demo looks stuck",
        options: ["rotate it now", "leave it"],
        askedAt: new Date(since).toISOString(),
      }),
    );
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ stuck: { sessions: { "prd-demo": { pid: 4242, since, askId: "a1" } } } }),
    );
  };
  const liveTender = () =>
    writeFileSync(
      join(sessions, "tender.json"),
      JSON.stringify({
        kind: "tender",
        pid: process.pid,
        started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      }),
    );

  const liveCoordinator = () =>
    writeFileSync(
      join(sessions, "coordinator.json"),
      JSON.stringify({
        kind: "coordinator",
        pid: process.pid,
        started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      }),
    );
  /** Files a message in the box as a pickup leaves it, the hub reached in this process (RISA-4544); its `{ id }` there (the box's own id). */
  const send = async (text, extra = {}) => {
    const box = join(loops, ".messages");
    const message = { from: { project: "demo-app", machine: "studio" }, to: "demo-app", text, ...extra };
    await fileHere(main, [{ dir: box, message }], env);
    return { id: (await listHere(box)).find((m) => m.text === text).id };
  };
  const REPORT = "Report (fault) from demo-app: the export hangs";
  /** Puts a ps on PATH that logs its arguments; returns a reader of the logged calls. */
  const logPs = () => {
    const bin = mkdtempSync(join(root, "ps-"));
    const log = join(bin, "ps.log");
    const real = execFileSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim();
    writeFileSync(join(bin, "ps"), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`);
    chmodSync(join(bin, "ps"), 0o755);
    env.PATH = `${bin}:${process.env.PATH}`;
    return () => {
      try {
        return readFileSync(log, "utf8").split("\n").filter(Boolean);
      } catch {
        return [];
      }
    };
  };
  /**
   * Starts `tend --watch` (a live record on file, so each of its reads runs one session ps)
   * and resolves once its second read has begun: the first read, whose items the watch
   * takes as already seen, is over, so an event written now is one the watch must wake on.
   */
  const startWatch = async ({ ready = true } = {}) => {
    const psCalls = logPs();
    const reads = () => psCalls().filter((c) => c.includes("etime=")).length;
    const child = spawn(process.execPath, [FRONT, "tend", "--watch"], {
      cwd: root,
      env: { ...env, RISA_TEND_POLL: "0.2" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const exit = new Promise((r) => child.once("exit", (code) => r(code)));
    if (!ready) return { exit, out: () => out, err: () => err };
    await vi.waitFor(
      () => {
        expect(child.exitCode, err).toBe(null);
        expect(reads()).toBeGreaterThanOrEqual(2);
      },
      { timeout: scaledWait(10_000), interval: 50 },
    );
    return { exit, out: () => out, err: () => err };
  };

  it(
    "tend --json lists a fresh report as a file item only with a coordinator live, under its window, undone",
    async () => {
      liveTender();
      const report = await send(REPORT);
      await send("A plain note for the backlog session");
      expect(json().items).toEqual([]);
      liveCoordinator();
      const [out, past] = await Promise.all([jsonBeside(), jsonBeside({ RISA_REPORT_MIN: "0" })]);
      expect(out.items).toEqual([
        {
          key: `report:${report.id}`,
          step: "file",
          line: expect.stringMatching(new RegExp(` report file ${report.id}$`)),
          text: REPORT,
          why: expect.any(String),
        },
      ]);
      expect(past.items).toEqual([]);
      const done = spawnSync(process.execPath, [FRONT, "messages", "--done", report.id], {
        cwd: root,
        encoding: "utf8",
        env,
      });
      expect(done.status, done.stderr).toBe(0);
      expect(json().items).toEqual([]);
    },
    HUB_TEST,
  );

  it(
    "tend --json nudges a live coordinator once for a message left undone past RISA_UNDONE_MIN",
    async () => {
      const old = await send("A plain note for the backlog session", {
        sentAt: new Date(Date.now() - 40 * MIN).toISOString(),
      });
      await send("A fresh note");
      expect(json().items).toEqual([]);
      liveCoordinator();
      const items = json().items;
      expect(items).toEqual([
        expect.objectContaining({ key: `undone:${old.id}`, step: "nudge", session: "coordinator" }),
      ]);
      const mark = run(["--mark", `undone:${old.id}`, "nudged"]);
      expect(mark.status, mark.stderr).toBe(0);
      expect(json().items).toEqual([]);
      env.RISA_UNDONE_MIN = "60";
      expect(json().items).toEqual([]);
    },
    HUB_TEST,
  );

  it("tend --json reads its two mailboxes with no node process started for them (RISA-4586)", async () => {
    const from = { project: "demo-app", machine: "studio", session: "coordinator" };
    const box = join(loops, ".messages-to", "tender");
    await fileHere(main, [{ dir: box, message: { from, to: "demo-app", text: "Check the lanes" } }], env);
    await send(REPORT);
    liveTender();
    liveCoordinator();
    // Every node start, the front door's own too, logs its script.
    const log = join(main, "nodes.log");
    const preload = join(main, "node-log.mjs");
    writeFileSync(
      preload,
      'import { appendFileSync } from "node:fs";\n' +
        "appendFileSync(process.env.NODE_LOG, `${process.argv[1]}\\n`);\n",
    );
    env.NODE_LOG = log;
    env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --import ${preload}`;
    expect(json().items.map((i) => i.step)).toEqual(["file", "read"]);
    const started = readFileSync(log, "utf8").trim().split("\n");
    expect(started.filter((s) => !/\/(commands\/cli|sessions\/tend)\.ts$/.test(s))).toEqual([]);
    expect(started.length).toBeGreaterThan(0);
  });

  it("with no inbox store configured tend prints no ingest item and exits 0", async () => {
    const [r, out] = await Promise.all([runBeside([]), jsonBeside()]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toMatch(/ingest/);
    expect(out.items).toEqual([]);
  });

  it("tend reads a folder of many dead records with one ps (RISA-3430)", () => {
    for (let i = 0; i < 30; i++)
      writeFileSync(
        join(sessions, `loop-${i}.json`),
        // A start long past: dead whether or not some process has the pid now.
        JSON.stringify({ kind: "loop", pid: 90_000 + i, started: "2000-01-01T00:00:00.000Z" }),
      );
    const psCalls = logPs();
    json();
    const calls = psCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("90000,90001,");
  });

  it("tend --json prints the items and tender none, then live with a live tender record", async () => {
    fileStall();
    const out = json();
    expect(out.tender).toBe("none");
    expect(out.items).toEqual([
      expect.objectContaining({ key: `stall:prd-demo:${since}`, step: "nudge", askId: "a1" }),
    ]);
    liveTender();
    const [live, text] = await Promise.all([jsonBeside(), runBeside([])]);
    expect(live.tender).toBe("live");
    expect(text.stdout.split("\n").slice(0, 2)).toEqual(["tender: live", "coordinator: none"]);
  });

  it("tend --json says coordinator live with a live coordinator record and lists to-coordinator", () => {
    fileStall();
    const key = `stall:prd-demo:${since}`;
    expect(run(["--mark", key, "nudged"]).status).toBe(0);
    env.RISA_TENDER_NUDGE_MIN = "0.0001";
    const none = json();
    expect(none.coordinator).toBe("none");
    expect(none.items).toEqual([expect.objectContaining({ key, step: "to-user" })]);
    liveCoordinator();
    const out = json();
    expect(out.coordinator).toBe("live");
    expect(out.items).toEqual([
      expect.objectContaining({
        key,
        step: "to-coordinator",
        line: expect.stringMatching(/asks --to-coordinator a1$/),
      }),
    ]);
  });

  it("a tend state file that won't parse leaves a tend: line on stderr and the tick goes on", () => {
    fileStall();
    writeFileSync(join(loops, ".tender.json"), "{ torn");
    const r = run(["--json"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/^tend: can't read .*\.tender\.json: /m);
    expect(JSON.parse(r.stdout).items).toEqual([expect.objectContaining({ step: "nudge" })]);
  });

  it("--mark writes the state and a second tend reflects it", async () => {
    fileStall();
    const key = `stall:prd-demo:${since}`;
    const r = run(["--mark", key, "nudged"]);
    expect(r.status, r.stderr).toBe(0);
    const state = JSON.parse(readFileSync(join(loops, ".tender.json"), "utf8"));
    expect(state.marks[key].mark).toBe("nudged");
    const [out, extra, bogus] = await Promise.all([
      jsonBeside(),
      runBeside(["--mark", key, "nudged", "extra"]),
      runBeside(["--mark", key, "bogus"]),
    ]);
    expect(out.items).toEqual([]);
    expect(extra.status).toBe(2);
    expect(bogus.status).toBe(2);
  });

  it("--stop-stuck stops a stuck dispatcher (TERM, then KILL) and leaves a ticking one alone (RISA-1461)", async () => {
    // A stand-in that ignores TERM, as a dispatcher whose event loop is stuck would.
    const g = runGroup(
      "bash",
      ["-c", "trap '' TERM; (while :; do sleep 0.2; done) </dev/null >/dev/null 2>&1 & echo $!"],
      { encoding: "utf8", hold: true, limit: 60 },
    );
    onTestFinished(() => g.stopGroup());
    const pid = Number(String(g.stdout).trim());
    expect(alive(pid)).toBe(true);
    writeFileSync(join(loops, ".dispatch.lock"), `${pid}\n`);
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ lastTickAt: Date.now() - 2 * MIN }));
    env.RISA_DISPATCH_STOP_SECS = "0.3";
    const [ticking, left] = await Promise.all([jsonBeside(), runBeside(["--stop-stuck", String(pid)])]);
    expect(ticking.items).toEqual([]);
    expect(left.status).toBe(1);
    expect(left.stderr).toMatch(/isn't a stuck dispatcher now/);
    expect(alive(pid)).toBe(true);

    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ lastTickAt: Date.now() - 20 * MIN }));
    expect(json().items).toEqual([
      expect.objectContaining({ key: `dispatch-stuck:${pid}`, step: "restart" }),
    ]);
    const r = run(["--stop-stuck", String(pid)]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(`stopped the stuck dispatcher (pid ${pid})\n`);
    expect(alive(pid)).toBe(false);
  });

  it("--stop-stuck takes a stuck dispatcher that is already a zombie for stopped (RISA-2295)", async () => {
    // kill(pid, 0) still succeeds for a zombie: its parent (the exec'd sleep 60) never reaps
    // it. The child exits only once its parent has exec'd sleep: one that exited first could
    // be reaped by the bash before the exec, leaving no pid at all (RISA-2968, RISA-3709).
    const marker = join(loops, "zombie.pid");
    const child = `until ps -o comm= -p "$0" | grep -q sleep; do sleep 0.02; done`;
    const g = runGroup(
      "bash",
      [
        "-c",
        `bash -c 'sh -c "$2" $$ & echo $! > "$1"; exec sleep 60' zombie "$1" "$2" </dev/null >/dev/null 2>&1 &
         until [ -s "$1" ]; do sleep 0.02; done`,
        "outer",
        marker,
        child,
      ],
      { encoding: "utf8", hold: true, limit: 60 },
    );
    onTestFinished(() => g.stopGroup());
    const pid = Number(readFileSync(marker, "utf8").trim());
    const stat = () =>
      spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
    await vi.waitFor(() => expect(stat()).toMatch(/^Z/), { timeout: scaledWait(10_000), interval: 50 });
    expect(alive(pid)).toBe(true);
    writeFileSync(join(loops, ".dispatch.lock"), `${pid}\n`);
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ lastTickAt: Date.now() - 20 * MIN }));
    env.RISA_DISPATCH_STOP_SECS = "0.3";
    const r = run(["--stop-stuck", String(pid)]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(`stopped the stuck dispatcher (pid ${pid})\n`);
  });

  it("--watch exits 0 printing a key once a stall appears in the dispatcher's state", async () => {
    liveTender();
    const watch = await startWatch();
    fileStall();
    expect(await watch.exit).toBe(0);
    expect(watch.out()).toBe(`stall:prd-demo:${since}\n`);
  });

  it("--watch exits 0 naming the key once a report arrives", async () => {
    liveTender();
    liveCoordinator();
    const watch = await startWatch();
    const report = await send(REPORT);
    expect(await watch.exit).toBe(0);
    expect(watch.out()).toBe(`report:${report.id}\n`);
  });

  it(
    "a message sent --to tender wakes the watch, a restarted one too, is listed and is marked read (RISA-4138)",
    async () => {
      liveTender();
      const box = join(loops, ".messages-to", "tender");
      const toTender = async (text) => {
        const from = { project: "demo-app", machine: "studio", session: "coordinator" };
        await fileHere(main, [{ dir: box, message: { from, to: "demo-app", text } }], env);
        return (await listHere(box)).find((m) => m.text === text).id;
      };
      // Filed while no watch ran (its worker restarting): the next watch wakes on it at once.
      const first = await toTender("The tender: file the export fault");
      const restarted = await startWatch({ ready: false });
      expect(await restarted.exit).toBe(0);
      expect(restarted.out()).toBe(`mail:${first}\n`);
      // It stamped the message shown: a stamp the hub failed in is said here, and the next watch wakes on it again (RISA-5098).
      expect(restarted.err()).toBe("");
      expect(json().items).toEqual([
        expect.objectContaining({
          key: `mail:${first}`,
          step: "read",
          text: "The tender: file the export fault",
        }),
      ]);
      // Shown once: the next watch waits, and wakes on the next message.
      const watch = await startWatch();
      const second = await toTender("The tender: check the lanes");
      expect(await watch.exit).toBe(0);
      expect(watch.out()).toBe(`mail:${second}\n`);
      const done = run(["--done", first]);
      expect(done.status, done.stderr).toBe(0);
      expect((await listHere(box, { done: true })).find((m) => m.id === first).doneAt).toBeTruthy();
    },
    HUB_TEST,
  );

  it("--watch fetches the inbox store on its first read and not on a poll that isn't a fetch poll", async () => {
    // A project with an inbox store (a temp bare repo, as tend-inbox.test.mjs makes it) and
    // a git on PATH that logs its arguments.
    const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" });
    const base = mkdtempSync(join(root, "store-"));
    const storeRemote = join(base, "store.git");
    execFileSync("git", ["init", "-q", "--bare", storeRemote]);
    const dir = join(base, "sample");
    execFileSync("git", ["init", "-q", "-b", "dev", dir]);
    for (const [k, v] of [
      ["user.email", "t@example.com"],
      ["user.name", "T"],
      ["core.hooksPath", "/dev/null"],
      ["commit.gpgsign", "false"],
    ])
      git(dir, "config", k, v);
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...fixture, name: "sample", inbox: { repo: storeRemote } }),
    );
    mkdirSync(join(dir, "plans"));
    writeFileSync(join(dir, "plans/backlog.md"), "# Backlog\n\n## Items\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    const identity = {
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
    };
    storeFor(storeRemote, {
      env: { ...process.env, ...identity, RISA_INBOX_STORE: join(base, "clones-other") },
    }).write("sample.md", () => "# Inbox\n\n## Features\n\n- Dark mode for the dashboard\n", "seed", {
      log: () => {},
    });
    const bin = join(base, "bin");
    const log = join(base, "git.log");
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    writeFileSync(log, "");
    const calls = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
    const fetches = () => calls().filter((c) => / fetch /.test(` ${c} `)).length;
    const pasks = join(dir, ".loops", ".asks");
    mkdirSync(pasks, { recursive: true });
    const wenv = {
      ...env,
      ...identity,
      RISA_ASKS_DIR: pasks,
      RISA_SESSIONS_DIR: join(dir, ".loops", ".sessions"),
      RISA_MESSAGES_DIR: join(dir, ".loops", ".messages"),
      RISA_INBOX_STORE: join(base, "clones"),
      RISA_INBOX_STORE_BACKOFF_MS: "0",
      RISA_MACHINE_CONFIG: join(base, "machine.json"),
      RISA_TEND_POLL: "0.2",
      PATH: `${bin}:${process.env.PATH}`,
    };
    // Plain tend fetches and counts the line.
    const once = spawnSync(process.execPath, [FRONT, "tend", "--json"], {
      cwd: root,
      encoding: "utf8",
      env: wenv,
    });
    expect(once.status, once.stderr).toBe(0);
    expect(JSON.parse(once.stdout).items).toEqual([
      expect.objectContaining({ key: "ingest:1", step: "ingest", line: expect.stringMatching(/ ingest$/) }),
    ]);
    expect(fetches()).toBeGreaterThan(0);
    writeFileSync(log, "");
    const child = spawn(process.execPath, [FRONT, "tend", "--watch"], {
      cwd: root,
      env: wenv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    await vi.waitFor(() => expect(fetches()).toBeGreaterThan(0), {
      timeout: scaledWait(10_000),
      interval: 50,
    });
    await new Promise((r) => setTimeout(r, 500)); // the first read's fetches all done
    const first = fetches();
    const before = calls().length;
    // A poll's read of an unchanged clone starts no git (RISA-3645): the tracking ref's file,
    // rewritten as it was, makes the next poll's read ask git for it again.
    const ref = join(
      storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(base, "clones") } }).dir,
      TRACKING,
    );
    writeFileSync(ref, readFileSync(ref, "utf8"));
    await new Promise((r) => setTimeout(r, 1500));
    expect(child.exitCode).toBe(null);
    expect(calls().length).toBeGreaterThan(before); // the polls ran and read the store
    expect(fetches()).toBe(first);
  });
});

it("tend --watch waits on the hub's channel only for asks on the hub, and polls once the config breaks", () => {
  const main = tempDir("tend-channel-");
  const dir = join(main, ".loops", ".asks");
  mkdirSync(dir, { recursive: true });
  const config = join(main, "risa.json");
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(config, JSON.stringify({ ...fixture, name: "pebbles" }));
  expect(channelProject(dir, {})).toBeNull();
  writeFileSync(join(dir, ON_HUB), "");
  expect(channelProject(dir, {})).toBe("pebbles");
  writeFileSync(config, "not a config");
  expect(channelProject(dir, {})).toBeNull();
});

describe("tend --watch during a hub outage (RISA-4335)", () => {
  const down = Object.assign(new Error("CONNECT_TIMEOUT"), { code: "CONNECT_TIMEOUT" });
  /** A watch over reads that fail or succeed in turn; the waits it took and the lines it said. */
  const watch = async (reads) => {
    const said = [];
    const waits = [];
    const keys = await watchLoop({
      poll: 1000,
      backoff: asksBackoff({ say: (line) => said.push(line), maxMs: 60_000 }),
      wait: async (ms) => void waits.push(ms),
      check: async () => reads.shift(),
    });
    return { keys, said, waits };
  };
  const fail = { keys: [], asksError: down };
  const ok = { keys: [] };

  it("says ten failures at most twice and waits longer between them", async () => {
    const { keys, said, waits } = await watch([...Array(10).fill(fail), { keys: ["stall:a"] }]);
    expect(keys).toEqual(["stall:a"]);
    expect(said.length).toBeLessThanOrEqual(2);
    expect(said.at(-1)).toMatch(/after 10 tries/);
    for (let i = 2; i < waits.length; i++) expect(waits[i]).toBeGreaterThanOrEqual(waits[i - 1]);
    expect(waits.at(-1)).toBeGreaterThan(waits[1]);
    expect(Math.max(...waits)).toBe(60_000);
  });

  it("starts the backoff over after a success", async () => {
    const { said, waits } = await watch([fail, fail, fail, ok, fail, { keys: ["stall:a"] }]);
    // waits[i] comes before read i: read 4 follows the success, read 5 one failure after it.
    expect(waits[4]).toBe(1000);
    expect(waits[5]).toBe(2000);
    expect(said.filter((l) => /can't list the asks/.test(l))).toHaveLength(2);
  });
});
