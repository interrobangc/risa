// The slot a slice picked up again takes, or waits for (./slot-wait.ts, RISA-2912), on a budget of one.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readClaims, slicePath } from "../scheduling/slice-claims.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { promptRepo } from "./prompt-fixture.ts";
import { promptSources } from "../commands/prompt-sources.ts";
import { slicePrompt } from "./slice-prompt.ts";
import { startLimits, startReading, waitForSlot } from "./slot-wait.ts";

const PLAN =
  "# Plan: T\n\n## Slice 1: A\n\nStack: no · Reads: none · Tests: unit\n\n## Slice 2: B\n\nStack: no · Reads: none · Tests: unit · Model: tiny\n";
const BUDGET = new URL("../scheduling/slice-budget.ts", import.meta.url).pathname;

/** @type {import("./prompt-fixture.ts").PromptRepo} */ let repo;
/** @type {string} */ let queue;
/** @type {Record<string, string>} */ let env;
/** @type {string[]} */ let said;
const cwd = process.cwd();

beforeEach(() => {
  repo = promptRepo(testTempDir("slot-wait-"), { "plans/T-plan.md": PLAN });
  queue = join(repo.root, "queue");
  // The tests turn the load gate off, and with it the budget: on again here.
  env = {
    ...repo.env,
    RISA_LOAD_GATE: "",
    RISA_MAX_SLICES: "1",
    RISA_SLICE_QUEUE: queue,
    RISA_LOAD_POLL: "0.1",
    RISA_SLICE_WAIT: "0",
  };
  said = [];
  vi.spyOn(console, "error").mockImplementation((line) => void said.push(line));
  process.chdir(repo.main);
});
afterEach(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
});

const wait = (over = {}) =>
  waitForSlot(
    {
      slice: "T-1",
      worktree: join(repo.main, ".loops/T-1"),
      main: repo.main,
      loops: join(repo.main, ".loops"),
    },
    { ...env, ...over },
  );
/** Fills the budget with slice T-9's claim. */
const fill = () =>
  runGroup(
    "node",
    [BUDGET, "--main", repo.main, "--claim", join(repo.main, ".loops/T-9"), "--state", queue],
    { env },
  );
const holders = () => readClaims(queue).map((c) => c.path);
const at = (/** @type {string} */ slice) => slicePath(join(repo.main, ".loops", slice));

it("takes a free slot at once, saying nothing, and hands it on until the agent is live", async () => {
  await wait();
  expect(said).toEqual([]);
  expect(readClaims(queue)).toMatchObject([{ path: at("T-1"), untilLive: true }]);
});

