// Starts through the tick that go wrong, on the dispatch fixture: a stray .loops folder where a
// worktree would go (RISA-2232), and a start the coordinator ordered that fails. All topics and
// sessions are fictional; nothing touches a real Claude.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  calls,
  env as fixtureEnv,
  loops as fixtureLoops,
  main as fixtureMain,
  openCalls,
  removed,
  scripts,
  setRows,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";
import { loadDispatch, useTickProcess } from "./dispatch-place-fixture.ts";
import { runShort } from "../test-support/test-temp.mjs";

// One describe, so its cases share one fixture repo and one import of its dispatcher.
describe("a start that meets a stray folder, or that the coordinator ordered and fails", () => {
  useDispatchRepo();

  useTickProcess();
  /** One tick in this process, STUBS in its environment and this process's, which the stubs read; TELL its mailbox. */
  const tickOnce = async (
    /** @type {Record<string, string>} */ stubs = { STUB_NEW_MAKE: "1" },
    /** @type {((t: string) => void) | undefined} */ tell = undefined,
  ) => {
    const { pathsOf, tick } = await loadDispatch();
    const env = { ...fixtureEnv, ...stubs };
    Object.assign(process.env, env);
    const did = await tick(pathsOf(fixtureMain, env), { env, say: () => {}, ...(tell ? { tell } : {}) });
    // The next tick finds what it left gone.
    await removed();
    return did;
  };
  const listed = (/** @type {string} */ dir) =>
    runShort("git", ["-C", fixtureMain, "worktree", "list", "--porcelain"], { encoding: "utf8" })
      .stdout.toString()
      .split("\n")
      .includes(`worktree ${dir}`);

  it("removes a leftover holding only node_modules, makes the worktree and starts one orchestrator", async () => {
    const dir = join(fixtureLoops, "t");
    mkdirSync(join(dir, "node_modules", "left"), { recursive: true });
    setRows([{ topic: "t", state: "planned" }]);
    const r = await tickOnce();
    expect(r.action).toBe("start");
    expect(calls("new")).toEqual(["prd t"]);
    expect(listed(dir)).toBe(true);
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
    expect(calls("session")).toHaveLength(1);
    expect(openCalls()).toEqual([]);
  });

  it("refuses a folder holding anything else: no launch, the refusal logged once, forgotten once it's gone", async () => {
    const dir = join(fixtureLoops, "u");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "notes.txt"), "mine\n");
    setRows([{ topic: "u", state: "planned" }]);
    try {
      const first = await tickOnce();
      const second = await tickOnce();
      const naming = (/** @type {any} */ r) => r.lines.filter((/** @type {string} */ l) => l.includes(dir));
      expect(naming(first)).toHaveLength(1);
      expect(naming(second)).toEqual([]);
      expect(calls("new")).toEqual([]);
      expect(calls("session")).toEqual([]);
      expect(openCalls()).toEqual([]);
      expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("mine\n");
      rmSync(dir, { recursive: true, force: true });
      setRows([]);
      await tickOnce();
      expect(
        JSON.parse(readFileSync(join(fixtureLoops, ".dispatch.json"), "utf8")).strayFolders,
      ).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // A start on a wave go that fails: commands/new.sh's failure (RISA-2257), then the background
  // launch's (RISA-2277).
  const NEW_FAILS = { STUB_NEW_FAIL: "1" };
  const LAUNCH_FAILS = { STUB_NEW_MAKE: "1", STUB_SESSION_FAIL: "1" };
  /** N ticks with STUBS on BY's wave go for t: the coordinator mailbox messages they send, and whether the go is left. */
  const ticks = async (
    /** @type {string} */ by,
    /** @type {number} */ n,
    /** @type {Record<string, string>} */ stubs,
  ) => {
    const { writeGo } = await import(scripts("scheduling/wave-min.ts"));
    writeGo(join(fixtureLoops, ".wave-go"), "t", { by, why: "one bug", at: "2026-12-06T00:00:00Z" });
    setRows([{ topic: "t", state: "planned" }]);
    /** @type {string[]} */
    const told = [];
    for (let i = 0; i < n; i++) await tickOnce(stubs, (t) => told.push(t));
    return { told, goLeft: existsSync(join(fixtureLoops, ".wave-go", "t.json")) };
  };

  it("a commands/new.sh that fails tells the coordinator's mailbox once over two ticks, with its reason", async () => {
    const { told } = await ticks("coordinator", 2, NEW_FAILS);
    expect(calls("new")).toEqual(["prd t", "prd t"]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("no room");
  });

  it("a launch that fails tells once over two ticks with the reason and keeps the go", async () => {
    const r = await ticks("coordinator", 2, LAUNCH_FAILS);
    expect(calls("new")).toEqual(["prd t", "prd t"]);
    expect(r.told).toHaveLength(1);
    expect(r.told[0]).toContain("start t ");
    expect(r.told[0]).toContain("didn't start headless");
    expect(r.goLeft).toBe(true);
  });

  // RISA-4112: a Claude start that writes no record counts as a Codex one's does, so the row asks
  // at the limit instead of making and removing its worktree every tick.
  it("a Claude launch that keeps failing is retried MAX_REOPENS times, then waits on an ask", async () => {
    const { MAX_REOPENS } = await import(scripts("scheduling/pick-facts.ts"));
    setRows([{ topic: "t", state: "planned" }]);
    for (let i = 1; i <= MAX_REOPENS; i++) {
      expect((await tickOnce(LAUNCH_FAILS)).action).toBe("start");
      expect(calls("session")).toHaveLength(i);
      // The fixture's rm.sh leaves the branch a failed start made; the next start makes it again.
      runShort("git", ["-C", fixtureMain, "branch", "-D", "prd/t"]);
    }
    const dstate = () => JSON.parse(readFileSync(join(fixtureLoops, ".dispatch.json"), "utf8"));
    expect(dstate().reopens["prd-t"]).toBe(MAX_REOPENS);
    expect(dstate().codexFailed["prd-t"]).toBeTruthy();
    expect((await tickOnce(LAUNCH_FAILS)).action).toBe("ask");
    // While the ask is open the row waits on it: nothing is made or launched again.
    expect((await tickOnce(LAUNCH_FAILS)).action).not.toBe("start");
    expect(calls("new")).toHaveLength(MAX_REOPENS);
    expect(calls("session")).toHaveLength(MAX_REOPENS);
  });

  // RISA-4460: a commands/new.sh that fails every tick counts as a failed launch does.
  it("a commands/new.sh that keeps failing is retried MAX_REOPENS times, then waits on an ask; a start resets it", async () => {
    const { MAX_REOPENS } = await import(scripts("scheduling/pick-facts.ts"));
    setRows([{ topic: "t", state: "planned" }]);
    const dstate = () => JSON.parse(readFileSync(join(fixtureLoops, ".dispatch.json"), "utf8"));
    for (let i = 1; i <= MAX_REOPENS; i++) expect((await tickOnce(NEW_FAILS)).action).toBe("start");
    expect(dstate().reopens["prd-t"]).toBe(MAX_REOPENS);
    expect((await tickOnce(NEW_FAILS)).action).toBe("ask");
    expect((await tickOnce(NEW_FAILS)).action).not.toBe("start");
    expect(calls("new")).toHaveLength(MAX_REOPENS);
    expect(calls("session")).toEqual([]);
  });

  it("a start that succeeds after a failed commands/new.sh clears its count", async () => {
    setRows([{ topic: "t", state: "planned" }]);
    const dstate = () => JSON.parse(readFileSync(join(fixtureLoops, ".dispatch.json"), "utf8"));
    await tickOnce(NEW_FAILS);
    expect(dstate().reopens["prd-t"]).toBe(1);
    expect((await tickOnce({ STUB_NEW_FAIL: "", STUB_NEW_MAKE: "1" })).action).toBe("start");
    expect(calls("session")).toHaveLength(1);
    expect(dstate().reopens?.["prd-t"]).toBeUndefined();
    expect(dstate().codexFailed?.["prd-t"]).toBeUndefined();
  });

  it.each([
    ["commands/new.sh fails", NEW_FAILS, 0],
    ["launch fails", LAUNCH_FAILS, 1],
  ])("a user's go whose %s tells none", async (_what, stubs, launched) => {
    expect((await ticks("user", 1, stubs)).told).toEqual([]);
    expect(calls("new")).toEqual(["prd t"]);
    expect(calls("session")).toHaveLength(launched);
  });
});
