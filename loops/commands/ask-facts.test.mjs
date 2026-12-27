// The facts gathered for attention (ask-facts.ts), from what is on disk: session records live, ended
// and headless, a wait under a session's process, and no backlog.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, afterEach, vi } from "vitest";
import { factsPaths } from "../sessions/facts-paths.ts";
import { tidyFacts } from "../landing/tidy-facts.ts";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import {
  gatherFacts,
  askerHeadless,
  askersBeside,
  askerLabel,
  goBetweenAttending,
  pushLabel,
  relayFacts,
  sessionsBeside,
  whoIsLiveIn,
  windowsOf,
} from "./ask-facts.ts";

/** @type {string} */ let main;
/** @type {string} */ let asks;
beforeEach(() => {
  main = realpathSync(testTempDir("ask-facts-"));
  asks = join(main, ".loops", ".asks");
  mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
  const record = (/** @type {string} */ name, /** @type {any} */ fields) =>
    writeFileSync(join(main, ".loops", ".sessions", `${name}.json`), JSON.stringify(fields));
  // Live by this test's own pid, started when it did.
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  record("prd-oven", { kind: "prd", topic: "oven", pid: process.pid, started });
  record("plan-gone", { kind: "plan", topic: "gone", pid: 999_999, started });
  record("dispatch-flour", { kind: "dispatch", headless: true, pid: 999_999, started, ended: started });
});

describe("the session facts", () => {
  it("tell a live, an ended and a headless session, or only the named ones", () => {
    const byName = Object.fromEntries(sessionsBeside(asks).seats.map((s) => [s.name, s]));
    expect(byName["prd-oven"]).toEqual({
      name: "prd-oven",
      kind: "prd",
      topic: "oven",
      live: true,
      headless: false,
      pid: process.pid,
      started: expect.any(String),
    });
    expect(byName["plan-gone"]).toMatchObject({ live: false, headless: false });
    expect(byName["dispatch-flour"]).toMatchObject({ live: false, headless: true });
    expect(sessionsBeside(asks, ["plan-gone"]).seats.map((s) => s.name)).toEqual(["plan-gone"]);
  });

  it("are the askers' alone for a ranking, one with no session or no session's name left out (RISA-5323)", () => {
    const ask = (/** @type {string | null} */ session) => /** @type {any} */ ({ session });
    const facts = askersBeside(asks, ["prd-oven", null, "../x", "prd-oven", "prd-elsewhere"].map(ask));
    expect(facts.seats.map((s) => [s.name, s.live])).toEqual([["prd-oven", true]]);
  });

  it("are none without a sessions folder, and no rows without a backlog", async () => {
    const facts = await gatherFacts(join(main, "elsewhere", ".loops", ".asks"));
    expect(facts.sessions).toEqual([]);
    expect(facts.rows).toEqual([]);
    expect(facts.waitedOn?.("prd-oven", "a1")).toBe(false);
  });

  it("see a wait on an ask under the session's process, and on no other ask", async () => {
    const child = spawnGroup(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000); console.log(1)", "ask", "--wait", "a1"],
      {
        stdio: ["ignore", "pipe", "ignore"],
        limit: 30,
      },
    );
    await new Promise((resolve) => child.stdout?.once("data", resolve));
    const { waitedOn } = await gatherFacts(asks);
    expect(waitedOn?.("prd-oven", "a1")).toBe(true);
    expect(waitedOn?.("prd-oven", "a2")).toBe(false);
    expect(waitedOn?.("plan-gone", "a1")).toBe(false);
  });
});

describe("the tidy's facts", () => {
  it("name no topic where the backlog can't be read, and place no commit outside a repo", async () => {
    const config = {
      branches: { trunk: "main", prefixes: { prd: "prd/" } },
      backlog: { file: "none.json" },
    };
    const { doneTopics, settledTopics, landed } = await tidyFacts(main, { config });
    expect([...doneTopics, ...settledTopics]).toEqual([]);
    expect(landed("c0ffee1")).toBe(false);
  });
});

describe("factsPaths", () => {
  it("finds the folders from the asks folder", () => {
    expect(factsPaths(asks, {})).toEqual({
      sessionsDir: join(main, ".loops", ".sessions"),
      heartbeatDir: join(main, ".loops", ".heartbeat"),
      main,
    });
    expect(factsPaths(asks, { RISA_SESSIONS_DIR: "/s/.sessions" })).toMatchObject({
      sessionsDir: "/s/.sessions",
      heartbeatDir: "/s/.heartbeat",
    });
  });
});

