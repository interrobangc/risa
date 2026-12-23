// Churn beside spend in `risa cost --items` (RISA-1897): the report CLI over a hub's rows (freshHub: the test Postgres, else a `pglite:` folder) in the sample project's temp repo, its
// run and check logs temp fixture files (RISA_RUN_LOG, RISA_CHECK_LOG). All data made up.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { putCostRows } from "../usage/door.ts";
import { makeRepo, sampleData } from "../sample-project/repo.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const OPUS = "claude-opus-5-5";
const row = (topic, model, input, at = "2026-12-02T10:00:00.000Z") => ({
  model,
  input,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  topic,
  at,
});

describe("risa cost report --items with churn", () => {
  const root = tempDir("cost-churn-");
  const main = join(root, "main.repo");
  const projects = join(root, "projects");
  let dropHub = async () => {};
  const runLog = join(root, "run-log.jsonl");
  const checkLog = join(root, "check-times.log");
  const env = {
    ...process.env,
    RISA_MAIN: main,
    RISA_CONFIG: join(main, "risa.json"),
    RISA_CLAUDE_PROJECTS: projects,
    RISA_HUB_URL: "",
    RISA_RUN_LOG: runLog,
    RISA_CHECK_LOG: checkLog,
    HOME: root,
  };
  const run = (/** @type {string[]} */ args, e = env) =>
    spawnSync(process.execPath, [join(HERE, "cost-front.ts"), "report", "--items", ...args], {
      encoding: "utf8",
      env: e,
      cwd: main,
    });

  beforeAll(async () => {
    const items = (/** @type {string} */ name) => `# ${name}\n\n## Items\n`;
    makeRepo(main, {
      files: { ...sampleData(), "work/backlog.md": items("Backlog"), "work/archive.md": items("Archive") },
    });
    mkdirSync(projects, { recursive: true });
    const hub = await freshHub(join(root, "hub"));
    dropHub = hub.drop;
    env.RISA_HUB_URL = hub.url;
    const project = loadConfig({ path: env.RISA_CONFIG }).config.name;
    putCostRows(project, "alpha", [{ id: "a1", line: "orchestration", ...row("alpha", OPUS, 10) }], { env });
    // A check log line: start, worktree, branch, mode, reason, seconds, load start, load end,
    // exit, files run, files all, load waited, failed step, failed files, flaky, breach, verdict,
    // steps; the branch is the sample project's slice prefix (part/).
    const check = ["2026-12-02T09:00:00Z", "wt", "part/alpha/1", "quick", "r", "60", "1", "1", "1"];
    writeFileSync(checkLog, `${[...check, "", "", "", "", "", "", "", "", ""].join("\t")}\n`);
    const ev = (/** @type {object} */ e) => JSON.stringify({ time: "2026-12-02T11:00:00Z", ...e });
    writeFileSync(
      runLog,
      `${[
        ev({ kind: "land-end", topic: "alpha", exit: 1, reruns: 2 }),
        ev({ kind: "ci-verdict", topic: "gamma", verdict: "red", reran: true }),
      ].join("\n")}\n`,
    );
  });
  afterAll(() => removeTemp(root));
  afterAll(() => dropHub());

  it(
    "prints the topic lines after the existing ones, and --json carries byTopic beside its keys",
    () => {
      const r = run([]);
      expect(r).toMatchObject({ status: 0, stderr: "" });
      const lines = r.stdout.trim().split("\n");
      const at = lines.indexOf("by topic");
      expect(at).toBeGreaterThan(lines.findIndex((l) => l.startsWith("total: ")));
      expect(lines.slice(at + 1)).toEqual([
        expect.stringMatching(
          /^alpha: 0\.00M weighted; checks 1 \(test 1,.*landings 1, refused 1, flake reruns 2;/,
        ),
        expect.stringMatching(/^gamma: 0\.00M weighted;.*CI runs 1, red 1, reruns 1$/),
      ]);
      const j = run(["--json"]);
      expect(j.status).toBe(0);
      const body = JSON.parse(j.stdout);
      expect(Object.keys(body).sort()).toEqual([
        "byTopic",
        "days",
        "notImported",
        "review",
        "total",
        "unpriced",
      ]);
      expect(body.byTopic.alpha.landings).toEqual({ runs: 1, refused: 1, flakeReruns: 2 });
      expect(body.byTopic.alpha.weighted).toBeGreaterThan(0);
      expect(body.byTopic.gamma.ci).toEqual({ runs: 1, red: 1, reruns: 1 });
    },
    scaledWait(60_000),
  );

  it(
    "missing log files give no error and no churn",
    () => {
      const gone = { ...env, RISA_RUN_LOG: join(root, "none.jsonl"), RISA_CHECK_LOG: join(root, "none.log") };
      const r = run(["--json"], gone);
      expect(r).toMatchObject({ status: 0, stderr: "" });
      expect(Object.keys(JSON.parse(r.stdout).byTopic)).toEqual(["alpha"]);
    },
    scaledWait(60_000),
  );
});
