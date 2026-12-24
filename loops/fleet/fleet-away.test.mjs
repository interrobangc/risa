// Care away from home (fleet-placement-2, US 3): a lane this machine holds a running claim
// for is rotated here though the project's home is another machine's. The gate as unit
// cases (rotationGate, contextDecision, stuckDecision, landIdleDecide), and the tick's
// context step in this process through the dispatch fixture, with the real home.ts on a
// temp bare repo standing in for the inbox store: its homes file names another machine
// (mac-b) as the home, its claims file this machine's (mac-a) running claim. All projects,
// machines, topics and sessions are fictional; nothing touches a real store or a real Claude.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { contextDecision, rotationGate } from "../dispatch/dispatch-context.ts";
import {
  env as fixtureEnv,
  loops as fixtureLoops,
  main as fixtureMain,
  scripts,
  sessions as fixtureSessions,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";
import { stuckDecision } from "../dispatch/dispatch-stuck.ts";
import { CLAIMS_FILE, claimTopic, parseClaims, renderClaims } from "../scheduling/claim-rules.ts";
import { claimsNow } from "../scheduling/claims.ts";
import { HOMES_FILE, homeTick } from "./home.ts";
import { landIdleDecide } from "../dispatch/land-idle.ts";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";

const AWAY = "fixture's home is mac-b, not mac-a";
const INBOX_AWAY = "the inbox home is mac-b";
const GATES = { project: AWAY, inbox: INBOX_AWAY, lanes: ["alpha"] };

describe("rotationGate with lanes", () => {
  it("lets a claimed topic's session through and still gates another topic's and the inbox's", () => {
    expect(rotationGate("prd", GATES, "alpha")).toBeNull();
    expect(rotationGate("prd", GATES, "beta")).toBe(AWAY);
    expect(rotationGate("prd", GATES)).toBe(AWAY);
    expect(rotationGate("backlog", GATES, "backlog")).toBe(AWAY);
    expect(rotationGate("inbox", GATES, "alpha")).toBe(INBOX_AWAY);
    // No lanes: as before.
    expect(rotationGate("prd", { project: AWAY }, "alpha")).toBe(AWAY);
  });
});

describe("the steps' decisions act on a claimed lane and gate the rest", () => {
  const NOW = Date.parse("2026-11-29T12:00:00Z");
  const ago = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();

  it("contextDecision rotates the claimed lane's session past its limit and gates the other's", () => {
    const sess = (/** @type {string} */ topic, /** @type {number} */ pid) => ({
      name: `prd-${topic}`,
      pid,
      kind: "prd",
      topic,
      managed: true,
      live: true,
    });
    const actions = contextDecision({
      sessions: [sess("alpha", 100), sess("beta", 200)],
      sizes: { "prd-alpha": { pid: 100, size: 240_000 }, "prd-beta": { pid: 200, size: 240_000 } },
      entries: { "prd-alpha": { pid: 100, answer: "rotate" }, "prd-beta": { pid: 200, answer: "rotate" } },
      limit: 225_000,
      waitMs: 15 * 60_000,
      now: NOW,
      gates: GATES,
    });
    expect(actions).toEqual([
      { type: "rotate", session: "prd-alpha", pid: 100, topic: "alpha" },
      { type: "gated", session: "prd-beta", why: AWAY },
    ]);
  });

  it("stuckDecision rotates the claimed lane's stuck session and gates the other's", () => {
    const sess = (/** @type {string} */ topic, /** @type {number} */ pid) => ({
      name: `prd-${topic}`,
      pid,
      kind: "prd",
      topic,
      managed: true,
      auto: true,
      live: true,
      notifiedAt: NOW - 11 * 60_000,
    });
    const beat = (/** @type {string} */ session, /** @type {number} */ pid) => ({
      session,
      pid,
      agent: null,
      lastStart: ago(13),
      lastEnd: ago(12.5),
      stoppedAt: ago(12),
      running: {},
    });
    const entry = (/** @type {number} */ pid) => ({
      pid,
      since: NOW - 11 * 60_000,
      askId: "a1",
      answer: /** @type {const} */ ("rotate"),
    });
    const actions = stuckDecision({
      sessions: [sess("alpha", 100), sess("beta", 200)],
      heartbeats: [beat("prd-alpha", 100), beat("prd-beta", 200)],
      entries: { "prd-alpha": entry(100), "prd-beta": entry(200) },
      limitMs: 30 * 60_000,
      notifiedMs: 10 * 60_000,
      now: NOW,
      gates: GATES,
    }).filter((a) => a.type === "rotate" || a.type === "gated");
    expect(actions).toEqual([
      { type: "rotate", session: "prd-alpha", pid: 100, topic: "alpha" },
      { type: "gated", session: "prd-beta", why: AWAY },
    ]);
  });

  it("landIdleDecide rotates the claimed lane idle since its landing and gates the other", () => {
    const LANDED = ago(30);
    const topic = (/** @type {string} */ name) => ({
      topic: name,
      flags: ["standing"],
      session: {
        name: `prd-${name}`,
        started: ago(120),
        managed: true,
        live: true,
        heartbeats: [{ running: {}, firstAt: ago(119), lastEnd: ago(21) }],
      },
      landedAt: LANDED,
      rotatedAt: null,
      slices: 0,
      question: false,
      standingWhy: "no waiting items",
    });
    const nudged = { landedAt: LANDED, nudgedAt: NOW - 600_000 };
    const r = landIdleDecide(
      { topics: [topic("alpha"), topic("beta")], idleMin: 10, gates: GATES },
      { alpha: nudged, beta: nudged },
      NOW,
    );
    expect(r.actions.map((a) => [a.type, a.topic])).toEqual([
      ["rotate", "alpha"],
      ["gated", "beta"],
    ]);
    expect(r.actions[1].why).toBe(AWAY);
  });
});

describe("the tick away from home", () => {
  useDispatchRepo();

  const ME = "mac-a";
  const HOME = "mac-b";
  const PROJECT = "fixture";
  const root = realpathSync(tempDir("fleet-away-"));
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
  /** @type {import("node:child_process").ChildProcess[]} */
  const procs = [];
  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;
  /** @type {NodeJS.ProcessEnv} */
  let tickEnv;

  /** The store's FILE as TEXT, written from a writer clone of its own. */
  const put = (/** @type {string} */ file, /** @type {string} */ text) =>
    storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "writer") } }).write(
      file,
      () => text,
      `edit ${file}`,
      {
        log: () => {},
      },
    );

  beforeAll(() => {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  });
  afterAll(() => {
    for (const c of procs) c.kill("SIGKILL");
    removeTemp(root);
  });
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
    put(HOMES_FILE, `${JSON.stringify({ [PROJECT]: { machine: HOME } }, null, 2)}\n`);
    const at = "2026-11-29T11:00:00.000Z";
    put(
      CLAIMS_FILE,
      renderClaims(
        claimTopic(parseClaims(null), { project: PROJECT, topic: "alpha", machine: ME, at }).claims,
      ),
    );
    // Two live managed orchestrators past the hard limit, each answered "rotate".
    const context = {};
    for (const topic of ["alpha", "beta"]) {
      const child = spawn("bash", ["-c", "while :; do sleep 1; done"], { detached: true, stdio: "ignore" });
      procs.push(child);
      const name = `prd-${topic}`;
      mkdirSync(fixtureSessions, { recursive: true });
      writeFileSync(
        join(fixtureSessions, `${name}.json`),
        JSON.stringify({
          pid: child.pid,
          kind: "prd",
          topic,
          managed: true,
          started: new Date().toISOString(),
        }),
      );
      mkdirSync(join(fixtureLoops, ".context"), { recursive: true });
      writeFileSync(
        join(fixtureLoops, ".context", `${name}.json`),
        JSON.stringify({ pid: child.pid, size: 240_000 }),
      );
      context[name] = { pid: child.pid, answer: "rotate" };
    }
    writeFileSync(join(fixtureLoops, ".dispatch.json"), JSON.stringify({ context }));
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
  /** A stand-in fleet module: the temp store as the target, the real claims read, no digest written. */
  const fleet = () => ({
    targetOf: (/** @type {any} */ _c, /** @type {NodeJS.ProcessEnv} */ env) => ({
      store: storeFor(remote, { env }),
      project: PROJECT,
    }),
    claimsNow,
    charterOf: () => null,
    digestOf: (/** @type {any} */ i) => i,
    digestStep: (/** @type {any} */ o) => ({ lines: [], state: o.state ?? {} }),
  });
  /** One dry-run tick in this process; its context lines. */
  const contextLines = async (/** @type {NodeJS.ProcessEnv} */ extra = {}) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const env = { ...tickEnv, ...extra };
    const r = tick(pathsOf(fixtureMain, env), { env, say: () => {}, dryRun: true, home, fleet: fleet() });
    return r.lines.filter((/** @type {string} */ l) => l.startsWith("context:"));
  };

  it("rotates the claimed lane past its context line and reports the unclaimed one isn't rotated here", async () => {
    expect(await contextLines()).toEqual([
      "context: would rotate prd-alpha",
      `context: prd-beta isn't rotated here: ${PROJECT}'s home is ${HOME}, not ${ME} (pnpm prd home take ${PROJECT} moves it here)`,
    ]);
  });

  it("with RISA_FLEET_PLACEMENT=off, both are gated", async () => {
    const lines = await contextLines({ RISA_FLEET_PLACEMENT: "off" });
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => /isn't rotated here: fixture's home is mac-b/.test(l))).toBe(true);
  });

  it("with a homes file that can't be read, both are gated", async () => {
    put(HOMES_FILE, "{ half");
    const lines = await contextLines();
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.includes("isn't rotated here"))).toBe(true);
    expect(lines.some((l) => l.includes("would rotate"))).toBe(false);
  });
});
