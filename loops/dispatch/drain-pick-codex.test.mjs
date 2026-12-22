// The dispatcher's starts and resumes judged by the CLI they run on: Codex's drain for a kind
// on Codex (a resume: a record on Codex), Claude's otherwise; the job tick's --codex-drain
// parsed through to its re-arms; and drainOf's Codex branch, read from fictional readings.
// Every account, reading and role is made up.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { codexAccount } from "../cost/usage.ts";
import { pick } from "./dispatch-pick.ts";
import { drainOf } from "./drain.ts";
import { JobRefusal, writeRecord } from "../jobs/door.ts";
import { tick } from "./job-tick.ts";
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
    const p = startOf({ drain: limited, codexDrain: normal, codexKinds: ["prd"] });
    expect(p.action).toBe("start");
  });
  it("holds on Claude's drain when orchestrators run on Claude", () => {
    const p = startOf({ drain: limited, codexDrain: normal, codexKinds: [] });
    expect(p.action).not.toBe("start");
    expect(p.why).toContain("usage is limited");
  });
  it("holds on Codex's limit, naming Codex's usage, with Claude normal", () => {
    const p = startOf({ drain: normal, codexDrain: limited, codexKinds: ["prd"] });
    expect(p.action).not.toBe("start");
    expect(JSON.stringify(p)).toContain("Codex usage is limited");
  });
  it("judges a plan by the planner's CLI apart from the orchestrator's", () => {
    const draft = { ...planned, state: "draft", waiting: 0 };
    const p = pick({
      now: NOW,
      rows: [draft],
      drain: normal,
      codexDrain: limited,
      codexKinds: ["prd"],
    });
    expect(p.action).toBe("plan");
  });
  // A lone urgent item's start is a hotfix, an interactive role on Claude: Claude's drain.
  const urgent = { ...planned, topic: "fixes-urgent", flags: ["standing"], waitingIds: ["RISA-9"] };
  const hotfixOf = (extra) => pick({ now: NOW, rows: [urgent], ...extra });
  it("holds a lone urgent item's hotfix on Claude's limit, though orchestrators run on Codex", () => {
    const p = hotfixOf({ drain: limited, codexDrain: normal, codexKinds: ["prd"] });
    expect(p.action).toBe("none");
    expect(p.why).toContain("usage is limited");
    expect(p.why).not.toContain("Codex");
  });
  it("opens a lone urgent item's hotfix on Claude's normal drain, though Codex is limited", () => {
    expect(hotfixOf({ drain: normal, codexDrain: limited, codexKinds: ["prd"] }).action).toBe("hotfix");
  });
  it("picks as today with no Codex roles", () => {
    expect(startOf({ drain: normal }).action).toBe("start");
    expect(startOf({ drain: limited }).action).not.toBe("start");
  });
});

describe("the resume's drain by CLI", () => {
  const worktrees = [{ name: "a", branch: "prd/a" }];
  const decide = ({ cli, ...over }) =>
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
        },
      ],
      worktrees,
      rows: [],
      now: NOW,
      ...over,
    });
  it("resumes a Codex orchestrator when Codex is normal though Claude is limited", () => {
    const d = decide({ cli: "codex", drain: limited, codexDrain: normal });
    expect(d.claim.map((c) => c.session)).toEqual(["prd-a"]);
  });
  it("leaves a Codex orchestrator while Codex is limited", () => {
    const d = decide({ cli: "codex", drain: normal, codexDrain: limited });
    expect(d.claim).toEqual([]);
  });
  it("judges by the record's CLI, not the machine config's kinds", () => {
    // A record with no cli started on Claude: Claude's limit holds it whatever Codex reads.
    expect(decide({ drain: limited, codexDrain: normal }).claim).toEqual([]);
  });
  it("judges a Claude orchestrator by Claude's drain", () => {
    const d = decide({ cli: "claude", drain: limited, codexDrain: normal });
    expect(d.claim).toEqual([]);
  });
  it("resumes as today with no Codex roles", () => {
    expect(decide({ drain: normal }).claim.map((c) => c.session)).toEqual(["prd-a"]);
  });
});

describe("the job tick's --codex-drain, parsed end to end", () => {
  const temps = [];
  afterAll(() => temps.forEach(removeTemp));
  /** Tick's dry-run text over one waiting agent job whose role runs on Codex, given ARGS. */
  const tickWith = (args) => {
    const root = tempDir("tick-codex-drain-");
    temps.push(root);
    const machine = join(root, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({ repos: [], agents: { review: { cli: "codex", model: "gpt-x" } } }),
    );
    const env = { RISA_JOBS_DIR: join(root, "jobs"), RISA_MACHINE_CONFIG: machine, RISA_SIGNAL: "off" };
    writeRecord(env.RISA_JOBS_DIR, { id: "j", kind: "agent", state: "waiting", role: "review", rearm: true });
    let text = "";
    tick(["--dry-run", ...args], env, root, (s) => (text += s), {
      alive: () => false,
      groupAlive: () => false,
      bootAt: 0,
    });
    return text;
  };
  it("holds a Codex-role job on --codex-drain's limit, and re-arms it under Claude's", () => {
    expect(tickWith(["--drain", "normal", "--codex-drain", "limited"])).not.toContain("would re-arm j");
    expect(tickWith(["--codex-drain", "normal", "--drain", "limited"])).toContain("would re-arm j");
  });
  it("refuses an unknown or valueless option", () => {
    expect(() => tickWith(["--codex-drain"])).toThrow(JobRefusal);
    expect(() => tickWith(["--codex", "limited"])).toThrow(JobRefusal);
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
    writeFileSync(join(dir, "x.json"), JSON.stringify(reading("x", codexAccount(ENV), codex)));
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
