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
import { queuePlace, startLimits, startReading, waitAtStart, waitForSlot } from "./slot-wait.ts";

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
  /**
   * A wait over READINGS in turn (the last one again once they run out), a second passing at each pause.
   * @param {string[]} readings
   * @param {Partial<import("./slot-wait.ts").StartWait> & { env?: Record<string, string> }} over
   */
  const start = (readings, { env: limits = {}, ...over } = {}) => {
    /** @type {string[]} */
    const out = [];
    /** @type {string[]} */
    const did = [];
    let now = 1000;
    let at = 0;
    /** @type {import("./slot-wait.ts").StartWait} */
    const w = {
      slice: "shelf-2",
      limits: startLimits({ RISA_SLICE_WAIT: "600", RISA_LOAD_POLL: "5", ...limits }),
      read: async () => readings[Math.min(at++, readings.length - 1)] ?? "",
      now: () => now,
      sleep: async (secs) => void (now += Number(secs)),
      say: (line) => void out.push(line),
      progress: (what) => void out.push(`progress ${what}`),
      enter: (t0) => (did.push(`enter ${t0}`), true),
      place: () => 1,
      leave: () => void did.push("leave"),
      ...over,
    };
    return waitAtStart(w).then((found) => ({ found, out, did, reads: () => at }));
  };
  const FULL = "full 3 3 - /r/.loops/a-1,/r/.loops/b-2";

  it("goes on at once when a slot is free, saying nothing and entering no queue", async () => {
    const r = await start(["free 1 3 - /r/.loops/a-1"]);
    expect(r).toMatchObject({ found: { said: false, waited: 0 }, out: [], did: [] });
  });

  it("says who holds the slots and its place, waits, and says when one came free", async () => {
    const r = await start([FULL, FULL, "free 2 3 - /r/.loops/a-1"]);
    expect(r.out).toEqual([
      "The machine runs 3 live slices, held by /r/.loops/a-1, /r/.loops/b-2 (budget 3; RISA_MAX_SLICES): waiting up to 600s for a slot before slice shelf-2 (RISA_SLICE_WAIT, number 1 in the queue)…",
      "progress waiting for a slice slot (3 of 3 live)",
      "A slice slot came free (2 of 3) after 10s: starting slice shelf-2.",
    ]);
    expect(r.found).toEqual({ said: true, waited: 10 });
    expect(r.did).toEqual(["enter 1000", "leave"]);
  });

  it("names the slices not counted, and no holders or place when it has none", async () => {
    const r = await start(["full 3 3 /r/.loops/old-1,/r/.loops/old-2 -", "free 0 3 - -"], {
      enter: () => false,
      place: () => {
        throw new Error("placed with no file in the queue");
      },
    });
    expect(r.out.slice(0, 2)).toEqual([
      "The machine runs 3 live slices (budget 3; RISA_MAX_SLICES): waiting up to 600s for a slot before slice shelf-2 (RISA_SLICE_WAIT)…",
      "Not counted, their session gone or their branch merged (stale; risa rm removes them): /r/.loops/old-1, /r/.loops/old-2",
    ]);
    expect(r.did).toEqual([]);
  });

  it("says it still waits each RISA_SLICE_WAIT_EVERY seconds, not at every reading", async () => {
    const readings = [...Array(7).fill(FULL), "free 2 3 - -"];
    const r = await start(readings, { env: { RISA_SLICE_WAIT_EVERY: "15" }, place: () => 2 });
    expect(r.out.filter((l) => /^Still|^progress still/.test(l))).toEqual([
      "Still waiting for a slice slot after 15s (3 of 3 live, held by /r/.loops/a-1, /r/.loops/b-2, number 2 in the queue) before slice shelf-2…",
      "progress still waiting for a slice slot after 15s (3 of 3 live)",
      "Still waiting for a slice slot after 30s (3 of 3 live, held by /r/.loops/a-1, /r/.loops/b-2, number 2 in the queue) before slice shelf-2…",
      "progress still waiting for a slice slot after 30s (3 of 3 live)",
    ]);
  });

  it("gives up at the limit and starts anyway, with no still-waiting line at that reading", async () => {
    const r = await start([FULL], { env: { RISA_SLICE_WAIT: "10", RISA_SLICE_WAIT_EVERY: "5" } });
    expect(r.out.slice(2)).toEqual([
      "Still waiting for a slice slot after 5s (3 of 3 live, held by /r/.loops/a-1, /r/.loops/b-2, number 1 in the queue) before slice shelf-2…",
      "progress still waiting for a slice slot after 5s (3 of 3 live)",
      "Gave up waiting for a slice slot after 10s (still 3 of 3): starting slice shelf-2 anyway.",
    ]);
    expect(r.found).toEqual({ said: true, waited: 10 });
    expect(r.did).toEqual(["enter 1000", "leave"]);
  });

  it("gives up at the first reading with a limit of none, having said it waits", async () => {
    const r = await start([FULL], { env: { RISA_SLICE_WAIT: "0" } });
    expect(r.out.map((l) => l.slice(0, 12))).toEqual(["The machine ", "progress wai", "Gave up wait"]);
    expect(r.reads()).toBe(1);
  });

  it("starts without a claim on a reading that couldn't be had", async () => {
    const r = await start(["unread - - - -"]);
    expect(r).toMatchObject({ found: { said: false }, out: [] });
  });

  it("says the slices whose merge git couldn't read once, and again only when they change", async () => {
    const a = "couldn't read whether slice/a/1 is merged";
    const b = "couldn't read whether slice/b/2 is merged";
    const r = await start([
      `${FULL}\n${a}`,
      `${FULL}\n${a}`,
      `${FULL}\n${a}\n${b}`,
      `free 1 3 - -\n${a}\n${b}`,
    ]);
    expect(r.out.filter((l) => l.startsWith("couldn't"))).toEqual([a, `${a}\n${b}`]);
    expect(r.out[0]).toBe(a);
  });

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

  it("places a start behind the live waiters before it, and names the files of those that are gone", () => {
    const mine = "000000001000-500";
    const names = [
      "000000000900-41",
      "000000000950-42",
      "000000001000-499",
      mine,
      "000000001000-501",
      "000000001100-43",
      "claims",
      ".lock",
    ];
    const alive = (/** @type {string} */ pid) => pid !== "42";
    expect(queuePlace(names, mine, alive)).toEqual({ place: 3, gone: ["000000000950-42"] });
    expect(queuePlace([mine], mine, alive)).toEqual({ place: 1, gone: [] });
  });
});
