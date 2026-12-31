// `risa cost --lanes` (RISA-5241) by path (cost-front.ts): what each lane built and its idle time,
// on a sample-project repo with two open lanes (one with an unlanded commit, each worktree
// dated back) and the file's own hub holding their rows, dated back from now; and a hotfix's
// transcript no sweep has put there. Every topic, id and row is made up.
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { loadConfig } from "../config/config.ts";
import { makeRepo, sampleData } from "../sample-project/repo.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { projectFolder } from "../test-support/transcripts.ts";
import { putCostRows } from "../usage/hub-cost.ts";

const HERE = new URL(".", import.meta.url).pathname;
const MIN = 60e3;

describe("risa cost --lanes", () => {
  const root = tempDir("cost-lanes-");
  const main = join(root, "main.repo");
  /** @type {NodeJS.ProcessEnv} */
  let env;
  let dropHub = async () => {};
  afterAll(() => dropHub());
  afterAll(() => removeTemp(root));
  const run = (/** @type {string[]} */ ...args) =>
    runGroup(process.execPath, [join(HERE, "cost-front.ts"), "report", ...args], {
      encoding: "utf8",
      env,
      cwd: main,
    });

  beforeAll(async () => {
    const hub = await freshHub(root);
    dropHub = hub.drop;
    const items = (/** @type {string} */ name) => `# ${name}\n\n## Items\n`;
    makeRepo(main, {
      files: { ...sampleData(), "work/backlog.md": items("Backlog"), "work/archive.md": items("Archive") },
    });
    env = {
      ...process.env,
      RISA_MAIN: main,
      RISA_CONFIG: join(main, "risa.json"),
      RISA_CLAUDE_PROJECTS: join(root, "projects"),
      RISA_HUB_URL: hub.url,
      RISA_RUN_LOG: join(root, "run-log.jsonl"),
      HOME: root,
    };
    mkdirSync(join(root, "projects"), { recursive: true });
    const { config } = loadConfig({ path: env.RISA_CONFIG });
    const git = (/** @type {string[]} */ ...args) =>
      runGroup("git", ["-C", main, ...args], { stdio: "ignore" });
    // An item landed on the trunk just now, and an open lane with one commit not landed.
    git("commit", "-q", "--allow-empty", "-m", `fix(orchard): the gate (${config.backlog.idPrefix}-7)`);
    const branch = `${config.branches.prefixes.prd}orchard`;
    git("worktree", "add", "-q", "-b", branch, join(main, ".loops", "orchard"));
    runGroup(
      "git",
      ["-C", join(main, ".loops", "orchard"), "commit", "-q", "--allow-empty", "-m", "fix(orchard): wip"],
      { stdio: "ignore" },
    );
    // The lane worked four minutes, three hours ago.
    const t0 = Date.now() - 180 * MIN;
    const dated = (/** @type {string} */ worktree, /** @type {number} */ ms) =>
      utimesSync(join(worktree, ".git"), new Date(ms), new Date(ms));
    dated(join(main, ".loops", "orchard"), t0);
    const worked = (/** @type {string} */ topic) =>
      putCostRows(
        config.name,
        topic,
        [0, 2, 4].map((m, i) => ({
          id: `${topic}-${i}`,
          line: "builder",
          model: "claude-opus-5-5",
          input: 1,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          at: new Date(t0 + m * MIN).toISOString(),
        })),
        { env },
      );
    worked("orchard");
    // Another open lane worked then too, in a worktree made two hours before.
    const meadow = join(main, ".loops", "meadow");
    git("worktree", "add", "-q", "-b", `${config.branches.prefixes.prd}meadow`, meadow);
    dated(meadow, t0 - 120 * MIN);
    worked("meadow");
    // A hotfix, closed since, whose transcript only the run log names.
    const folder = join(root, "projects", projectFolder(main));
    const transcript = join(folder, "h1.jsonl");
    mkdirSync(folder, { recursive: true });
    const reply = (/** @type {number} */ m) =>
      JSON.stringify({
        type: "assistant",
        timestamp: new Date(t0 + m * MIN).toISOString(),
        message: {
          id: `h1-${m}`,
          model: "claude-opus-5-5",
          role: "assistant",
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      });
    writeFileSync(transcript, `${reply(0)}\n${reply(3)}\n`);
    const tag = { kind: "session-claude", sessionKind: "hotfix", name: "hotfix-gate", id: "h1", transcript };
    writeFileSync(
      join(root, "run-log.jsonl"),
      `${JSON.stringify({ time: new Date(t0).toISOString(), ...tag })}\n`,
    );
  });

  it(
    "names the open lane's unlanded commit, its working time and its idle time to now",
    () => {
      const r = run("--lanes", "--hours", "6", "--json");
      expect(r).toMatchObject({ status: 0, stderr: "" });
      const body = JSON.parse(r.stdout);
      const lane = body.lanes.find((/** @type {any} */ l) => l.lane === "orchard");
      expect(lane).toMatchObject({ open: true, unlanded: 1, workedMs: 4 * MIN });
      // Idle from its last message, 176 minutes ago, to now.
      expect(lane.idleMs).toBeGreaterThanOrEqual(175 * MIN);
      expect(lane.idleMs).toBeLessThan(200 * MIN);
      // The landed item has no topic in this backlog: it is the lane's that landed it in its name (RISA-5931).
      expect(body.total.items).toBe(1);
      expect(lane.items).toHaveLength(1);
      expect(lane.landings).toHaveLength(1);
      // A span that ends before the lane's work: the open lane is idle all of it.
      const short = JSON.parse(run("--lanes", "--hours", "1", "--json").stdout);
      const again = short.lanes.find((/** @type {any} */ l) => l.lane === "orchard");
      expect(again).toMatchObject({ workedMs: 0, idleMs: 60 * MIN });
    },
    scaledWait(60_000),
  );

  it(
    "starts an open lane at its worktree's making, and counts a hotfix no sweep has put on the hub (RISA-5286)",
    () => {
      const body = JSON.parse(run("--lanes", "--hours", "6", "--json").stdout);
      const lane = (/** @type {string} */ name) => body.lanes.find((/** @type {any} */ l) => l.lane === name);
      // Made five hours ago, though it first worked three hours ago.
      expect(lane("meadow")).toMatchObject({ open: true, workedMs: 4 * MIN });
      expect(lane("meadow").spanMs).toBeGreaterThanOrEqual(299 * MIN);
      expect(lane("meadow").spanMs).toBeLessThan(320 * MIN);
      expect(lane("hotfix-gate")).toMatchObject({ open: false, workedMs: 3 * MIN, idleMs: 0 });
    },
    scaledWait(60_000),
  );

  it(
    "prints a header and a line per lane, and refuses a range or a topic",
    () => {
      const r = run("--lanes");
      expect(r.status).toBe(0);
      expect(r.stdout.split("\n").filter((l) => l.includes("orchard"))).toHaveLength(1);
      expect(run("--lanes", "--since", "2026-11-20").status).toBe(2);
      expect(run("--lanes", "orchard").status).toBe(2);
      expect(run("--hours", "3").status).toBe(2);
      expect(run("--lanes", "--hours", "0").status).toBe(2);
    },
    scaledWait(60_000),
  );

  it(
    "fails with git's line when a count can't be read, never a zero",
    () => {
      const { config } = loadConfig({ path: join(main, "risa.json") });
      const git = (/** @type {string[]} */ ...args) =>
        runGroup("git", ["-C", main, ...args], { stdio: "ignore" });
      const { trunk } = config.branches;
      git("branch", "-m", trunk, "moved");
      onTestFinished(() => void git("branch", "-m", "moved", trunk));
      const r = run("--lanes", "--json");
      expect(r).toMatchObject({ status: 1, stdout: "" });
      expect(r.stderr).toContain("cost: git rev-list failed");
    },
    scaledWait(60_000),
  );
});
