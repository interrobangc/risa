// The dispatcher's starts and resumes judged by the CLI they run on: Codex's drain for a kind
// on Codex (a resume: a record on Codex), Claude's otherwise;
// and drainOf's Codex branch, read from fictional readings.
// Every account, reading and role is made up.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { adapterFor } from "../providers/door.ts";
import { pick } from "../scheduling/pick.ts";
import { drainOf } from "./drain-reading.ts";
import { resumeDecision } from "./resume-decision.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const MIN = 60_000;
const normal = { state: "normal", why: "under the line" };
const limited = { state: "limited", why: "weekly 97%" };
const planned = { topic: "t", flags: [], after: [], hot: [], state: "planned", waiting: 1 };

const startOf = (extra) => pick({ now: NOW, rows: [planned], ...extra });

describe("the pick's drain hold by CLI", () => {
  it("starts on Codex's normal drain when Claude is limited and orchestrators run on Codex", () => {
    const p = startOf({ drain: limited, ownDrains: { codex: normal }, ownKinds: { prd: "codex" } });
    expect(p.action).toBe("start");
  });
  it("holds on Claude's drain when orchestrators run on Claude", () => {
    const p = startOf({ drain: limited, ownDrains: { codex: normal }, ownKinds: {} });
    expect(p.action).not.toBe("start");
    expect(p.why).toContain("usage is limited");
  });
  it("holds on Codex's limit, naming Codex's usage, with Claude normal", () => {
    const p = startOf({ drain: normal, ownDrains: { codex: limited }, ownKinds: { prd: "codex" } });
    expect(p.action).not.toBe("start");
    expect(JSON.stringify(p)).toContain("Codex usage is limited");
  });
  it("judges a topic whose setting names its model by that program, and one opened again by its record's (RISA-5425)", () => {
    const codex = { ownDrains: { codex: normal }, ownTopics: { "prd-t": "codex" } };
    const login = { prd: "logged out" };
    expect(startOf({ drain: limited, loginHeld: login, ownKinds: {}, ...codex }).action).toBe("start");
    // Whatever its name: `constructor` is every object's.
    const odd = {
      rows: [{ ...planned, topic: "constructor" }],
      loginHeld: login,
      ownKinds: {},
      ownTopics: {},
    };
    expect(startOf({ drain: normal, ...odd }).why).toContain("logged out");
    const back = { ownDrains: { codex: normal }, ownKinds: { prd: "codex" }, ownTopics: { "prd-t": null } };
    expect(startOf({ drain: limited, ...back }).why).toContain("usage is limited");
    const dead = (/** @type {string | null} */ own) =>
      startOf({
        ...{ drain: limited, ownKinds: {}, ...codex },
        rows: [{ ...planned, state: "running" }],
        worktrees: [{ name: "t", branch: "prd/t" }],
        sessions: [{ name: "prd-t", live: false, managed: true, own }],
      }).action;
    expect([dead("codex"), dead(null)]).toEqual(["reopen", "none"]);
  });
  it("judges a plan by the planner's CLI apart from the orchestrator's", () => {
    const draft = { ...planned, state: "draft", waiting: 0 };
    const p = pick({
      now: NOW,
      rows: [draft],
      drain: normal,
      ownDrains: { codex: limited },
      ownKinds: { prd: "codex" },
    });
    expect(p.action).toBe("plan");
  });
  it("judges one urgent item's start by the orchestrators' CLI, as any topic's (RISA-6003)", () => {
    const urgent = { ...planned, topic: "fixes-urgent", flags: ["standing"], waitingIds: ["RISA-9"] };
    const on = { rows: [urgent], ownKinds: { prd: "codex" } };
    expect(startOf({ ...on, drain: limited, ownDrains: { codex: normal } }).action).toBe("start");
    expect(startOf({ ...on, drain: normal, ownDrains: { codex: limited } }).action).toBe("none");
  });
  it("picks as today with no Codex roles", () => {
    expect(startOf({ drain: normal }).action).toBe("start");
    expect(startOf({ drain: limited }).action).not.toBe("start");
  });
});

