// The lander's front (lander-front.ts, RISA-5139): the lander runs only with the two facts the front
// hands it, `risa lander` and the lander started by its old path both run the front, and the
// dispatcher's answer is what it was on a lock and a state file written as the dispatcher writes them.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main } from "../build/lander.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { dispatcher, dispatcherRunning, orders, run } from "./lander-front.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const iso = (/** @type {number} */ t) => new Date(t).toISOString();

describe("the lander's two facts", () => {
  it("main throws without the watch or the dispatcher, before it reads its command", async () => {
    const watch = () => ({});
    const here = () => ({ running: true, why: "" });
    await expect(main(["tick"], {})).rejects.toThrow(/no watch/);
    await expect(main(["tick"], { dispatcher: here })).rejects.toThrow(/no watch/);
    await expect(main(["tick"], { watch })).rejects.toThrow(/no dispatcher/);
    await expect(main([], {})).rejects.toThrow(/no watch/);
  });

  it("the front hands in both: a command it doesn't know is the usage, exit 2", async () => {
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await run(["no-such-command"], { env: { ...process.env, RISA_CONFIG: FIXTURE_CONFIG } })).toBe(
        2,
      );
      expect(String(said.mock.calls.at(-1)?.[0])).toMatch(/^usage: lander\.ts step <topic>/);
    } finally {
      said.mockRestore();
    }
  });
});

describe("the orders for a slice's review", () => {
  it("are the project's own; one whose doc can't be read is named, and so is every other in Risa's own project", () => {
    const main = testTempDir("lander-orders-");
    const own = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const deps = (/** @type {object} */ more) => ({
      mainDir: main,
      env: { ...process.env, RISA_MACHINE_CONFIG: join(main, "machine.json") },
      config: { ...own, inbox: undefined, ...more },
    });
    writeFileSync(join(main, "machine.json"), JSON.stringify({ repos: [{ path: join(main, "gone") }] }));
    mkdirSync(join(main, "docs"));
    writeFileSync(join(main, own.paths.preferences), "- **Mine:** OWN-ORDER\n");
    expect(orders(deps({}))).toContain("OWN-ORDER");
    expect(orders(deps({}))).not.toContain("- gone: ");
    expect(orders(deps({ tool: { ...own.tool, self: true } }))).toContain("- gone: ");
    rmSync(join(main, own.paths.preferences));
    mkdirSync(join(main, own.paths.preferences));
    expect(orders(deps({ name: "pond" }))).toContain("- pond: ");
  });
});

describe("the command", () => {
  it("with no argument is the usage and exit 2: risa lander and the front", () => {
    const cwd = testTempDir("lander-front-");
    const env = childEnv({ RISA_CONFIG: FIXTURE_CONFIG, HOME: cwd, PATH: process.env.PATH });
    for (const [cmd, args] of [
      [join(ROOT, "bin", "risa"), ["lander"]],
      [process.execPath, [join(ROOT, "loops", "commands", "lander-front.ts")]],
    ]) {
      const r = runGroup(cmd, args, { cwd, env, encoding: "utf8" });
      expect([r.status, String(r.stderr).trim().split("\n").at(-1)], args.join(" ")).toEqual([
        2,
        expect.stringMatching(/^usage: lander\.ts step <topic>/),
      ]);
    }
  });
});

describe("dispatcherRunning", () => {
  it("reads the folder beside RISA_SESSIONS_DIR, outside any .loops: no lock, running, stopped, paused, not ticking, a dead pid", () => {
    const root = testTempDir("lander-dispatch-sessions-");
    const now = Date.parse("2026-12-24T15:00:00.000Z");
    const deps = { env: { RISA_SESSIONS_DIR: join(root, "sessions") }, now: () => now };
    expect(dispatcher(deps)).toEqual({ running: false, why: "no dispatcher is running here (no lock)" });
    writeFileSync(join(root, ".dispatch.lock"), `${process.pid}\n`);
    writeFileSync(join(root, ".dispatch.json"), `${JSON.stringify({ lastTickAt: now }, null, 2)}\n`);
    expect(dispatcher(deps)).toEqual({ running: true, why: `the dispatcher runs (pid ${process.pid})` });
    writeFileSync(
      join(root, ".dispatch.json"),
      `${JSON.stringify({ lastTickAt: now, stopped: { at: iso(now), why: "by hand" } }, null, 2)}\n`,
    );
    expect(dispatcher(deps)).toMatchObject({
      running: false,
      why: expect.stringMatching(/^the dispatcher is stopped/),
    });
    const state = (/** @type {any} */ s) =>
      writeFileSync(join(root, ".dispatch.json"), `${JSON.stringify(s, null, 2)}\n`);
    // A stop is the dispatcher's it names: one started since runs (RISA-5279).
    const stopped = { at: iso(now), why: "by hand" };
    state({ lastTickAt: now, stopped: { ...stopped, pid: process.pid } });
    expect(dispatcher(deps)).toMatchObject({
      running: false,
      why: expect.stringMatching(/^the dispatcher is stopped/),
    });
    state({ lastTickAt: now, stopped: { ...stopped, pid: process.pid + 1 } });
    expect(dispatcher(deps)).toMatchObject({ running: true });
    // A paused dispatcher still steps waves (RISA-2305); one that stopped ticking doesn't.
    state({ lastTickAt: now, paused: { at: iso(now), why: "the user's break" } });
    expect(dispatcher(deps)).toMatchObject({ running: true });
    state({ lastTickAt: now - 3_600_000 });
    expect(dispatcher(deps)).toMatchObject({ running: false, why: expect.stringMatching(/not ticking/) });
    // The lock as the dispatcher writes it, its bare pid (m1021), of a process that has ended.
    state({ lastTickAt: now });
    writeFileSync(join(root, ".dispatch.lock"), `${runGroup("true", []).pid}\n`);
    expect(dispatcher(deps)).toMatchObject({ running: false, why: expect.stringMatching(/dead pid/) });
  });

  it("reads a state file that is missing or can't be read as empty: a live lock still runs", () => {
    const root = testTempDir("lander-dispatch-unread-");
    const now = Date.parse("2026-12-24T15:00:00.000Z");
    const env = { RISA_SESSIONS_DIR: join(root, "sessions") };
    const running = { running: true, why: `the dispatcher runs (pid ${process.pid})` };
    writeFileSync(join(root, ".dispatch.lock"), `${process.pid}\n`);
    expect(dispatcherRunning(env, now)).toEqual(running);
    const told = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mkdirSync(join(root, ".dispatch.json"));
      expect(dispatcherRunning(env, now)).toEqual(running);
      rmSync(join(root, ".dispatch.json"), { recursive: true });
      writeFileSync(join(root, ".dispatch.json"), "{ torn");
      expect(dispatcherRunning(env, now)).toEqual(running);
      // Each is said once, on stderr, as it was.
      expect(told.mock.calls.map((c) => String(c[0]).startsWith("lander: "))).toEqual([true, true]);
    } finally {
      told.mockRestore();
    }
  });
});
