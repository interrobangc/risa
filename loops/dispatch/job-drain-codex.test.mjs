// Slice worktrees and agent jobs judged by their CLI (codex-adapter-later-2 slice 8): the
// drain check's `--cli`, and the job tick holding an agent job by its role's CLI's drain.
// Every account, reading and role is made up.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { codexAccount } from "../cost/usage.ts";
import { agentOnCodex } from "./job-agent.ts";
import { tickActions } from "./job-tick.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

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
  const r = spawnSync("node", [CORE, "check", ...cliArgs], {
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
      onCodex: (r) => agentOnCodex(r, env),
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
