// `risa job list`: which jobs it shows, `--mine`, `--id` and `--json --tail`.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { describe, expect, it } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { newRecord, readRecord, tailLines, writeRecord } from "./record.ts";
import { CLI, cli, dir, env, startJob, until, useJobs } from "./job-fixture.ts";

useJobs();

describe("risa job", () => {
  it("list shows running, waiting and lost jobs and counts the ended ones; --all shows them too (RISA-1956)", () => {
    const job = (/** @type {string[]} */ args, extra = {}) =>
      runGroup("node", [CLI, ...args], { encoding: "utf8", env: { ...env, ...extra } });
    const ended = (/** @type {string} */ code) => {
      const r = job(["run", "--", "bash", "-c", `exit ${code}`], { RISA_SESSION_NAME: "prd-a" });
      expect(r.status).toBe(Number(code));
      return String(r.stderr).split("\n")[0].replace(/^job /, "");
    };
    const done = ended("0");
    const failed = ended("3");
    const running = String(job(["start", "--", "sleep", "30"], { RISA_SESSION_NAME: "prd-a" }).stdout).trim();
    expect(readRecord(dir, done).state).toBe("done");
    expect(readRecord(dir, failed).state).toBe("failed");
    const lines = (/** @type {string[]} */ args) =>
      String(job(["list", ...args], { RISA_SESSION_NAME: "prd-a" }).stdout)
        .split("\n")
        .filter(Boolean);
    const ids = (/** @type {string[]} */ args) =>
      lines(args)
        .map((l) => l.split(" ")[0])
        .sort();
    expect(lines([])).toEqual([
      expect.stringMatching(`^${running} `),
      "2 ended: risa job list --all lists them",
    ]);
    expect(lines(["--mine"])).toEqual([
      expect.stringMatching(`^${running} `),
      "2 ended: risa job list --mine --all lists them",
    ]);
    expect(ids(["--all"])).toEqual([done, failed, running].sort());
    expect(ids(["--mine", "--all"])).toEqual([done, failed, running].sort());
    const json = (/** @type {string[]} */ args) =>
      JSON.parse(String(job(["list", "--json", ...args]).stdout)).map(
        (/** @type {{ id: string }} */ j) => j.id,
      );
    expect(json([])).toEqual([running]);
    expect(json(["--all"]).sort()).toEqual([done, failed, running].sort());
  });

  it("list keeps an ended job while its follow-up still runs, until it settles (RISA-1956)", async () => {
    const job = (/** @type {string[]} */ args) => runGroup("node", [CLI, ...args], { encoding: "utf8", env });
    const marker = join(dir, "go");
    const id = String(
      job([
        "start",
        "--then",
        `while [ ! -f ${marker} ] && [ -d "${dir}" ]; do sleep 0.05; done`,
        "--",
        "true",
      ]).stdout,
    ).trim();
    await until(() => readRecord(dir, id)?.state === "done");
    expect(String(job(["list"]).stdout)).toContain(id);
    writeFileSync(marker, "");
    expect(job(["wait", id]).status).toBe(0);
    expect(readRecord(dir, id).then.exit).toBe(0);
    expect(String(job(["list"]).stdout)).toBe("1 ended: risa job list --all lists them\n");
  });

  it("list --mine shows only the caller's owner's jobs", () => {
    const mine = startJob(["--label", "mine", "--", "true"], { RISA_SESSION_NAME: "prd-a" });
    const theirs = startJob(["--", "true"], { RISA_SESSION_NAME: "prd-b" });
    const out = cli(["list", "--mine", "--all"], { RISA_SESSION_NAME: "prd-a" }).out;
    expect(out).toContain(mine);
    expect(out).toContain("mine");
    expect(out).not.toContain(theirs);
    expect(cli(["list", "--all"]).out).toContain(theirs);
  });

  it("list --mine keeps to the caller's checkout under a shared owner, and shows each job's checkout", () => {
    const root = tempDir("risa-jobs-checkouts-");
    const main = join(root, "main");
    mkdirSync(main);
    const git = (/** @type {string[]} */ args) =>
      expect(spawnSync("git", args, { cwd: main, encoding: "utf8" }).status).toBe(0); // raw-child: a short git call that returns before the case goes on
    git(["init", "-q"]);
    git(["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x"]);
    const [a, b] = ["fixes-1", "fixes-2"].map((n) => {
      git(["worktree", "add", "-q", "-b", n, join(root, n)]);
      return join(root, n);
    });
    const owner = { RISA_SESSION_NAME: "prd-fixes" };
    const inA = startJob(["--label", "slice check", "--", "true"], owner, a);
    const inB = startJob(["--label", "slice check", "--", "true"], owner, b);
    // The id names the slice's worktree; the owner stays the shared session name (RISA-1361).
    expect(inA).toMatch(/^fixes-1-\d{8}-\d{6}-[0-9a-f]{4}$/);
    expect(readRecord(dir, inA).owner).toBe("prd-fixes");
    const mineA = cli(["list", "--mine", "--all"], owner, a).out;
    expect(mineA).toContain(inA);
    expect(mineA).not.toContain(inB);
    expect(mineA).toMatch(/ {2}fixes-1 {2}slice check/);
    expect(cli(["list", "--mine", "--all"], owner, b).out).toContain(inB);
    expect(cli(["list", "--mine", "--all"], owner, b).out).not.toContain(inA);
    // A record from before `checkout` was kept matches on its cwd.
    const old = readRecord(dir, inA);
    delete old.checkout;
    writeRecord(dir, old);
    expect(cli(["list", "--mine", "--all"], owner, a).out).toContain(inA);
    expect(cli(["list", "--mine", "--all"], owner, b).out).not.toContain(inA);
    const all = cli(["list", "--all"], {}, a).out;
    expect(all).toMatch(/ {2}fixes-2 {2}slice check/);
    expect(startJob(["--label", "trunk", "--", "true"], owner, main)).toMatch(/^prd-fixes-\d{8}-/);
    expect(cli(["list", "--all"], {}, main).out).toMatch(/ {2}main {2}trunk/);
    expect(cli(["list", "--mine", "--all"], owner, main).out).not.toContain(inA);
    removeTemp(root);
  });
});

