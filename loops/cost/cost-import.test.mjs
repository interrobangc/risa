// cost.ts's dated transcript rows and `report import` (cost-measure slice 2): the parser
// keeps each message's time and 1-hour cache write, and the import puts the ledger files'
// rows on the file's hub (freshHub: a test Postgres database, else a `pglite:` folder), dated from the transcripts
// still on disk, leaving the files as they were; a dead port stands in for a down hub.
// Projects, topics, transcripts and ledgers are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attribute, mergeRows } from "./cost.ts";
import { projectFolder } from "../test-support/transcripts.ts";
import { parseTranscript } from "./transcript-fixture.ts";
import { costRows } from "../usage/door.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const OPUS = "claude-opus-5-5";
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";

/** An assistant line of message ID at time AT, its cache write split 5-minute/1-hour. */
const reply = (/** @type {string} */ id, /** @type {string} */ at, w5 = 4, w1 = 6) =>
  JSON.stringify({
    type: "assistant",
    timestamp: at,
    message: {
      id,
      model: OPUS,
      role: "assistant",
      usage: {
        input_tokens: 1,
        output_tokens: 2,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: w5 + w1,
        cache_creation: { ephemeral_5m_input_tokens: w5, ephemeral_1h_input_tokens: w1 },
      },
    },
  });
const user = (/** @type {string} */ text, /** @type {string} */ branch) =>
  JSON.stringify({ type: "user", gitBranch: branch, message: { role: "user", content: text } });

/** A ledger row as `rm` kept it before rows had a time. */
const ledgerRow = (/** @type {string} */ id, line = "orchestration") => ({
  id,
  model: OPUS,
  input: 1,
  output: 2,
  cacheRead: 3,
  cacheWrite: 10,
  line,
});

describe("a parsed transcript row", () => {
  it("carries its message's time and its 1-hour write part, through attribute and mergeRows", () => {
    const text = [user("go", "prd/tea"), reply("m1", "2026-11-28T09:15:00.000Z", 4, 6)].join("\n");
    const { rows } = parseTranscript(text, { worktree: "tea" });
    expect(rows[0]).toMatchObject({
      id: "m1",
      cacheWrite: 10,
      cacheWrite1h: 6,
      at: "2026-11-28T09:15:00.000Z",
    });
    const [a] = attribute(rows, "tea");
    expect(a).toMatchObject({ line: "orchestration", cacheWrite1h: 6, at: "2026-11-28T09:15:00.000Z" });
    // A ledger row from before the time was kept doesn't wipe it out, either way round.
    const old = ledgerRow("m1");
    expect(mergeRows([a], [old])[0]).toMatchObject({ cacheWrite1h: 6, at: "2026-11-28T09:15:00.000Z" });
    expect(mergeRows([old], [a])[0]).toEqual(a);
  });

  it("has no time or 1-hour part when its line has none", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: { id: "m2", model: OPUS, usage: { input_tokens: 1, cache_creation_input_tokens: 5 } },
    });
    const [r] = parseTranscript(line).rows;
    expect(r.at).toBeUndefined();
    expect(r.cacheWrite1h).toBeUndefined();
    expect(r.cacheWrite).toBe(5);
  });
});

describe("risa cost import", () => {
  const root = tempDir("cost-import-");
  const main = join(root, "main.repo");
  const projects = join(root, "projects");
  let hub = "";
  let dropHub = async () => {};
  const ledgers = join(main, ".loops/.cost");
  /** @type {NodeJS.ProcessEnv} */
  let env;
  afterAll(() => dropHub());
  afterAll(() => removeTemp(root));

  const cli = (/** @type {NodeJS.ProcessEnv} */ e) =>
    runGroup(process.execPath, [join(HERE, "cost.ts"), "report", "import"], {
      encoding: "utf8",
      env: e,
    });
  const files = () => ["tea.json", "coffee.json"].map((f) => readFileSync(join(ledgers, f)));

  beforeAll(async () => {
    ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
    mkdirSync(ledgers, { recursive: true });
    // tea: three rows, two still in its orchestrator's and slice 1's transcripts.
    writeFileSync(
      join(ledgers, "tea.json"),
      `${JSON.stringify({ topic: "tea", rows: [ledgerRow("t1"), ledgerRow("t2", "slice 1"), ledgerRow("t3")] }, null, 1)}\n`,
    );
    // coffee: two rows, its transcripts gone.
    writeFileSync(
      join(ledgers, "coffee.json"),
      `${JSON.stringify({ topic: "coffee", rows: [ledgerRow("c1"), ledgerRow("c2", "planning")] }, null, 1)}\n`,
    );
    const folderOf = (/** @type {string} */ wt) => join(projects, projectFolder(join(main, ".loops", wt)));
    mkdirSync(folderOf("tea"), { recursive: true });
    writeFileSync(
      join(folderOf("tea"), "s1.jsonl"),
      [user("orchestrate", "prd/tea"), reply("t1", "2026-11-27T22:00:00.000Z")].join("\n"),
    );
    mkdirSync(folderOf("tea-1"), { recursive: true });
    writeFileSync(
      join(folderOf("tea-1"), "s2.jsonl"),
      [user("slice", "slice/tea/1"), reply("t2", "2026-11-28T01:30:00.000Z", 10, 0)].join("\n"),
    );
    env = {
      ...process.env,
      RISA_MAIN: main,
      RISA_CLAUDE_PROJECTS: projects,
      RISA_HUB_URL: hub,
      HOME: root,
    };
  });

  it(
    "refuses on a dead hub with the hub-down line, putting nothing",
    () => {
      const before = files();
      const r = cli({ ...env, RISA_HUB_URL: DEAD });
      expect(r.status).not.toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr.trim()).toMatch(
        /^cost: the hub is down, and nothing was imported: the cost rows are kept on it \(.+\)$/,
      );
      expect(files()).toEqual(before);
      expect(costRows("fixture", {}, { env })).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "puts every row under the project, the topic with transcripts dated; a second run changes nothing",
    () => {
      const before = files();
      const first = cli(env);
      expect(first.stderr).toBe("");
      expect(first.status).toBe(0);
      expect(first.stdout).toBe("coffee: 2 rows, 0 dated\ntea: 3 rows, 2 dated\n");
      const stored = costRows("fixture", {}, { env });
      expect(stored.map((r) => [r.id, r.topic, r.line, r.at, r.cacheWrite1h])).toEqual([
        ["c1", "coffee", "orchestration", null, 0],
        ["c2", "coffee", "planning", null, 0],
        ["t3", "tea", "orchestration", null, 0],
        ["t1", "tea", "orchestration", "2026-11-27T22:00:00.000Z", 6],
        ["t2", "tea", "slice 1", "2026-11-28T01:30:00.000Z", 0],
      ]);
      expect(costRows("other", {}, { env })).toEqual([]);

      const second = cli(env);
      expect(second.status).toBe(0);
      expect(second.stdout).toBe(first.stdout);
      expect(costRows("fixture", {}, { env })).toEqual(stored);
      expect(files()).toEqual(before);
    },
    scaledWait(120_000),
  );
});
