// The state tender's facts (tender-facts.ts tenderFacts), a case or more per kind: what each is made of,
// from scanners handed in, and what is published when a read fails. The accounts' own facts are
// state-accounts.test.mjs's, the tails' tender-tails.test.mjs's. The repos, sessions and machine are
// fictional.
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { activityRows } from "../sessions/activity.ts";
import { limitsFor } from "../sessions/context-size.ts";
import { SCAN_SEC, recordFacts, tenderFacts, withHubFacts } from "./tender-facts.ts";
import { scanners } from "../commands/state-tender.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const T0 = Date.parse("2026-12-01T09:00:00.000Z");

/** An activityRows row for NAME. */
const ROW = (name, state) => ({
  name,
  pid: 4300,
  label: null,
  role: name,
  interactive: name === "backlog",
  state,
  since: "2026-12-01T08:59:00.000Z",
  userAt: null,
  commands: [{ text: "pnpm test", startedAt: "2026-12-01T08:59:30.000Z", background: false }],
  subagents: [],
  jobs: [{ id: "j1", name: "slice check", state: "running", startedAt: "2026-12-01T08:58:00.000Z" }],
});

/** A home with two repo checkouts, `sample` and `other`, on the machine config. */
function machineWithTwoRepos() {
  const home = testTempDir("state-tender-activity-");
  const repos = ["sample", "other"].map((p) => {
    const path = join(home, p);
    mkdirSync(path);
    return { path };
  });
  return { home, machine: { path: join(home, "machine.json"), repos } };
}

/** One tenderFacts pass over MACHINE on stub scanners, SCANS and OPTS over the defaults: every fact. */
const pass = (home, machine, scans, opts = {}) =>
  tenderFacts(stubScanners(scans), {
    env: { HOME: home },
    machine,
    now: T0,
    accounts: () => [],
    log: () => {},
    ...opts,
  });

const facts = (home, machine, activity, log = () => {}) =>
  pass(home, machine, { activity }, { log }).filter((f) => f.kind === "activity");

const SESSION = {
  pid: 4207,
  startedAt: null,
  account: "pastry",
  project: "bakery",
  name: "ovens",
  kind: "loop",
  topic: "sourdough",
  dir: "/home/baker/bakery",
  state: "busy",
  since: null,
  risa: true,
};

