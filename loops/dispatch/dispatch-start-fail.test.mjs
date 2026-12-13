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
    return tick(pathsOf(fixtureMain, env), { env, say: () => {}, ...(tell ? { tell } : {}) });
  };
  const listed = (/** @type {string} */ dir) =>
    runShort("git", ["-C", fixtureMain, "worktree", "list", "--porcelain"], { encoding: "utf8" })
      .stdout.toString()
      .split("\n")
      .includes(`worktree ${dir}`);

  it("removes a leftover holding only node_modules, makes the worktree and opens one orchestrator", async () => {
    const dir = join(fixtureLoops, "t");
    mkdirSync(join(dir, "node_modules", "left"), { recursive: true });
    setRows([{ topic: "t", state: "planned" }]);
    const r = await tickOnce();
    expect(r.action).toBe("start");
    expect(calls("new")).toEqual(["prd t"]);
    expect(listed(dir)).toBe(true);
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
    expect(openCalls()).toHaveLength(1);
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

  // A start on a wave go that fails: commands/new.sh's failure (RISA-2257), then the opener's
  // (RISA-2277), no tab opened or the session ended at once (66).
  const NEW_FAILS = { STUB_NEW_FAIL: "1" };
  const openFails = (/** @type {string} */ exit) => ({
    STUB_NEW_MAKE: "1",
    STUB_OPEN_FAIL: "prd-t",
    STUB_OPEN_EXIT: exit,
  });
  /** N ticks with STUBS on BY's wave go for t: the coordinator mailbox messages they send, and whether the go is left. */
  const ticks = async (
    /** @type {string} */ by,
    /** @type {number} */ n,
    /** @type {Record<string, string>} */ stubs,
  ) => {
    const { writeGo } = await import(scripts("dispatch/wave-min.mjs"));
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

  it("a tab that never opens tells once over two ticks with the reason and keeps the go", async () => {
    const r = await ticks("coordinator", 2, openFails("1"));
    expect(calls("new")).toEqual(["prd t", "prd t"]);
    expect(r.told).toHaveLength(1);
    expect(r.told[0]).toContain("start t ");
    expect(r.told[0]).toContain("no tab");
    expect(r.goLeft).toBe(true);
  });

  it.each([
    ["commands/new.sh fails", NEW_FAILS, 0],
    ["tab never opens", openFails("1"), 1],
  ])("a user's go whose %s tells none", async (_what, stubs, opened) => {
    expect((await ticks("user", 1, stubs)).told).toEqual([]);
    expect(calls("new")).toEqual(["prd t"]);
    expect(openCalls()).toHaveLength(opened);
  });

  it("a session that ends at once (66) below the wave minimum tells once after its go is spent", async () => {
    const r = await ticks("coordinator", 1, openFails("66"));
    expect(r.goLeft).toBe(false);
    expect(r.told).toHaveLength(1);
    expect(r.told[0]).toContain("no tab");
  });
});
