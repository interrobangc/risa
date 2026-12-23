// The reopen, ask and resume of a claimed lane away from home (fleet-placement-2, US 4):
// awayFacts as unit cases, and the tick in this process through the dispatch fixture, with
// the real home.ts on a temp bare repo standing in for the inbox store: its homes file names
// another machine (mac-b) as the home, its claims file this machine's (mac-a) running claim
// on alpha. All projects, machines, topics and sessions are fictional; nothing touches a real
// store or a real Claude.
import { execFileSync } from "node:child_process";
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
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { pick } from "../dispatch/dispatch-pick.ts";
import {
  T0,
  asks as fixtureAsks,
  calls,
  deadRecord,
  deadHeadless,
  wakeOf,
  wakes,
  env as fixtureEnv,
  loops as fixtureLoops,
  main as fixtureMain,
  openCalls,
  scripts,
  setRows,
  useDispatchRepo,
  worktree,
} from "../dispatch/dispatch-fixture.mjs";
import { CLAIMS_FILE, claimTopic, parseClaims, renderClaims } from "../scheduling/claim-rules.ts";
import { claimsNow } from "../scheduling/claims.ts";
import { AWAY_MARK, awayFacts } from "../scheduling/offers.ts";
import { HOMES_FILE, homeTick } from "./home.ts";

describe("awayFacts", () => {
  const facts = () => ({
    rows: [
      { topic: "alpha", state: "running", after: ["zeta"] },
      { topic: "beta", state: "running" },
      { topic: "gamma", state: "planned", waiting: 2 },
    ],
    worktrees: [
      { name: "alpha", branch: "prd/alpha" },
      { name: "alpha-1", branch: "slice/alpha/1" },
      { name: "beta", branch: "prd/beta" },
      { name: "plan-gamma", branch: "plan/gamma" },
    ],
    sessions: [
      { name: "prd-alpha", live: false, managed: true },
      { name: "prd-beta", live: false, managed: true },
      { name: "backlog", live: true, managed: true },
    ],
    reopens: { "prd-beta": 1 },
    now: 1,
  });

  it("keeps only the claimed topics' rows, worktrees and sessions and leaves its input alone", () => {
    const input = facts();
    const before = structuredClone(input);
    const out = awayFacts(input, { lanes: ["alpha"] });
    expect(input).toEqual(before);
    expect(out.rows).toEqual([{ topic: "alpha", state: "running", after: ["zeta", AWAY_MARK] }]);
    expect(out.worktrees).toEqual([
      { name: "alpha", branch: "prd/alpha" },
      { name: "alpha-1", branch: "slice/alpha/1" },
    ]);
    expect(out.sessions).toEqual([{ name: "prd-alpha", live: false, managed: true }]);
    expect(out.reopens).toEqual({ "prd-beta": 1 });
    expect(awayFacts(input, { lanes: [] })).toMatchObject({ rows: [], worktrees: [], sessions: [] });
  });

  it("the pick over it never starts or plans a claimed topic", () => {
    const rows = [
      { topic: "alpha", state: "planned", waiting: 1 },
      { topic: "beta", state: "to-write", waiting: 3 },
      { topic: "gamma", state: "replan" },
    ];
    // Without the reduction the pick starts alpha.
    expect(pick({ rows, now: 1 }).action).toBe("start");
    const p = pick(awayFacts({ rows, now: 1 }, { lanes: ["alpha", "beta", "gamma"] }));
    expect(p.action).toBe("none");
    expect(p.reasons.map((r) => r.topic)).toEqual(["alpha", "beta", "gamma"]);
    expect(p.reasons.every((r) => r.why.includes(AWAY_MARK))).toBe(true);
    // A dead claimed lane is still reopened.
    const dead = pick(
      awayFacts(
        {
          rows: [{ topic: "alpha", state: "running" }],
          worktrees: [{ name: "alpha", branch: "prd/alpha" }],
          sessions: [{ name: "prd-alpha", live: false, managed: true }],
          now: 1,
        },
        { lanes: ["alpha"] },
      ),
    );
    expect(dead).toMatchObject({ action: "reopen", topic: "alpha", session: "prd-alpha", worktree: "alpha" });
  });
});

