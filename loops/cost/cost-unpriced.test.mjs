// `risa cost` fails loudly on a model id the price table lacks (RISA-1899): unpricedModels,
// and the report CLI over the rows of a hub (freshHub: a test Postgres database, else a
// `pglite:` folder) in the sample project's temp repo
// (RISA_CONFIG, RISA_MAIN, an empty projects folder, HOME the temp root). Every row here
// is made up.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { putCostRows } from "./hub-cost.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { makeRepo, sampleData } from "../sample-project/repo.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { unpricedModels } from "../usage/door.ts";
import { scaledWait } from "../test-support/test-limits.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const UNPRICED = "unpriced model ids: claude-zephyr-9 (add them to loops/usage/token-price.ts)";

const row = (/** @type {string} */ id, /** @type {string} */ model, input = 10) => ({
  id,
  model,
  input,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  line: "orchestration",
  at: "2026-11-20T10:00:00.000Z",
});

describe("unpricedModels", () => {
  it("names an unknown id, prices a dated id by prefix, ignores a zero-token <synthetic>", () => {
    expect(
      unpricedModels([
        row("a", "claude-zephyr-9"),
        row("b", "claude-opus-4-5-20251101"),
        row("c", "<synthetic>", 0),
        row("d", "claude-aardvark-1"),
        row("e", "claude-zephyr-9"),
      ]),
    ).toEqual(["claude-aardvark-1", "claude-zephyr-9"]);
  });

  it("names a model with tokens of any kind, not only input", () => {
    expect(unpricedModels([{ ...row("a", "claude-zephyr-9", 0), cacheRead: 5 }])).toEqual([
      "claude-zephyr-9",
    ]);
  });
});

describe("risa cost report on an unpriced model", () => {
  const root = tempDir("cost-unpriced-");
  const main = join(root, "main.repo");
  const projects = join(root, "projects");
  let dropHub = async () => {};
  const env = {
    ...process.env,
    RISA_MAIN: main,
    RISA_CONFIG: join(main, "risa.json"),
    RISA_CLAUDE_PROJECTS: projects,
    RISA_HUB_URL: "",
    HOME: root,
  };
  const run = (/** @type {string[]} */ args) =>
    spawnSync(process.execPath, [join(HERE, "cost.ts"), "report", ...args], {
      encoding: "utf8",
      env,
      cwd: main,
    });

  beforeAll(async () => {
    const items = (/** @type {string} */ name) => `# ${name}\n\n## Items\n`;
    makeRepo(main, {
      files: { ...sampleData(), "work/backlog.md": items("Backlog"), "work/archive.md": items("Archive") },
    });
    mkdirSync(projects, { recursive: true });
    ({ url: env.RISA_HUB_URL, drop: dropHub } = await freshHub(join(root, "hub")));
    const project = loadConfig({ path: env.RISA_CONFIG }).config.name;
    putCostRows(project, "priced", [row("p1", "claude-opus-5-5")], { env });
    putCostRows(project, "mixed", [row("m1", "claude-opus-5-5"), row("m2", "claude-zephyr-9")], { env });
  });
  afterAll(() => dropHub());
  afterAll(() => removeTemp(root));

  it(
    "prints the report, then the unpriced line on stderr, and exits 1",
    () => {
      for (const args of [["mixed"], ["mixed", "--ci"], ["mixed", "--by-day"], ["--day", "2026-11-20"], []]) {
        const r = run(args);
        expect(r.stdout).toContain("mixed");
        expect(r.stderr).toBe(`cost: ${UNPRICED}\n`);
        expect(r.status).toBe(1);
      }
    },
    scaledWait(60_000),
  );

  it(
    "the same report over priced rows only exits 0, with no stderr",
    () => {
      for (const args of [["priced"], ["priced", "--by-day"], ["priced", "--json"]]) {
        const r = run(args);
        expect(r.stdout).toContain("priced");
        expect(r).toMatchObject({ status: 0, stderr: "" });
      }
    },
    scaledWait(60_000),
  );

  it(
    "--json prints its JSON whole, then fails alike",
    () => {
      const r = run(["mixed", "--json"]);
      expect(JSON.parse(r.stdout).topic).toBe("mixed");
      expect(r.stderr).toBe(`cost: ${UNPRICED}\n`);
      expect(r.status).toBe(1);
    },
    scaledWait(60_000),
  );

  it(
    "--items keeps its unpriced (raw tokens) line and fails alike",
    () => {
      const r = run(["--items"]);
      expect(r.stdout).toContain("unpriced (raw tokens): claude-zephyr-9");
      expect(r.stderr).toBe(`cost: ${UNPRICED}\n`);
      expect(r.status).toBe(1);
      const j = run(["--items", "--json"]);
      expect(JSON.parse(j.stdout).unpriced).toEqual(["claude-zephyr-9"]);
      expect(j.status).toBe(1);
    },
    scaledWait(60_000),
  );
});
