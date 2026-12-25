import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { copies, isListening, portFor, portsFile, release } from "./service-ports.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

/** A temp main checkout and a worktree maker under it. */
function setup() {
  const root = testTempDir("service-ports-");
  const main = join(root, "main");
  mkdirSync(main);
  const tree = (name) => {
    const dir = join(root, "trees", name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  return { main, tree };
}

const web = { name: "web", range: /** @type {[number, number]} */ ([5300, 5302]) };
const none = { listening: () => false };
const fileOf = (main) => JSON.parse(readFileSync(portsFile(main), "utf8"));

describe("portFor", () => {
  it("takes the range's first port, then the next for another worktree, and keeps each", async () => {
    const { main, tree } = setup();
    const a = tree("sample-1");
    const b = tree("sample-2");
    expect(await portFor(main, web, a, none)).toBe(5300);
    expect(await portFor(main, web, b, none)).toBe(5301);
    expect(await portFor(main, web, a, none)).toBe(5300);
    expect(fileOf(main)).toEqual({ web: { [a]: 5300, [b]: 5301 } });
  });

  it("reads the range from a joined record's worktreePorts", async () => {
    const { main, tree } = setup();
    expect(await portFor(main, { name: "api", worktreePorts: [6400, 6401] }, tree("x"), none)).toBe(6400);
  });

  it("never gives two services' copies the same port", async () => {
    const { main, tree } = setup();
    const a = tree("sample-1");
    expect(await portFor(main, web, a, none)).toBe(5300);
    expect(await portFor(main, { name: "api", range: [5300, 5302] }, a, none)).toBe(5301);
  });

  it("skips a port something listens on", async () => {
    const { main, tree } = setup();
    const probed = [];
    const listening = async (port) => {
      probed.push(port);
      return port === 5300;
    };
    expect(await portFor(main, web, tree("sample-1"), { listening })).toBe(5301);
    expect(probed).toEqual([5300, 5301]);
  });

  it("throws naming the range when no port is free", async () => {
    const { main, tree } = setup();
    await portFor(main, web, tree("a"), none);
    await expect(
      portFor(main, web, tree("b"), { listening: (p) => p === 5301 || p === 5302 }),
    ).rejects.toThrow(/5300-5302/);
    expect(Object.keys(fileOf(main).web)).toHaveLength(1);
  });

  it("refuses a record with no range", async () => {
    const { main, tree } = setup();
    await expect(portFor(main, { name: "web" }, tree("a"), none)).rejects.toThrow(/worktreePorts/);
  });

  it("refuses, recording nothing, when a port can't be checked (RISA-4671)", async () => {
    const { main, tree } = setup();
    const failing = async () => ({ failed: "EMFILE" });
    const listening = (/** @type {number} */ p) => isListening(p, /** @type {any} */ (failing));
    await expect(portFor(main, web, tree("a"), { listening })).rejects.toThrow(
      /5300 couldn't be checked: EMFILE/,
    );
    expect(copies(main)).toEqual([]);
  });

  it("reaps a recorded worktree that is gone, stopping it, and reuses its port", async () => {
    const { main, tree } = setup();
    const a = tree("sample-1");
    const b = tree("sample-2");
    expect(await portFor(main, web, a, none)).toBe(5300);
    rmSync(a, { recursive: true });
    const stopped = [];
    const stop = (service, worktree) => stopped.push([service, worktree]);
    expect(await portFor(main, web, b, { ...none, stop })).toBe(5300);
    expect(stopped).toEqual([["web", a]]);
    expect(fileOf(main)).toEqual({ web: { [b]: 5300 } });
  });

  it("keeps a gone worktree's record when its stop throws", async () => {
    const { main, tree } = setup();
    const a = tree("sample-1");
    await portFor(main, web, a, none);
    rmSync(a, { recursive: true });
    const stop = () => {
      throw new Error("launchctl failed");
    };
    expect(await portFor(main, web, tree("sample-2"), { ...none, stop })).toBe(5301);
    expect(fileOf(main).web[a]).toBe(5300);
  });

  it("reads a missing or broken file as empty", async () => {
    const { main, tree } = setup();
    mkdirSync(join(main, ".loops", ".services"), { recursive: true });
    writeFileSync(portsFile(main), "{ not json");
    expect(await portFor(main, web, tree("a"), none)).toBe(5300);
  });
});

describe("release", () => {
  it("returns and drops only that worktree's records", async () => {
    const { main, tree } = setup();
    const a = tree("sample-1");
    const b = tree("sample-2");
    await portFor(main, web, a, none);
    await portFor(main, web, b, none);
    await portFor(main, { name: "api", range: [5400, 5401] }, a, none);
    expect(release(main, a)).toEqual([
      { service: "web", port: 5300 },
      { service: "api", port: 5400 },
    ]);
    expect(fileOf(main)).toEqual({ web: { [b]: 5301 } });
    expect(release(main, a)).toEqual([]);
  });

  it("returns nothing with no file", () => {
    const { main } = setup();
    expect(release(main, "/nowhere")).toEqual([]);
  });
});

describe("copies", () => {
  it("lists every copy and marks one whose worktree is gone", async () => {
    const { main, tree } = setup();
    const a = tree("sample-1");
    const b = tree("sample-2");
    await portFor(main, web, a, none);
    await portFor(main, web, b, none);
    rmSync(b, { recursive: true });
    expect(copies(main)).toEqual([
      { service: "web", worktree: a, port: 5300, gone: false },
      { service: "web", worktree: b, port: 5301, gone: true },
    ]);
  });

  it("is empty with no file", () => {
    expect(copies(setup().main)).toEqual([]);
  });
});