it("waits while the budget is full, naming who holds it, and takes the slot once it is free", async () => {
  fill();
  let waiting = 0;
  vi.mocked(console.error).mockImplementation((line) => {
    said.push(line);
    // The holder ends once the wait has said so.
    if (!waiting++) rmSync(queue, { recursive: true, force: true });
  });
  await wait({ RISA_SLICE_WAIT: "600" });
  expect(said).toHaveLength(2);
  expect(said[0]).toMatch(/^slice T-1: waiting up to 600s for a slice slot \(1 of 1 live, held by T-9/);
  expect(said[1]).toMatch(/^slice T-1: a slice slot came free after \d+s/);
  expect(holders()).toEqual([at("T-1")]);
});

it("goes on past its limit, and takes no slot", async () => {
  fill();
  await wait();
  expect(said.at(-1)).toMatch(/gave up waiting for a slice slot after \d+s \(still 1 of 1\)/);
  expect(holders()).toEqual([at("T-9")]);
});

it("is ended at once by a signal, and leaves no claim", async () => {
  fill();
  const script = `import { waitForSlot } from ${JSON.stringify(new URL("./slot-wait.ts", import.meta.url).href)};
await waitForSlot(${JSON.stringify({ slice: "T-1", worktree: join(repo.main, ".loops/T-1"), main: repo.main, loops: join(repo.main, ".loops") })}, process.env);`;
  const child = spawnGroup("node", ["--input-type=module", "-e", script], {
    cwd: repo.main,
    env: { ...env, RISA_SLICE_WAIT: "600", RISA_LOAD_POLL: "300" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  await new Promise((go) => child.stderr?.once("data", go));
  const ended = new Promise((done) => child.on("close", (_, signal) => done(signal)));
  child.kill("SIGTERM");
  expect(await ended).toBe("SIGTERM");
  child.stopGroup();
  expect(holders()).toEqual([at("T-9")]);
});

it("isn't asked for by a start that holds a slot already, nor by a slice its plan refuses", async () => {
  fill();
  const held = await slicePrompt(
    ["T", "1", "--continue"],
    { ...env, RISA_SLICE_SLOT_HELD: "1" },
    promptSources,
  );
  expect(held.sections).toContain("continue");
  await expect(slicePrompt(["T", "2", "--continue"], env, promptSources)).rejects.toThrow(
    "slice 2: Model must be",
  );
  await slicePrompt(["T", "1"], env, promptSources);
  expect(said).toEqual([]);
  expect(holders()).toEqual([at("T-9")]);
});

it("refuses, with no prompt, when the budget can't be read or its module is missing", () => {
  const tool = testTempDir("slot-wait-tool-");
  copyLoops(tool, { roots: ["loops/build/slot-wait.ts"] });
  const cli = join(tool, "loops/scheduling/slice-budget.ts");
  const script = join(tool, "go.mjs");
  writeFileSync(
    script,
    'import { waitForSlot } from "./loops/build/slot-wait.ts";\ntry { await waitForSlot({ slice: "T-1", worktree: "/w", main: "/m", loops: "/l" }, process.env); } catch (e) { console.log(`${e.constructor.name}: ${e.message}`); }\n',
  );
  const run = () => String(runGroup("node", [script], { env, encoding: "utf8" }).stdout);
  writeFileSync(cli, "process.exit(3);\n");
  expect(run()).toMatch(/^PromptRefusal: slice T-1: .*couldn't read the slice budget.*exited 3/);
  rmSync(cli);
  expect(run()).toContain(`PromptRefusal: slice T-1: --continue can't take a slice slot: ${cli} is missing`);
});

describe("a start's wait (waitAtStart), on a handed-in reader and clock", () => {
  it("takes its limits from the environment, each its default when it isn't a number", () => {
    expect(startLimits({})).toEqual({ max: 1800, every: 60, poll: "15" });
    expect(startLimits({ RISA_SLICE_WAIT: "90", RISA_SLICE_WAIT_EVERY: "7", RISA_LOAD_POLL: "0.5" })).toEqual(
      {
        max: 90,
        every: 7,
        poll: "0.5",
      },
    );
    expect(startLimits({ RISA_SLICE_WAIT: "soon", RISA_SLICE_WAIT_EVERY: "0", RISA_LOAD_POLL: "" })).toEqual({
      max: 1800,
      every: 60,
      poll: "15",
    });
    expect(startLimits({ RISA_SLICE_WAIT: "", RISA_SLICE_WAIT_EVERY: "1.5" })).toMatchObject({
      max: 1800,
      every: 60,
    });
  });

  it("reads a reading's five words, the last taking the rest, and a short line as empty words", () => {
    expect(startReading("full 3 3 /s/1 /l/1,/l/2")).toEqual({
      state: "full",
      count: "3",
      budget: "3",
      stale: "/s/1",
      live: "/l/1,/l/2",
      unread: "",
    });
    expect(startReading("free 0 3\nline two\nline three")).toEqual({
      state: "free",
      count: "0",
      budget: "3",
      stale: "",
      live: "",
      unread: "line two\nline three",
    });
    expect(startReading("  full 1 1 - a b  ")).toMatchObject({ live: "a b" });
    expect(startReading("")).toMatchObject({ state: "", count: "" });
  });
});
