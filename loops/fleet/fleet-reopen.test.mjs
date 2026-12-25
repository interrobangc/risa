// A machine tends its own lanes whoever leads the project (fleet-reconciler, RISA-1333): the reopen, the ask
// and the resume through the tick in this process, on the dispatch fixture, with a temp bare repo standing in
// for the inbox store. Another machine (mac-b) leads; the claims file holds this machine's (mac-a) running
// claims on alpha and delta. With this machine's work switch off, only a claimed lane's resume is left. All
// projects, machines, topics and sessions are fictional; nothing touches a real store or a real Claude.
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
import { ledBy, leadDoor } from "../test-support/test-lead.ts";
import * as door from "./door.ts";

describe("the tick on a machine that isn't the lead", () => {
  useDispatchRepo();

  const ME = "mac-a";
  const LEAD = "mac-b";
  const PROJECT = "fixture";
  const root = realpathSync(tempDir("fleet-reopen-"));
  const remote = join(root, "store.git");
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

  /** Fleet's door on the temp store, another machine leading the project. */
  const home = /** @type {any} */ (
    leadDoor(
      {
        ...door,
        targetOf: (/** @type {any} */ _c, /** @type {NodeJS.ProcessEnv} */ env) => ({
          store: storeFor(remote, { env }),
          project: PROJECT,
        }),
        inboxKeeper: () => null,
      },
      { [PROJECT]: ledBy(LEAD) },
      ME,
    )
  );
  /**
   * A stand-in fleet module: the temp store as the target, no digest, and the real claims read after a fetch
   * (each case reads through a new clone; on git the claims read is the last fetched copy).
   */
  const fleet = () => ({
    targetOf: home.targetOf,
    claimsNow: (/** @type {Parameters<typeof claimsNow>[0]} */ o) => {
      o.store.read(CLAIMS_FILE);
      return claimsNow(o);
    },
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
  /** The reopen asks filed (the dispatcher's own). */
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
  /** This machine's work switch off for the fixture project: a machine config naming it. */
  const workOff = () => {
    const file = join(root, "machine-off.json");
    writeFileSync(file, JSON.stringify({ repos: [{ path: fixtureMain, work: false }] }));
    return { RISA_MACHINE_CONFIG: file, RISA_WORK_SELF: "" };
  };

  it("reopens a dead lane on its worktree", async () => {
    deadRecord("prd-alpha", { kind: "prd", topic: "alpha" });
    const r = await tickOnce();
    expect(r.action).toBe("reopen");
    expect(openCalls()).toEqual([["alpha"]]);
    expect(readState().reopens).toEqual({ "prd-alpha": 1 });
  });

  it("past the reopen limit, files the reopen ask", async () => {
    deadRecord("prd-alpha", { kind: "prd", topic: "alpha" });
    setState({ reopens: { "prd-alpha": 2 } });
    const r = await tickOnce();
    expect(r.action).toBe("ask");
    expect(r.lines.some((/** @type {string} */ l) => /filed ask a\d+/.test(l))).toBe(true);
    expect(fileAsks()).toEqual([expect.objectContaining({ topic: "alpha", session: "dispatch" })]);
    expect(openCalls().filter((c) => c[0] === "alpha")).toEqual([]);
  });

  it("resumes a lane stopped on a usage limit after the reset", async () => {
    deadHeadless("prd-alpha", AT_HOME);
    stalled("prd-alpha");
    const r = await tickOnce(USAGE_ON);
    expect(r.action).toBe("resume");
    expect(wakes()).toEqual([wakeOf("prd-alpha")]);
    expect(openCalls()).toEqual([]);
  });

  it("resumes a planner (plan-<topic>) stopped on a usage limit", async () => {
    worktree("plan-delta", "plan/delta");
    deadHeadless("plan-delta", AT_HOME);
    stalled("plan-delta");
    const r = await tickOnce(USAGE_ON);
    expect(r.action).toBe("resume");
    expect(wakes()).toEqual([wakeOf("plan-delta")]);
    expect(openCalls()).toEqual([]);
  });

  it("resumes every stalled session of its own, claimed or not, one a tick", async () => {
    deadHeadless("prd-alpha", AT_HOME);
    deadHeadless("prd-beta", AT_HOME);
    stalled("prd-alpha");
    stalled("prd-beta");
    const first = await tickOnce(USAGE_ON);
    expect(first.action).toBe("resume");
    expect(wakes()).toEqual([wakeOf("prd-alpha")]);
    expect(Object.keys(readState().resume.claimed)).toEqual(["prd-beta"]);
    const second = await tickOnce(USAGE_ON);
    expect(second.action).toBe("resume");
    expect(wakes()).toEqual([wakeOf("prd-alpha"), wakeOf("prd-beta")]);
    expect(openCalls()).toEqual([]);
  });

  it("with its work switch off, still resumes a claimed lane stopped on a usage limit", async () => {
    deadHeadless("prd-alpha", AT_HOME);
    stalled("prd-alpha");
    const r = await tickOnce({ ...USAGE_ON, ...workOff() });
    expect(r.action).toBe("resume");
    expect(r.laneCare).toBe(true);
    expect(wakes()).toEqual([wakeOf("prd-alpha")]);
  });

  it("with its work switch off, resumes no session it holds no claim on, and starts nothing", async () => {
    deadHeadless("prd-beta", AT_HOME);
    stalled("prd-beta");
    setRows([
      { topic: "alpha", state: "running" },
      { topic: "beta", state: "running" },
      { topic: "gamma", state: "planned" },
    ]);
    const r = await tickOnce({ ...USAGE_ON, ...workOff() });
    expect(r.action).toBe("none");
    expect(r.laneCare).toBe(false);
    expect(wakes()).toEqual([]);
    expect(calls("new")).toEqual([]);
    expect(openCalls()).toEqual([]);
  });
});
