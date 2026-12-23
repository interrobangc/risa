// The facts gathered for attention (ask-facts.ts), from what is on disk: session records live, ended
// and headless, a wait under a session's process, and no backlog.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { factsPaths } from "../sessions/facts-paths.ts";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { gatherFacts, gatherSessions, tidyFacts, waitsUnder } from "./ask-facts.ts";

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
    const byName = Object.fromEntries(gatherSessions(asks).map((s) => [s.name, s]));
    expect(byName["prd-oven"]).toEqual({
      name: "prd-oven",
      kind: "prd",
      topic: "oven",
      live: true,
      headless: false,
      pid: process.pid,
    });
    expect(byName["plan-gone"]).toMatchObject({ live: false, headless: false });
    expect(byName["dispatch-flour"]).toMatchObject({ live: false, headless: true });
    expect(gatherSessions(asks, ["plan-gone"]).map((s) => s.name)).toEqual(["plan-gone"]);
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

describe("waitsUnder", () => {
  const table = new Map([
    [100, { ppid: 1, args: "claude" }],
    [200, { ppid: 100, args: "/bin/zsh -c risa ask --wait a1" }],
    [201, { ppid: 200, args: "node /x/loops/ask.mjs ask --wait a1" }],
    [300, { ppid: 1, args: "node ask.mjs ask --wait a2" }],
  ]);

  it("finds a wait below the process at any depth, never the process's own or another's", () => {
    expect(waitsUnder(100, table, "a1")).toBe(true);
    expect(waitsUnder(200, table, "a1")).toBe(true);
    expect(waitsUnder(201, table, "a1")).toBe(false);
    expect(waitsUnder(100, table, "a2")).toBe(false);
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