describe("the resume's drain by CLI", () => {
  const worktrees = [{ name: "a", branch: "prd/a" }];
  const decide = ({ cli, kind, moved, ...over }) =>
    resumeDecision({
      marks: [
        {
          session: "prd-a",
          stalled: {
            at: new Date(NOW - 120 * MIN).toISOString(),
            error: "limited",
            resetsAt: new Date(NOW - MIN).toISOString(),
            pid: 99_999_999,
          },
        },
      ],
      sessions: [
        {
          name: "prd-a",
          live: false,
          managed: true,
          pid: 99_999_999,
          started: new Date(NOW - 180 * MIN).toISOString(),
          ...(cli ? { cli } : {}),
          ...(kind ? { kind } : {}),
          ...(moved ? { moved } : {}),
        },
      ],
      worktrees,
      rows: [],
      now: NOW,
      ...over,
    });
  it("resumes a Codex orchestrator when Codex is normal though Claude is limited", () => {
    const d = decide({ cli: "codex", drain: limited, ownDrains: { codex: normal } });
    expect(d.claim.map((c) => c.session)).toEqual(["prd-a"]);
  });
  it("leaves a Codex orchestrator while Codex is limited", () => {
    const d = decide({ cli: "codex", drain: normal, ownDrains: { codex: limited } });
    expect(d.claim).toEqual([]);
  });
  it("takes a session whose role moved before the old program's reset, by the new one's drain (RISA-4383)", () => {
    const stalled = { at: new Date(NOW - MIN).toISOString(), error: "rate_limit", pid: 99_999_999 };
    const marks = [
      { session: "prd-a", stalled: { ...stalled, resetsAt: new Date(NOW + 60 * MIN).toISOString() } },
    ];
    const ownDrains = { codex: limited };
    expect(decide({ marks, cli: "codex", drain: normal, ownDrains: { codex: normal } }).claim).toEqual([]);
    const moved = decide({ marks, moved: true, drain: normal, ownDrains });
    expect(moved.claim.map((c) => c.session)).toEqual(["prd-a"]);
    expect(moved.acts).toMatchObject([{ type: "open", why: expect.stringContaining("another program") }]);
    expect(decide({ marks, moved: true, cli: "codex", drain: normal, ownDrains }).claim).toEqual([]);
  });
  it("judges by the record's CLI, not the machine config's kinds", () => {
    // A record with no cli started on Claude: Claude's limit holds it whatever Codex reads.
    expect(decide({ drain: limited, ownDrains: { codex: normal } }).claim).toEqual([]);
  });
  it("judges a Claude orchestrator by Claude's drain", () => {
    const d = decide({ cli: "claude", drain: limited, ownDrains: { codex: normal } });
    expect(d.claim).toEqual([]);
  });
  it("judges a session of a kind the repo pins an account for by that account (RISA-5403)", () => {
    const claims = (/** @type {any} */ over) => decide({ kind: "prd", ...over }).claim.map((c) => c.session);
    expect(claims({ drain: limited, pinDrains: { prd: normal } })).toEqual(["prd-a"]);
    expect(claims({ drain: normal, pinDrains: { prd: limited } })).toEqual([]);
    expect(claims({ drain: normal, pinDrains: { plan: limited } })).toEqual(["prd-a"]);
  });
  it("resumes as today with no Codex roles", () => {
    expect(decide({ drain: normal }).claim.map((c) => c.session)).toEqual(["prd-a"]);
  });
});

describe("drainOf on Codex", () => {
  const temps = [];
  afterAll(() => temps.forEach(removeTemp));
  const ENV = {
    HOME: "/x/fictional-home",
    CODEX_HOME: "/x/fictional-codex",
    RISA_USAGE_WATCH: "",
    RISA_USAGE_DRAIN: "",
    RISA_USAGE_STOP: "",
  };
  const now = Date.now();
  const reading = (session, account, percent) => ({
    session,
    pid: 1,
    ...(account ? { account } : {}),
    windows: {
      fiveHour: {
        percent,
        at: new Date(now - MIN).toISOString(),
        resetsAt: new Date(now + 60 * MIN).toISOString(),
      },
    },
  });
  /** drainOf's state for CLI, with Claude's reading at CLAUDE percent and Codex's at CODEX. */
  const stateOf = (cli, claude, codex) => {
    const dir = tempDir("drain-of-codex-");
    temps.push(dir);
    writeFileSync(join(dir, "c.json"), JSON.stringify(reading("c", null, claude)));
    writeFileSync(
      join(dir, "x.json"),
      JSON.stringify(reading("x", adapterFor("codex").account.key(ENV), codex)),
    );
    const p = { usage: dir, allow: join(dir, "allow") };
    const g = { facts: { now }, records: [] };
    return drainOf(p, g, ENV, null, true, cli).state;
  };
  it("judges Codex's readings alone for codex, and Claude's for the default", () => {
    expect(stateOf("codex", 10, 99)).not.toBe("normal");
    expect(stateOf("codex", 99, 10)).toBe("normal");
    expect(stateOf("claude", 99, 10)).not.toBe("normal");
    expect(stateOf("claude", 10, 99)).toBe("normal");
  });
});