describe("job list --id (RISA-2159)", () => {
  /** Writes N ended records (a done job's), ids job-0000…; returns the ids. */
  const ended = (/** @type {number} */ n) =>
    Array.from({ length: n }, (_, i) => {
      const id = `loaf-1-20261204-0900${String(i).padStart(4, "0")}-ab${i % 10}`;
      writeRecord(dir, {
        id,
        kind: "command",
        label: `loaf check ${i}`,
        cmd: ["true"],
        cwd: dir,
        owner: "loaf-1",
        started: "2026-12-04T09:00:00.000Z",
        state: i === 7 ? "failed" : "done",
        exit: i === 7 ? 127 : 0,
        signal: null,
        ended: "2026-12-04T09:00:01.000Z",
      });
      return id;
    });

  it("prints only the named jobs, ended ones too, and skips one not there", () => {
    const ids = ended(5);
    const r = cli(["list", "--id", ids[1], "--id", ids[3]]);
    expect(r.status, r.err).toBe(0);
    expect(
      r.out
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split(" ")[0]),
    ).toEqual([ids[1], ids[3]]);
    const json = JSON.parse(
      cli(["list", "--json", "--id", ids[3], "--id", "loaf-1-gone", "--id", "../x"]).out,
    );
    expect(json.map((/** @type {{ id: string }} */ j) => j.id)).toEqual([ids[3]]);
  });

  it(
    "the lander reads only the jobs its wave names through it, and records them for the prune",
    async () => {
      const { defaultDeps, namedJobIds } = await import("../build/lander.ts");
      const ids = ended(400);
      const lander = join(dir, "lander");
      const at = { mainDir: dir, env: { ...env, RISA_CONFIG: "", RISA_LANDER_DIR: lander } };
      const real = defaultDeps(at);
      /** @type {string[][]} */
      const calls = [];
      const deps = defaultDeps({
        ...at,
        run: (/** @type {string[]} */ a, /** @type {any} */ o) => (calls.push(a), real.run(a, o)),
      });
      const wave = {
        jobs: { "check:1": { id: ids[7] } },
        slices: [{ reviewAgent: { id: ids[300] } }],
        exceptions: [],
      };
      const named = namedJobIds(wave);
      const list = deps.job.list(named, "loaf");
      expect(calls).toEqual([["job", "list", "--json", "--id", ids[7], "--id", ids[300]]]);
      expect(list.map((/** @type {{ id: string }} */ j) => j.id)).toEqual([ids[7], ids[300]]);
      expect(list[0]).toMatchObject({ state: "failed", exit: 127 });
      expect(readFileSync(join(lander, "loaf.jobs"), "utf8")).toBe(`${ids[7]}\n${ids[300]}\n`);
    },
    scaledWait(30_000),
  );
});

