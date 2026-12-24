// The watch's command (watch-front.ts) on a throwaway .loops: no real worktree, session, ask or log. What it
// decides is build's (build/watch-*.test.mjs).
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readMarks, writeMark } from "../build/watch-state.ts";
import { gitInit, withOldGit } from "../test-support/git-init.mjs";
import { tempDir } from "../test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const M = 60_000;
const at = (min) => new Date(Date.parse("2026-11-24T12:00:00Z") - min * M).toISOString();

describe("the command", () => {
  let root, loops, sessions, watchDir, sleeper;
  const env = () => ({
    ...process.env,
    RISA_SESSIONS_DIR: sessions,
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_WATCH_DIR: watchDir,
    RISA_LEASE_ROOT: join(root, "lease"),
    RISA_BROWSER_LEASES: "",
    RISA_RUN_LOG: join(root, "none.jsonl"),
    RISA_CHECK_LOG: join(root, "none.log"),
    RISA_WATCH_POLL: "1",
    RISA_WATCH_WAKE: "off",
  });
  const watchWith = (extra, ...args) =>
    spawnSync("node", [join(HERE, "watch-front.ts"), "topic", ...args], {
      encoding: "utf8",
      env: { ...env(), ...extra },
    });
  const watch = (...args) => watchWith({}, ...args);
  // A slice's checkout at DIR: on its slice branch, one empty commit.
  const sliceRepo = (dir) => {
    gitInit(["-q", "-b", "slice/topic/4", dir]);
    spawnSync("git", [
      "-C",
      dir,
      "-c",
      "user.email=loop@example.test",
      "-c",
      "user.name=Fixture",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "chore: start",
    ]);
  };
  const beat = (lastMin) => {
    const t = new Date(Date.now() - lastMin * M).toISOString();
    const dir = join(loops, ".heartbeat", "prd-topic");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "agent1.json.tmp"),
      JSON.stringify({
        pid: sleeper.pid,
        agent: "agent1",
        worktree: "topic-4",
        firstAt: t,
        lastStart: t,
        lastEnd: t,
        running: {},
      }),
    );
    spawnSync("mv", [join(dir, "agent1.json.tmp"), join(dir, "agent1.json")]);
  };

  beforeAll(() => {
    root = realpathSync(tempDir("watch-"));
    loops = join(root, "main", ".loops");
    sessions = join(loops, ".sessions");
    watchDir = join(root, "watch");
    mkdirSync(sessions, { recursive: true });
    sliceRepo(join(loops, "topic-4"));
    // A live session the heartbeat belongs to: a process of our own, recorded as started now.
    sleeper = spawn("sleep", ["120"], { stdio: "ignore" });
    writeFileSync(
      join(sessions, "prd-topic.json"),
      JSON.stringify({ pid: sleeper.pid, kind: "prd", topic: "topic", started: new Date().toISOString() }),
    );
  });
  afterAll(() => {
    sleeper?.kill();
    rmSync(root, { recursive: true, force: true });
  });

  it("the slice fixture stops at a failed git init, before any later git command", () => {
    const dir = join(root, "old-git");
    const { error, calls } = withOldGit(() => sliceRepo(dir));
    expect(error?.message).toMatch(/^git init -q -b slice\/topic\/4 .* failed \(exit 129\)/);
    expect(calls).toEqual([`init -q -b slice/topic/4 ${dir}`]);
  });

  it("marks survive a new process; a bad mark is refused", () => {
    expect(watch("--mark", "4", "left", "--until", "+30m").status).toBe(0);
    expect(watch("--mark", "topic-4", "asked", "--ask", "a7").status).toBe(0);
    const marks = readMarks(watchDir, "topic");
    expect(marks[4].map((m) => m.mark)).toEqual(["left", "asked"]);
    expect(Date.parse(marks[4][0].until)).toBeGreaterThan(Date.now() + 29 * M);
    expect(marks[4][1].ask).toBe("a7");
    expect(watch("--mark", "4", "forgot").status).toBe(2);
    expect(watch("--mark", "x", "nudged").status).toBe(2);
    writeMark(watchDir, "fresh", { slice: "2", mark: "nudged", at: at(1) });
    expect(readMarks(watchDir, "fresh")).toEqual({ 2: [{ slice: "2", mark: "nudged", at: at(1) }] });
    rmSync(join(watchDir, "topic"), { recursive: true, force: true });
  });

  it("refuses a second restart mark of a slice", () => {
    expect(watch("--mark", "4", "restarted").status).toBe(0);
    const again = watch("--mark", "4", "restarted");
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/restarted once already.*second restart is refused/);
    expect(readMarks(watchDir, "topic")[4].map((m) => m.mark)).toEqual(["restarted"]);
    rmSync(join(watchDir, "topic"), { recursive: true, force: true });
  });

  it("reports a state it can't write on stderr and still prints JSON", () => {
    mkdirSync(join(watchDir, "topic", "state.json"), { recursive: true });
    const r = watch("--json");
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/^watch: writing the state: /m);
    expect(JSON.parse(r.stdout).topic).toBe("topic");
    rmSync(join(watchDir, "topic"), { recursive: true, force: true });
  });

  // The plan's rows come from planning's one reader (RISA-4925): the builder's wave and the merge
  // were read as the state, and an added column moved it.
  it.each([
    [
      "a builder's table",
      "Part",
      "| Part | Title | Wave | State | Merge |",
      "| 4 | Crust | 2 | handed off | |",
    ],
    ["no wave column", "Slice", "| Slice | State | Merge |", "| 4 | handed off | abc |"],
    [
      "a column added before State",
      "Slice",
      "| Slice | Item | Wave | State |",
      "| 4: Crust | X-1 | 2 | handed off |",
    ],
  ])("reads a worker's state from the plan: %s", (_, unit, head, row) => {
    beat(30);
    const plans = join(loops, "topic", "plans");
    mkdirSync(plans, { recursive: true });
    writeFileSync(
      join(plans, "topic-plan.md"),
      `# Plan\n\n## Status\n\n${head}\n${head.replace(/[^|]+/g, " - ")}\n${row}\n\n## ${unit} 4: Crust\n`,
    );
    const r = JSON.parse(watch("--json").stdout);
    expect(r.workers).toEqual([
      expect.objectContaining({ action: "none", reason: expect.stringMatching(/_Status_: handed off$/) }),
    ]);
    rmSync(plans, { recursive: true, force: true });
    rmSync(join(watchDir, "topic"), { recursive: true, force: true });
  });

  it("reads the plan in the folder the config's paths.plans names", () => {
    beat(30);
    const folder = join(loops, "topic/work/plans");
    const config = join(root, "elsewhere.json");
    const own = JSON.parse(readFileSync(String(process.env.RISA_CONFIG), "utf8"));
    writeFileSync(config, JSON.stringify({ ...own, paths: { ...own.paths, plans: "work/plans" } }));
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "topic-plan.md"),
      "# Plan\n\n## Status\n\n| Slice | State |\n| - | - |\n| 4 | handed off |\n\n## Slice 4: Crust\n",
    );
    const r = JSON.parse(watchWith({ RISA_CONFIG: config }, "--json").stdout);
    expect(r.workers[0].reason).toMatch(/_Status_: handed off$/);
    rmSync(join(loops, "topic"), { recursive: true, force: true });
    rmSync(join(watchDir, "topic"), { recursive: true, force: true });
  });

  it("--wait times out with nothing to act on, then exits with the action on a stall", () => {
    beat(1);
    const calm = watch("--wait", "--timeout", "2");
    expect(calm.status).toBe(75);
    beat(30);
    const stall = watch("--wait", "--json", "--timeout", "30");
    expect(stall.status).toBe(0);
    const r = JSON.parse(stall.stdout);
    expect(r.workers).toEqual([
      expect.objectContaining({ name: "topic-4", state: "quiet", action: "nudge" }),
    ]);
    const state = JSON.parse(readFileSync(join(watchDir, "topic", "state.json"), "utf8"));
    expect(state.actions[4].action).toBe("nudge");
    expect(watch("--mark", "4", "nudged").status).toBe(0);
    expect(watch().stdout).toMatch(
      /^topic-4 +quiet +none +no tool call for 30m; nudged \d+s ago, no reply yet$/m,
    );
  });
});
