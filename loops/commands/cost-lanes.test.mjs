// `risa cost --lanes` (RISA-5241) by path (cost-front.ts): what each lane built and its idle time,
// on a sample-project repo with one open lane (a worktree with an unlanded commit) and the file's
// own hub holding that lane's rows, dated back from now. Every topic, id and row is made up.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { loadConfig } from "../config/config.ts";
import { makeRepo, sampleData } from "../sample-project/repo.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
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
    putCostRows(
      config.name,
      "orchard",
      [0, 2, 4].map((m, i) => ({
        id: `l${i}`,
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
      // The landed item has no topic in this backlog: its own line.
      expect(body.total.items).toBe(1);
      expect(body.lanes.find((/** @type {any} */ l) => l.lane === "").items).toHaveLength(1);
      // A span that ends before the lane's work: the open lane is idle all of it.
      const short = JSON.parse(run("--lanes", "--hours", "1", "--json").stdout);
      const again = short.lanes.find((/** @type {any} */ l) => l.lane === "orchard");
      expect(again).toMatchObject({ workedMs: 0, idleMs: 60 * MIN });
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