describe("who takes an ask before the user", () => {
  const folder = () => join(main, ".loops", ".sessions");
  const none = { goBetween: false, tender: false, coordinator: false };
  /** A session live by this test's own pid, of the kind of its name. */
  const live = (/** @type {string} */ name) =>
    writeFileSync(
      join(folder(), `${name}.json`),
      JSON.stringify({
        kind: name,
        pid: process.pid,
        started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      }),
    );
  /** The go-between's own heartbeat, running COMMAND in the background. */
  const beat = (/** @type {string} */ command, extra = {}) => {
    const dir = join(main, ".loops", ".heartbeat", "backlog");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "main.json"),
      JSON.stringify({ pid: process.pid, background: { b1: { command } }, promptAt: PROMPT, ...extra }),
    );
  };
  const PROMPT = "2026-12-20T09:00:00.000Z";

  it("is each one with a live record, and nobody in a folder that can't be read", () => {
    expect(whoIsLiveIn(asks)).toEqual(none);
    live("tender");
    expect(whoIsLiveIn(asks)).toEqual({ ...none, tender: true });
    live("coordinator");
    live("backlog");
    expect(whoIsLiveIn(asks)).toEqual({ goBetween: true, tender: true, coordinator: true });
    expect(whoIsLiveIn(join(main, "elsewhere", ".loops", ".asks"))).toEqual(none);
  });

  it("a go-between attends while it watches the asks, or with no heartbeat of its own to say", () => {
    expect(goBetweenAttending(asks)).toBe(false);
    live("backlog");
    expect(goBetweenAttending(asks)).toBe(true);
    beat("sleep 60");
    expect(goBetweenAttending(asks)).toBe(false);
    beat("risa asks --watch");
    expect(goBetweenAttending(asks)).toBe(true);
    beat("risa wait any");
    expect(goBetweenAttending(asks)).toBe(true);
    // An earlier process's heartbeat says nothing of this one.
    beat("sleep 60", { pid: 999_999 });
    expect(goBetweenAttending(asks)).toBe(true);
  });

  it("the relay's facts name the three, and the user's last prompt to a live go-between", async () => {
    beat("risa wait any");
    expect(await relayFacts(asks)).toMatchObject({ live: none, promptAt: null });
    live("backlog");
    expect(await relayFacts(asks)).toMatchObject({ live: { ...none, goBetween: true }, promptAt: PROMPT });
    // Typed while the backlog's rows are read: the prompt is read after them.
    const typed = "2026-12-20T09:05:00.000Z";
    const reading = relayFacts(asks);
    beat("risa wait any", { promptAt: typed });
    expect((await reading).promptAt).toBe(typed);
  });
});

describe("the asker", () => {
  beforeEach(() => vi.stubEnv("RISA_SESSION_NAME", ""));
  afterEach(() => vi.unstubAllEnvs());

  it("is headless by its record; one with none, or no name, is not", () => {
    expect(askerHeadless(asks, "dispatch-flour")).toBe(true);
    expect(askerHeadless(asks, "prd-oven")).toBe(false);
    expect(askerHeadless(asks, "prd-unknown")).toBe(false);
    expect(askerHeadless(asks, null)).toBe(false);
    vi.stubEnv("RISA_SESSION_NAME", "dispatch-flour");
    expect(askerHeadless(asks, "prd-oven")).toBe(true);
  });

  it("has no label without a session, or as the dispatcher's own", () => {
    expect(pushLabel("prd-oven")).toBe("");
    vi.stubEnv("RISA_SESSION_NAME", "dispatch");
    expect(pushLabel("prd-oven")).toBe("");
    expect(askerLabel(asks, null)).toBe("");
    expect(askerLabel(asks, "dispatch")).toBe("");
  });

  it("the windows are the environment's minutes, else the rule's", () => {
    vi.stubEnv("RISA_TENDER_MIN", "2.5");
    vi.stubEnv("RISA_COORDINATOR_MIN", "soon");
    vi.stubEnv("RISA_ASK_RELAY_MIN", "");
    expect(windowsOf()).toEqual({ relayMin: 10, tenderMin: 2.5, coordinatorMin: 15 });
  });
});