describe("the tick away from home", () => {
  useDispatchRepo();

  const ME = "mac-a";
  const HOME = "mac-b";
  const PROJECT = "fixture";
  const root = realpathSync(tempDir("fleet-reopen-"));
  const remote = join(root, "store.git");
  const config = {
    ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")),
    inbox: { repo: remote },
  };
  // The store's commits need a git identity: the temp HOME hides the user's.
  const IDENTITY = {
    GIT_AUTHOR_NAME: "Fleet Test",
    GIT_AUTHOR_EMAIL: "fleet@example.invalid",
    GIT_COMMITTER_NAME: "Fleet Test",
    GIT_COMMITTER_EMAIL: "fleet@example.invalid",
  };
  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;
  /** @type {NodeJS.ProcessEnv} */
  let tickEnv;
  const usageDir = () => join(fixtureLoops, ".usage");
  /** A stopped background session's config folder: the one its kind gets under the tick's HOME. */
  const AT_HOME = { configDir: join(root, "home", ".claude") };

  /** The store's FILE as TEXT, written from a writer clone of its own. */
  const put = (/** @type {string} */ file, /** @type {string} */ text) =>
    storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "writer") } }).write(
      file,
      () => text,
      `edit ${file}`,
      { log: () => {} },
    );

  beforeAll(() => {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    put(HOMES_FILE, `${JSON.stringify({ [PROJECT]: { machine: HOME } }, null, 2)}\n`);
    const at = "2026-11-29T11:00:00.000Z";
    const alpha = claimTopic(parseClaims(null), { project: PROJECT, topic: "alpha", machine: ME, at }).claims;
    // delta: a claimed lane whose session here is its planner (plan-delta).
    put(
      CLAIMS_FILE,
      renderClaims(claimTopic(alpha, { project: PROJECT, topic: "delta", machine: ME, at }).claims),
    );
  });
  afterAll(() => removeTemp(root));
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, fixtureEnv, IDENTITY);
    cwd = process.cwd();
    process.chdir(fixtureMain);
    tickEnv = {
      ...fixtureEnv,
      ...IDENTITY,
      HOME: join(root, "home"),
      RISA_MACHINE_NAME: ME,
      RISA_MACHINE_CONFIG: "",
      RISA_INBOX_STORE: join(root, `clones-${Date.now()}-${Math.random()}`),
    };
    rmSync(usageDir(), { recursive: true, force: true });
    worktree("alpha", "prd/alpha");
    worktree("beta", "prd/beta");
    setRows([
      { topic: "alpha", state: "running" },
      { topic: "beta", state: "running" },
    ]);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  /** The real home step on the temp store's config. */
  const home = {
    homeTick: (/** @type {Parameters<typeof homeTick>[0]} */ f) => homeTick({ ...f, config }),
  };
  /** A stand-in fleet module: the temp store as the target, the real claims read and awayFacts, no digest. */
  const fleet = () => ({
    targetOf: (/** @type {any} */ _c, /** @type {NodeJS.ProcessEnv} */ env) => ({
      store: storeFor(remote, { env }),
      project: PROJECT,
    }),
    claimsNow,
    awayFacts,
    charterOf: () => null,
    digestOf: (/** @type {any} */ i) => i,
    digestStep: (/** @type {any} */ o) => ({ lines: [], state: o.state ?? {} }),
  });
  /** One tick in this process. */
  const tickOnce = async (/** @type {NodeJS.ProcessEnv} */ extra = {}) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const env = { ...tickEnv, ...extra };
    return tick(pathsOf(fixtureMain, env), { env, say: () => {}, home, fleet: fleet() });
  };
  const setState = (/** @type {object} */ s) =>
    writeFileSync(join(fixtureLoops, ".dispatch.json"), JSON.stringify(s));
  /** The reopen asks filed (the dispatcher's own; the home step's report aside). */
  const fileAsks = () =>
    existsSync(fixtureAsks)
      ? readdirSync(fixtureAsks)
          .filter((f) => f.endsWith(".json"))
          .map((f) => JSON.parse(readFileSync(join(fixtureAsks, f), "utf8")))
          .filter((a) => a.session === "dispatch")
      : [];
  /** The usage watch on, its reading normal, and NAME stalled on a limit that reset a minute ago. */
  const stalled = (/** @type {string} */ name) => {
    mkdirSync(usageDir(), { recursive: true });
    writeFileSync(
      join(usageDir(), "reader.json"),
      JSON.stringify({
        session: "reader",
        windows: {
          fiveHour: {
            percent: 10,
            at: new Date(T0 * 1000).toISOString(),
            resetsAt: new Date((T0 + 3600) * 1000).toISOString(),
          },
        },
      }),
    );
    writeFileSync(
      join(usageDir(), `${name}.json`),
      JSON.stringify({
        session: name,
        windows: {},
        stalled: {
          at: new Date((T0 - 7200) * 1000).toISOString(),
          error: "limited",
          resetsAt: new Date((T0 - 60) * 1000).toISOString(),
          pid: 999_999,
        },
      }),
    );
  };
  const USAGE_ON = { RISA_USAGE_WATCH: "" };
  const readState = () => JSON.parse(readFileSync(join(fixtureLoops, ".dispatch.json"), "utf8"));
  const markOf = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(join(usageDir(), `${name}.json`), "utf8")).stalled ?? null;
  /** prd-beta (unclaimed here) stalled first: its resume claim from an earlier tick, its mark still on. */
  const BETA_CLAIM = { at: (T0 - 600) * 1000, since: (T0 - 7200) * 1000, pid: 999_999, error: "limited" };
  const betaFirst = () => {
    deadRecord("prd-beta", { kind: "prd", topic: "beta" });
    stalled("prd-beta");
    setState({ resume: { claimed: { "prd-beta": BETA_CLAIM } } });
  };

  it("reopens a dead claimed lane on its worktree", async () => {
    deadRecord("prd-alpha", { kind: "prd", topic: "alpha" });
    const r = await tickOnce();
    expect(r.action).toBe("reopen");
    expect(r.laneCare).toBe(true);
    expect(openCalls()).toEqual([["alpha"]]);
    expect(JSON.parse(readFileSync(join(fixtureLoops, ".dispatch.json"), "utf8")).reopens).toEqual({
      "prd-alpha": 1,
    });
  });

  it("past the reopen limit, files the reopen ask", async () => {
    deadRecord("prd-alpha", { kind: "prd", topic: "alpha" });
    setState({ reopens: { "prd-alpha": 2 } });
    const r = await tickOnce();
    expect(r.action).toBe("ask");
    expect(r.laneCare).toBe(true);
    expect(r.lines.some((/** @type {string} */ l) => /filed ask a\d+/.test(l))).toBe(true);
    expect(fileAsks()).toEqual([expect.objectContaining({ topic: "alpha", session: "dispatch" })]);
    expect(openCalls().filter((c) => c[0] === "alpha")).toEqual([]);
  });

  it("resumes a claimed lane stopped on a usage limit after the reset", async () => {
    deadHeadless("prd-alpha", AT_HOME);
    stalled("prd-alpha");
    const r = await tickOnce(USAGE_ON);
    expect(r.action).toBe("resume");
    expect(r.laneCare).toBe(true);
    expect(wakes()).toEqual([wakeOf("prd-alpha")]);
    expect(openCalls()).toEqual([]);
  });

  it("resumes the claimed lane when an unclaimed session stalled first, leaving that one's mark and claim alone", async () => {
    betaFirst();
    deadHeadless("prd-alpha", AT_HOME);
    stalled("prd-alpha");
    const betaMark = markOf("prd-beta");
    const r = await tickOnce(USAGE_ON);
    expect(r.action).toBe("resume");
    expect(r.laneCare).toBe(true);
    expect(wakes()).toEqual([wakeOf("prd-alpha")]);
    expect(openCalls()).toEqual([]);
    expect(markOf("prd-beta")).toEqual(betaMark);
    expect(readState().resume.claimed["prd-beta"]).toEqual(BETA_CLAIM);
  });

  it("resumes a claimed planner (plan-<topic>) stopped on a usage limit", async () => {
    worktree("plan-delta", "plan/delta");
    betaFirst();
    deadHeadless("plan-delta", AT_HOME);
    stalled("plan-delta");
    const r = await tickOnce(USAGE_ON);
    expect(r.action).toBe("resume");
    expect(r.laneCare).toBe(true);
    expect(wakes()).toEqual([wakeOf("plan-delta")]);
    expect(openCalls()).toEqual([]);
    expect(readState().resume.claimed["prd-beta"]).toEqual(BETA_CLAIM);
  });

  it("at home, both stalled sessions resume one a tick as before", async () => {
    put(HOMES_FILE, `${JSON.stringify({ [PROJECT]: { machine: ME } }, null, 2)}\n`);
    try {
      deadHeadless("prd-alpha", AT_HOME);
      deadHeadless("prd-beta", AT_HOME);
      stalled("prd-alpha");
      stalled("prd-beta");
      const first = await tickOnce(USAGE_ON);
      expect(first.action).toBe("resume");
      // Both claimed; alpha woken (its claim done), beta waits its tick.
      expect(wakes()).toEqual([wakeOf("prd-alpha")]);
      expect(openCalls()).toEqual([]);
      expect(Object.keys(readState().resume.claimed)).toEqual(["prd-beta"]);
      const second = await tickOnce(USAGE_ON);
      expect(second.action).toBe("resume");
      expect(wakes()).toEqual([wakeOf("prd-alpha"), wakeOf("prd-beta")]);
      expect(openCalls()).toEqual([]);
    } finally {
      put(HOMES_FILE, `${JSON.stringify({ [PROJECT]: { machine: HOME } }, null, 2)}\n`);
    }
  });

  it("with RISA_FLEET_PLACEMENT=off, neither stalled session is resumed away from home", async () => {
    betaFirst();
    deadRecord("prd-alpha", { kind: "prd", topic: "alpha" });
    stalled("prd-alpha");
    const r = await tickOnce({ ...USAGE_ON, RISA_FLEET_PLACEMENT: "off" });
    expect(r.action).toBe("none");
    expect(r.laneCare).toBe(false);
    expect(openCalls()).toEqual([]);
  });

  it("a dead unclaimed session is not reopened", async () => {
    deadRecord("prd-beta", { kind: "prd", topic: "beta" });
    const r = await tickOnce();
    expect(r.action).toBe("none");
    expect(r.laneCare).toBe(false);
    expect(openCalls()).toEqual([]);
    expect(fileAsks()).toEqual([]);
  });

  it("an unclaimed session stopped on a usage limit is not resumed", async () => {
    deadRecord("prd-beta", { kind: "prd", topic: "beta" });
    stalled("prd-beta");
    const r = await tickOnce(USAGE_ON);
    expect(r.action).toBe("none");
    expect(r.laneCare).toBe(false);
    expect(openCalls()).toEqual([]);
  });

  it("a startable row starts nothing", async () => {
    setRows([
      { topic: "alpha", state: "running" },
      { topic: "beta", state: "running" },
      { topic: "gamma", state: "planned" },
    ]);
    const r = await tickOnce();
    expect(r.action).toBe("none");
    expect(r.laneCare).toBe(false);
    expect(calls("new")).toEqual([]);
    expect(openCalls()).toEqual([]);
  });

  it("with RISA_FLEET_PLACEMENT=off, a dead claimed lane is not reopened", async () => {
    deadRecord("prd-alpha", { kind: "prd", topic: "alpha" });
    const r = await tickOnce({ RISA_FLEET_PLACEMENT: "off" });
    expect(r.action).toBe("none");
    expect(r.laneCare).toBe(false);
    expect(openCalls()).toEqual([]);
  });
});