describe("tenderFacts activity", () => {
  it("gives one fact per session in each repo, keyed <project>/<name>", () => {
    const { home, machine } = machineWithTwoRepos();
    const got = facts(home, machine, ({ path, now }) => {
      expect(now).toBe(T0);
      return [ROW(path === join(home, "sample") ? "backlog" : "coordinator", "working")];
    });
    expect(got.map((f) => f.key)).toEqual(["sample/backlog", "other/coordinator"]);
    const row = ROW("backlog", "working");
    expect(got[0].fact).toEqual({
      project: "sample",
      session: "backlog",
      label: null,
      role: "backlog",
      interactive: true,
      state: row.state,
      since: row.since,
      userAt: null,
      commands: row.commands,
      subagents: row.subagents,
      jobs: row.jobs,
      context: { size: null, limit: null, hard: null, over: null, note: null },
    });
  });

  it("says of each live session its role and whether the user asked for it as interactive (RISA-5728)", () => {
    const { home, machine } = machineWithTwoRepos();
    const sessions = join(home, "sample", ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    const put = (name, fields) =>
      writeFileSync(
        join(sessions, `${name}.json`),
        JSON.stringify({ pid: 4242, started: new Date(T0).toISOString(), ...fields }),
      );
    const published = () =>
      Object.fromEntries(
        facts(home, machine, ({ path, now }) =>
          activityRows(join(path, ".loops", ".sessions"), {
            ...{ now, jobs: { main: path }, flavor: "none", proc: () => ({ startedMs: T0 }) },
          }),
        ).map((f) => [f.key.replace("sample/", ""), [f.fact.role, f.fact.interactive]]),
      );
    const researcher = { kind: "backlog", role: "researcher" };
    put("backlog", { kind: "backlog", interactive: false });
    put("inbox", { kind: "inbox" });
    put("researcher-tides", { ...researcher, interactive: true });
    put("researcher-reefs", { ...researcher, interactive: false });
    put("backlog-lists", { kind: "backlog", interactive: false });
    put("task-chore", { kind: "backlog", role: "task", interactive: false });
    put("hotfix-theirs", { kind: "hotfix", by: "user" });
    put("hotfix-own", { kind: "hotfix", by: "coordinator" });
    put("coordinator", { kind: "coordinator" });
    // One from before there were marks, until its hand-over writes one.
    put("backlog-old", researcher);
    expect(published()).toEqual({
      backlog: ["backlog", true],
      inbox: ["inbox", true],
      "researcher-tides": ["researcher", true],
      "researcher-reefs": ["researcher", false],
      "backlog-lists": ["backlog", false],
      "task-chore": ["task", false],
      "hotfix-theirs": ["hotfix", true],
      "hotfix-own": ["hotfix", false],
      coordinator: ["coordinator", false],
      "backlog-old": ["researcher", true],
    });
    put("backlog-old", { ...researcher, interactive: false });
    expect(published()["backlog-old"]).toEqual(["researcher", false]);
  });

  it("publishes a session's context use, label and last user turn; nulls without them", () => {
    const { home, machine } = machineWithTwoRepos();
    const context = { size: 130_000, limit: 120_000, hard: 225_000, over: true, note: "130k over soft" };
    const got = facts(home, machine, ({ path }) =>
      path === join(home, "sample")
        ? [
            {
              ...ROW("prd-alpha", "working"),
              label: "Captain Sisko",
              userAt: "2026-12-01T08:55:00.000Z",
              context,
            },
          ]
        : [ROW("coordinator", "idle")],
    );
    expect(got[0].fact).toMatchObject({
      label: "Captain Sisko",
      userAt: "2026-12-01T08:55:00.000Z",
      context,
    });
    expect(got[1].fact).toMatchObject({
      label: null,
      userAt: null,
      context: { size: null, limit: null, hard: null, over: null, note: null },
    });
  });

  it("drops only a failing repo's rows and logs the failure", () => {
    const { home, machine } = machineWithTwoRepos();
    const lines = [];
    const got = facts(
      home,
      machine,
      ({ path }) => {
        if (path === join(home, "sample")) throw new Error("sessions folder unreadable");
        return [ROW("coordinator", "idle")];
      },
      (line) => lines.push(line),
    );
    expect(got.map((f) => f.key)).toEqual(["other/coordinator"]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("sample");
    expect(lines[0]).toContain("sessions folder unreadable");
  });

  it("publishes null limits and the project's name as store for a repo whose config won't load, and logs it once", () => {
    const { home, machine } = machineWithTwoRepos();
    writeFileSync(join(home, "sample", "risa.json"), "{ not json");
    const lines = [];
    const configs = new Map();
    const context = { size: 130_000, limit: 120_000, hard: 225_000, over: true, note: "130k over soft" };
    const activity = ({ path, config }) => {
      const project = path === join(home, "sample") ? "sample" : "other";
      configs.set(project, config);
      return [{ ...ROW(project === "sample" ? "backlog" : "coordinator", "working"), context }];
    };
    const { presence: presenceOf } = scanners();
    const all = pass(
      home,
      machine,
      { activity, presence: presenceOf },
      { log: (line) => lines.push(line), onRows: ({ unread }) => expect([...unread]).toEqual(["sample"]) },
    );
    const got = all.filter((f) => f.kind === "activity");
    expect(configs.get("sample")).toBeNull();
    expect(got[0].fact.context).toEqual({ size: 130_000, limit: null, hard: null, over: null, note: null });
    expect(got[1].fact.context).toEqual(context);
    const presence = all.filter((f) => f.kind === "presence");
    expect(presence.find((f) => f.key.startsWith("sample/"))?.fact.store).toBe("sample");
    expect(presence.find((f) => f.key.startsWith("other/"))?.fact.store).toBe("other");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("sample");
    expect(lines[0]).toContain("context limits published null");
    expect(lines[0]).toContain("presence facts publish store sample");
  });

  it("loads each repo's config once a pass, with the tender's env, for both the activity limit and the presence store", () => {
    const { home, machine } = machineWithTwoRepos();
    // The sample project's fictional config (named `sample`), never the checkout's own.
    copyFileSync(SAMPLE_CONFIG, join(home, "sample", "risa.json"));
    // Keys only the tender's env carries: the file names neither the store nor the limit.
    const env = { HOME: home, SAMPLE_INBOX: "sample-inbox.md", SAMPLE_SOFT: "77000" };
    const loads = [];
    const load = (path, given) => {
      loads.push({ path, env: given });
      const { config } = loadConfig({ path, env: given });
      return {
        ...config,
        inbox: { repo: "shared", file: given.SAMPLE_INBOX },
        roles: { ...config.roles, backlog: { context: { soft: Number(given.SAMPLE_SOFT) } } },
      };
    };
    const rows = ({ path, config }) => {
      if (path !== join(home, "sample")) return [];
      const { soft, hard } = limitsFor("backlog", { env: {}, config });
      return [
        { ...ROW("backlog", "working"), context: { size: null, limit: soft, hard, over: null, note: null } },
      ];
    };
    const lines = [];
    const all = pass(
      home,
      machine,
      { activity: rows, presence: scanners().presence },
      { env, log: (line) => lines.push(line), loadConfig: load },
    );
    expect(loads).toEqual([{ path: join(home, "sample", "risa.json"), env }]);
    const activity = all.filter((f) => f.kind === "activity" && f.fact.project === "sample");
    expect(activity.map((f) => f.fact.context.limit)).toEqual([77_000]);
    const presence = all.filter((f) => f.kind === "presence" && f.fact.project === "sample");
    expect(presence.map((f) => f.fact.store)).toEqual(["sample-inbox"]);
    expect(lines).toEqual([]);
  });
});

describe("tenderFacts", () => {
  it("is the tender fact, then one per session and account, keyed by pid and name", () => {
    const home = testTempDir("state-tender-home-");
    const account = { name: "pastry", sessions: 1 };
    const facts = pass(
      home,
      { path: join(home, "machine.json"), repos: [] },
      { sessions: () => [SESSION] },
      {
        pid: 4101,
        startedAt: "2026-12-01T08:00:00.000Z",
        accounts: ({ sessions }) => (expect(sessions).toEqual([SESSION]), [account]),
      },
    );
    expect(facts.map((f) => [f.kind, f.key])).toEqual([
      ["tender", "tender"],
      ["session", "4207"],
      ["account", "pastry"],
    ]);
    expect(facts[0].fact).toEqual({
      release: JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version,
      pid: 4101,
      startedAt: "2026-12-01T08:00:00.000Z",
      scanSec: SCAN_SEC,
    });
    expect(facts[1].fact).toEqual(SESSION);
  });

  it("carries the hub's fingerprints on the tender fact alone, each left out when there is none", () => {
    const home = testTempDir("state-tender-home-");
    const at = { path: join(home, "machine.json"), repos: [] };
    const tenderOf = (all) => all.find((f) => f.kind === "tender").fact;
    const both = pass(home, at, { sessions: () => [SESSION] }, { hubNext: "f2", hubNow: "f1" });
    expect(tenderOf(both)).toMatchObject({ hubNext: "f2", hubNow: "f1" });
    expect(both.find((f) => f.kind === "session").fact).toEqual(SESSION);
    const one = tenderOf(withHubFacts(both, { hubNow: "f3" }));
    expect(one).toMatchObject({ hubNow: "f3" });
    expect(one).not.toHaveProperty("hubNext");
  });

  it("fails whole when the session scan does, so the tender keeps its last facts", () => {
    const { home, machine } = machineWithTwoRepos();
    const sessions = () => {
      throw new Error("no process table");
    };
    expect(() => pass(home, machine, { sessions })).toThrow("no process table");
  });
});

describe("tenderFacts dispatchers (RISA-1827)", () => {
  it("says of each checkout its store, its pin and the release its dispatcher runs, whoever leads", () => {
    const { home, machine } = machineWithTwoRepos();
    const release = join(home, ".risa/releases/v0.60.0");
    mkdirSync(release, { recursive: true });
    const [sample, other] = machine.repos.map((r) => r.path);
    /** @type {Record<string, any>} */
    const configs = {
      [sample]: { name: "sample", risaVersion: "0.61.0", inbox: { repo: "git@example.invalid:store.git" } },
      [other]: { name: "other" },
    };
    for (const path of [sample, other]) writeFileSync(join(path, "risa.json"), "{}");
    const loadConfig = (/** @type {string} */ path) => configs[dirname(path)];
    const said = (/** @type {any} */ dispatcher) =>
      pass(home, machine, { dispatcher }, { loadConfig })
        .filter((f) => f.kind === "dispatcher")
        .map((f) => [f.key, f.fact]);
    const started = `node ${release}/loops/dispatch.mjs --every 60 --service`;
    // The `risa` link's release, and a worktree still on an older pin than its main checkout's.
    mkdirSync(join(release, "bin"));
    writeFileSync(join(release, "bin/risa"), "");
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    symlinkSync(join(release, "bin/risa"), join(home, ".local/bin/risa"));
    const ovens = join(sample, ".loops/ovens");
    mkdirSync(ovens, { recursive: true });
    writeFileSync(join(ovens, "risa.json"), JSON.stringify({ risaVersion: "0.60.0" }));
    mkdirSync(join(sample, ".loops/pies"));
    writeFileSync(join(sample, ".loops/pies/risa.json"), JSON.stringify({ risaVersion: "0.59.0" }));
    for (const [name, top] of [
      ["ovens", ovens],
      ["gone", join(sample, ".loops/gone")],
      // As git writes it with worktree.useRelativePaths.
      ["pies", "../../../.loops/pies"],
    ]) {
      mkdirSync(join(sample, ".git/worktrees", name), { recursive: true });
      writeFileSync(join(sample, ".git/worktrees", name, "gitdir"), `${top}/.git\n`);
    }
    writeFileSync(join(release, "package.json"), JSON.stringify({ version: "0.60.0" }));
    const linked = "0.60.0";
    const none = {
      project: "other",
      store: false,
      pin: null,
      linked,
      follows: true,
      worktrees: [],
      up: false,
      release: null,
    };
    const worktrees = [
      { name: "ovens", pin: "0.60.0" },
      { name: "pies", pin: "0.59.0" },
    ];
    const mine = {
      project: "sample",
      store: true,
      pin: "0.61.0",
      linked,
      follows: true,
      worktrees,
      up: true,
    };
    expect(said((p) => (p === sample ? started : false))).toEqual([
      [sample, { ...mine, release: "v0.60.0" }],
      [other, none],
    ]);
    // A checkout's own, or one ps can't read: up, of no release it can name.
    for (const args of [`node ${sample}/loops/dispatch.mjs --every 60`, null])
      expect(said((p) => (p === sample ? args : false))[0][1]).toEqual({ ...mine, release: null });
    // A worktree whose place can't be read: its pin is unknown, never none.
    rmSync(join(sample, ".git/worktrees/gone/gitdir"));
    mkdirSync(join(sample, ".git/worktrees/gone/gitdir"));
    expect(said(() => false)[0][1].worktrees).toBeNull();
    // A link to a checkout, not a release's folder: it follows no pin.
    const dev = join(home, "dev");
    mkdirSync(join(dev, "bin"), { recursive: true });
    writeFileSync(join(dev, "bin/risa"), "");
    writeFileSync(join(dev, "package.json"), JSON.stringify({ version: "0.60.0" }));
    rmSync(join(home, ".local/bin/risa"));
    symlinkSync(join(dev, "bin/risa"), join(home, ".local/bin/risa"));
    expect(said(() => false)[1][1]).toMatchObject({ linked: "0.60.0", follows: false });
  });
});

describe("tenderFacts presence", () => {
  it("is what the scanner gives each repo's rows, handed the machine, the store, the sessions and the accounts", () => {
    const { home, machine } = machineWithTwoRepos();
    const asked = [];
    const got = pass(
      home,
      { ...machine, accounts: [{ name: "pastry", dir: "~/.claude" }] },
      {
        sessions: () => [SESSION],
        activity: ({ path }) => (path === join(home, "sample") ? [ROW("backlog", "idle")] : []),
        presence: (rows, project, o) => {
          asked.push([project, o]);
          return rows.map((r) => ({ kind: "presence", key: `${project}/${r.name}`, fact: { id: "a" } }));
        },
      },
      { env: { HOME: home, RISA_MACHINE_NAME: "galley" } },
    );
    expect(got.filter((f) => f.kind === "presence")).toEqual([
      { kind: "presence", key: "sample/backlog", fact: { id: "a" } },
    ]);
    expect(asked.map(([project, o]) => [project, o.machine, o.store, o.home])).toEqual([
      ["sample", "galley", "sample", home],
      ["other", "galley", "other", home],
    ]);
    expect(asked[0][1].sessions).toEqual([SESSION]);
    expect(asked[0][1].accounts.map((a) => a.name)).toEqual(["pastry"]);
  });
});

describe("session and job records", () => {
  /** A fictional repo "bakery" with two session records, a pending claim and two job records. */
  const repo = () => {
    const home = testTempDir("state-tender-records-");
    const path = join(home, "bakery");
    const sessions = join(path, ".loops", ".sessions");
    const jobs = join(path, ".loops", ".jobs");
    mkdirSync(sessions, { recursive: true });
    mkdirSync(jobs, { recursive: true });
    const put = (dir, file, v) => writeFileSync(join(dir, file), JSON.stringify(v));
    put(sessions, "oven.json", {
      pid: 999999991,
      kind: "loop",
      model: "opus",
      role: "baker",
      rotating: true,
      ended: "2026-12-01T08:30:00.000Z",
      command: "claude --prompt SECRET",
    });
    put(sessions, "oven.pending", { pid: 4242, started: "2026-12-01T08:00:00.000Z" });
    put(sessions, "cool.json", { pid: 999999992, kind: "loop", model: "sonnet" });
    put(jobs, "j1.json", {
      id: "j1",
      state: "running",
      started: "2026-12-01T08:00:00.000Z",
      cwd: path,
      owner: "oven",
    });
    put(jobs, "j2.json", {
      id: "j2",
      state: "done",
      started: "2026-12-01T08:05:00.000Z",
      cwd: path,
      owner: "cool",
    });
    return { home, path, jobs };
  };
  const collect = (home, path, scans = {}, log = () => {}) =>
    pass(
      home,
      { path: join(home, "machine.json"), repos: [{ path }] },
      { sessions: () => [SESSION], sessionRecords: scanners().sessionRecords, ...scans },
      { log },
    );

  it("publishes each session record without its command, with its pending claim, beside the unchanged session facts", () => {
    const { home, path } = repo();
    const facts = collect(home, path);
    expect(facts.filter((f) => f.kind === "session").map((f) => f.fact)).toEqual([SESSION]);
    const records = facts.filter((f) => f.kind === "session-record");
    expect(records.map((f) => f.key)).toEqual(["bakery/cool", "bakery/oven"]);
    const oven = records[1].fact;
    expect(oven).toMatchObject({
      model: "opus",
      role: "baker",
      rotating: true,
      ended: "2026-12-01T08:30:00.000Z",
    });
    expect(oven).not.toHaveProperty("command");
    expect(oven.pending).toEqual({ pid: 4242, started: "2026-12-01T08:00:00.000Z" });
    expect(records[0].fact.pending).toBeNull();
  });

  it("leaves out a repo's session records when they fail to read, says so, and keeps its jobs", () => {
    const { home, path } = repo();
    const lines = [];
    const sessionRecords = () => {
      throw new Error("the records folder is unreadable");
    };
    const got = collect(home, path, { sessionRecords }, (line) => lines.push(line));
    expect(got.filter((f) => f.kind === "session-record")).toEqual([]);
    expect(got.filter((f) => f.kind === "job")).toHaveLength(2);
    expect(lines).toEqual([expect.stringContaining("the records folder is unreadable")]);
  });

  it("leaves out a repo's jobs when they fail to read, says so, and keeps its session records", () => {
    const { path } = repo();
    /** @type {string[]} */
    const lines = [];
    const got = recordFacts(
      { project: "bakery", path, log: (line) => lines.push(line) },
      scanners().sessionRecords,
      () => {
        throw new Error("the jobs folder is unreadable");
      },
    );
    expect(got.map((f) => f.key)).toEqual(["bakery/cool", "bakery/oven"]);
    expect(lines).toEqual([expect.stringContaining("the jobs folder is unreadable")]);
  });

  it("publishes each job record keyed by project and id; a removed record's fact goes at the next pass", () => {
    const { home, path, jobs } = repo();
    const job = (facts) =>
      facts.filter((f) => f.kind === "job").map((f) => [f.key, f.fact.state, f.fact.owner]);
    expect(job(collect(home, path))).toEqual([
      ["bakery/j1", "running", "oven"],
      ["bakery/j2", "done", "cool"],
    ]);
    rmSync(join(jobs, "j1.json"));
    expect(job(collect(home, path))).toEqual([["bakery/j2", "done", "cool"]]);
  });

  it("lists what was published through fleet_read.session_records and fleet_read.jobs, and drops a removed job", async () => {
    const { home, path, jobs } = repo();
    const root = testTempDir("state-tender-hub-");
    const { url, drop } = await freshHub(join(root, "hub"));
    const db = await connect(url);
    try {
      const publish = (facts) => OPS["facts.publish"](db, { machine: "galley", facts, ttlSec: 60 });
      await publish(collect(home, path));
      const rec = await db.query("select * from fleet_read.session_records order by name");
      expect(rec.map((r) => [r.machine, r.project, r.name, r.role, r.model])).toEqual([
        ["galley", "bakery", "cool", null, "sonnet"],
        ["galley", "bakery", "oven", "baker", "opus"],
      ]);
      expect(rec[1].ended).toBe("2026-12-01T08:30:00.000Z");
      const list = async () =>
        (await db.query("select id, state, owner from fleet_read.jobs order by id")).map((r) => [
          r.id,
          r.state,
          r.owner,
        ]);
      expect(await list()).toEqual([
        ["j1", "running", "oven"],
        ["j2", "done", "cool"],
      ]);
      rmSync(join(jobs, "j1.json"));
      await publish(collect(home, path));
      expect(await list()).toEqual([["j2", "done", "cool"]]);
    } finally {
      await db.end();
      await drop();
    }
  });
});
