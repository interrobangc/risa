// Slice worktrees and agent jobs judged by their CLI (codex-adapter-later-2 slice 8): the
// drain check's `--cli` and commands/new.sh's slice start passing its role's CLI to it; the
// job tick holding an agent job by its role's CLI's drain, and saying so when that CLI can't
// be known; the pick judging a lone urgent item's hotfix (a Claude session) by Claude's drain
// with orchestrators on Codex. Every account, reading and role is made up.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { codexAccount } from "../cost/usage.ts";
import { agentOnCodex } from "./job-agent.ts";
import { tickActions } from "./job-tick.ts";
import { pick } from "./dispatch-pick.ts";
import { URGENT_TOPIC } from "./urgent-hotfix.ts";
import { git, makeRepo, newShEnv, runNewSh } from "../test-support/new-sh-fixture.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const CORE = new URL("./drain-core.ts", import.meta.url).pathname;
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const temps = [];
afterAll(() => temps.forEach(removeTemp));

const ENV = { CODEX_HOME: "/x/fictional-codex" };
const reading = (session, account, percent) => ({
  session,
  pid: 1,
  ...(account ? { account } : {}),
  windows: {
    fiveHour: { percent, at: iso(Date.now() - MIN), resetsAt: iso(Date.now() + 60 * MIN) },
  },
});

/** The check's exit status with Claude readings at CLAUDE percent and Codex's at CODEX (none when null). */
const check = (cliArgs, claude, codex) => {
  const dir = tempDir("drain-cli-");
  temps.push(dir);
  if (claude !== null) writeFileSync(join(dir, "c.json"), JSON.stringify(reading("c", null, claude)));
  if (codex !== null)
    writeFileSync(join(dir, "x.json"), JSON.stringify(reading("x", codexAccount(ENV), codex)));
  const r = runGroup("node", [CORE, "check", ...cliArgs], {
    encoding: "utf8",
    env: {
      ...process.env,
      ...ENV,
      RISA_USAGE_DIR: dir,
      RISA_USAGE_WATCH: "",
      RISA_USAGE_DRAIN: "",
      RISA_USAGE_STOP: "",
    },
  });
  return { status: r.status, out: r.stdout };
};

describe("drain-core check --cli", () => {
  it("judges Codex's readings for codex and Claude's for the default, each apart", () => {
    const codexHigh = check(["--cli", "codex"], 10, 99);
    expect(codexHigh.status).toBe(3);
    expect(codexHigh.out).toMatch(/Codex/);
    expect(check([], 10, 99).status).toBe(0);
    expect(check([], 99, 10).status).toBe(3);
    expect(check(["--cli", "codex"], 99, 10).status).toBe(0);
  });

  it("passes with no Codex reading", () => {
    expect(check(["--cli", "codex"], 99, null).status).toBe(0);
  });
});

describe("the job tick's agent holds", () => {
  const agent = (role) => ({ id: "j", kind: "agent", state: "waiting", role, rearm: true });
  const dir = tempDir("drain-cli-machine-");
  temps.push(dir);
  const machine = join(dir, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [], agents: { review: { cli: "codex", model: "gpt-x" } } }));
  const env = { RISA_MACHINE_CONFIG: machine };
  const rearms = (role, drain, codexDrain) =>
    tickActions([agent(role)], {
      now: Date.now(),
      alive: () => false,
      groupAlive: () => false,
      drain,
      codexDrain,
      onCodex: (r) => agentOnCodex(r, env, () => {}),
    }).some((a) => a.type === "rearm");

  it("holds a Codex-role job on Codex's drain and starts it when only Claude's is limited", () => {
    expect(rearms("review", "normal", "limited")).toBe(false);
    expect(rearms("review", "limited", "normal")).toBe(true);
  });

  it("holds a Claude-role job on Claude's drain as today", () => {
    expect(rearms("skeptic", "limited", "normal")).toBe(false);
    expect(rearms("skeptic", "normal", "limited")).toBe(true);
  });
});

describe("the job tick's agent CLI when the machine config can't load", () => {
  it("says why, then judges the job by Claude's drain", () => {
    const dir = tempDir("drain-cli-bad-");
    temps.push(dir);
    const machine = join(dir, "machine.json");
    writeFileSync(machine, "{ not json");
    const told = [];
    const job = { id: "j", kind: "agent", state: "waiting", role: "review", rearm: true };
    expect(agentOnCodex(job, { RISA_MACHINE_CONFIG: machine }, (why) => told.push(why))).toBe(false);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/machine config/);
  });
});

describe("the pick's urgent hotfix with orchestrators on Codex", () => {
  const facts = (drain, codexDrain) => ({
    now: Date.now(),
    rows: [{ topic: URGENT_TOPIC, flags: ["standing"], after: [], hot: [], state: "planned", waiting: 1 }],
    urgentItems: [{ id: "RISA-5", status: "triaged" }],
    drain,
    codexDrain,
    codexKinds: ["prd"],
  });
  const normal = { state: "normal", why: "under the line" };
  const limited = { state: "limited", why: "weekly 97%" };

  it("holds the hotfix on Claude's limit, Codex's normal", () => {
    expect(pick(facts(limited, normal)).action).not.toBe("hotfix");
  });
  it("opens the hotfix on Claude's normal drain, Codex's limited", () => {
    expect(pick(facts(normal, limited)).action).toBe("hotfix");
  });
});

describe("commands/new.sh slice judged by the slice role's CLI", () => {
  const PLAN = "# Plan: T\n\n## Slice 1: First\n\nStack: no · Reads: none · Tests: unit\n";
  const root = realpathSync(tempDir("drain-cli-new-"));
  temps.push(root);
  const main = join(root, "repo");
  const env = newShEnv(root, { TRUNK: "dev", ...ENV });
  env.RISA_CONFIG = makeRepo(main, { tool: true, files: { "plans/t-plan.md": PLAN } });
  git(main, "branch", "prd/t");
  const usage = env.RISA_USAGE_DIR;
  mkdirSync(usage, { recursive: true });
  // Codex past the stop line, Claude under the drain line.
  writeFileSync(join(usage, "c.json"), JSON.stringify(reading("c", null, 10)));
  writeFileSync(join(usage, "x.json"), JSON.stringify(reading("x", codexAccount(ENV), 99)));
  const machineAt = (name, text) => {
    const path = join(root, name);
    writeFileSync(path, text);
    return path;
  };

  it("refuses a Codex slice on Codex's usage, naming it", () => {
    const machine = machineAt(
      "codex.json",
      JSON.stringify({ repos: [], agents: { slice: { cli: "codex", model: "gpt-x" } } }),
    );
    const r = runNewSh(main, { ...env, RISA_MACHINE_CONFIG: machine }, ["slice", "t", "1"]);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/refused: slice t-1: Codex usage is/);
  });

  it("refuses a slice whose machine config can't load, naming it, never judged by Claude's usage", () => {
    const machine = machineAt("bad.json", "{ not json");
    const r = runNewSh(main, { ...env, RISA_MACHINE_CONFIG: machine }, ["slice", "t", "1"]);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toMatch(/machine config: .*bad\.json/);
    expect(git(main, "branch", "--list", "slice/t/1")).toBe("");
  });

  it("starts a Claude slice with Codex past its stop line", () => {
    const machine = machineAt("none.json", JSON.stringify({ repos: [] }));
    const r = runNewSh(main, { ...env, RISA_MACHINE_CONFIG: machine }, ["slice", "t", "1"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toMatch(/refused/);
  });
});