describe("a caller's data (RISA-4773)", () => {
  const data = {
    topic: "loaf",
    prompt: "bake",
    state: "burnt",
    exit: 9,
    watch: { tell: "backlog", note: "rise", condition: "never", stopAsked: "x" },
  };
  const id = "loaf-1-20261204-090000-cccc";
  const waiting = () =>
    writeRecord(dir, {
      ...newRecord({
        id,
        label: "a wait",
        cmd: ["true"],
        cwd: dir,
        owner: "loaf-1",
        now: new Date(),
        watch: { condition: "time:x" },
        about: "for time:x, tell backlog",
        data,
      }),
      state: "stopped",
    });

  it("prints as fields of the row and of show, never over a field of jobs' own", () => {
    waiting();
    const [row] = JSON.parse(cli(["list", "--json", "--all", "--tail", "1"]).out);
    expect(row).toMatchObject({
      format: 1,
      id,
      label: "a wait",
      owner: "loaf-1",
      kind: "command",
      state: "stopped",
      watch: { condition: "time:x", tell: "backlog", note: "rise" },
      topic: "loaf",
      prompt: "bake",
      tail: [],
    });
    expect(row).toHaveProperty("started");
    expect(row).not.toHaveProperty("data");
    expect(row).not.toHaveProperty("exit");
    expect(row.watch).not.toHaveProperty("stopAsked");
    const shown = cli(["show", id]).out.split("\n");
    for (const l of ["state: stopped", "topic: loaf", "watch.tell: backlog", "watch.condition: time:x"])
      expect(shown).toContain(l);
    expect(shown.some((l) => /^(data|exit):/.test(l))).toBe(false);
  });

  it("the list's parentheses are the caller's shown text", () => {
    waiting();
    expect(cli(["list", "--all"]).out).toMatch(/a wait {2}\(for time:x, tell backlog\)\n/);
  });
});

describe("job list --json --tail (RISA-2369)", () => {
  const job = (/** @type {string[]} */ args) => {
    const r = runGroup("node", [CLI, ...args], { encoding: "utf8", env });
    return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
  };
  const record = (/** @type {string} */ id) =>
    writeRecord(dir, {
      id,
      kind: "command",
      label: id,
      cmd: ["true"],
      cwd: dir,
      owner: "loaf-1",
      started: "2026-12-04T09:00:00.000Z",
      state: "done",
      exit: 0,
      signal: null,
      ended: "2026-12-04T09:00:01.000Z",
    });

  it("gives each job its log's last lines, ANSI stripped, [] with no log, and a waiting job its at", () => {
    record("loaf-1-20261204-090000-aaaa");
    record("loaf-1-20261204-090001-bbbb");
    writeFileSync(
      join(dir, "loaf-1-20261204-090000-aaaa.log"),
      "one\n\x1b[31mtwo\x1b[0m\n\x1b[1;32m✓ three\x1b[0m done\n",
    );
    const waiting = job(["start", "--at", "+60m", "--", "true"]);
    expect(waiting.status, waiting.err).toBe(0);
    const id = waiting.out.trim();
    const r = job(["list", "--json", "--all", "--tail", "2"]);
    expect(r.status, r.err).toBe(0);
    const byId = Object.fromEntries(JSON.parse(r.out).map((/** @type {any} */ j) => [j.id, j]));
    expect(byId["loaf-1-20261204-090000-aaaa"].tail).toEqual(["two", "✓ three done"]);
    expect(byId["loaf-1-20261204-090001-bbbb"].tail).toEqual([]);
    expect(byId[id]).toMatchObject({ state: "waiting", tail: [] });
    expect(Date.parse(byId[id].at)).toBeGreaterThan(Date.now());
    for (const j of JSON.parse(job(["list", "--json", "--all"]).out)) expect(j).not.toHaveProperty("tail");
    for (const bad of ["0", "x", "-1"]) expect(job(["list", "--json", "--tail", bad]).status).toBe(2);
    expect(job(["list", "--json", "--tail"]).status).toBe(2);
  });

  it("reads a log larger than its chunk from the end, whole lines only", () => {
    const log = join(dir, "big.log");
    const lines = Array.from({ length: 30_000 }, (_, i) => `line ${i} ${"é".repeat(i % 7)}`);
    writeFileSync(log, `${lines.join("\n")}\n`);
    expect(tailLines(log, 3)).toEqual(lines.slice(-3));
    expect(tailLines(log, 10_000)).toEqual(lines.slice(-10_000));
    writeFileSync(log, "a\nb");
    expect(tailLines(log, 5)).toEqual(["a", "b"]);
    writeFileSync(log, "");
    expect(tailLines(log, 5)).toEqual([]);
  });
});
