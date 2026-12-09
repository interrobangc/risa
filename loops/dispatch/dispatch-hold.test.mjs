// The dispatcher pause that lifts when an item ships (chore-automation slice 4): the pure
// holdLifts and untilId, the --until argument, and a tick in this process over
// dispatch-fixture.mjs's repo with an injected release listing. Projects, items and
// releases are fictional.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backlogIds } from "../config.mjs";
import { holdLifts, untilId } from "./dispatch-hold.ts";
import { parse } from "../dispatch.mjs";
import { HubDown } from "../store/hub-db.mjs";
import { asks, dstate, env, loops, main, scripts, useDispatchRepo } from "../dispatch-fixture.mjs";

const IDS = backlogIds({ backlog: { idPrefix: "RISA", formerIdPrefix: "B" } });

/** A fictional release record. */
const rel = (/** @type {string} */ version, /** @type {string[]} */ items, project = "risa") => ({
  project,
  version,
  commit: `c0ffee${version.replace(/\D/g, "")}`,
  items,
});

describe("holdLifts", () => {
  const releases = [
    rel("0.7.2", ["RISA-1403", "RISA-9"]),
    rel("0.7.1", ["RISA-1403"]),
    rel("0.7.0", ["RISA-1"]),
  ];

  it("is null for no pause or a pause without until", () => {
    expect(holdLifts(null, releases)).toBeNull();
    expect(holdLifts({ at: "2026-11-01T00:00:00Z", why: "by hand" }, releases)).toBeNull();
  });

  it("is null when no release carries the item", () => {
    expect(holdLifts({ until: "RISA-77" }, releases)).toBeNull();
    expect(holdLifts({ until: "RISA-77" }, [])).toBeNull();
  });

  it("names the lowest release carrying the item", () => {
    expect(holdLifts({ until: "RISA-1403" }, releases)?.version).toBe("0.7.1");
  });
});

describe("untilId", () => {
  it("takes an id, and a former-prefix id as its current one", () => {
    expect(untilId("RISA-1403", IDS)).toBe("RISA-1403");
    expect(untilId("risa-1403", IDS)).toBe("RISA-1403");
    expect(untilId("B-772", IDS)).toBe("RISA-772");
  });

  it("refuses a bare number and anything not an id", () => {
    expect(untilId("1403", IDS)).toBeNull();
    expect(untilId("X-1", IDS)).toBeNull();
    expect(untilId(undefined, IDS)).toBeNull();
  });
});

describe("--until", () => {
  it("goes with --pause, its why after the id", () => {
    expect(parse(["--pause", "--until", "B-772", "waiting on the fix"], IDS)).toMatchObject({
      pause: "waiting on the fix",
      until: "RISA-772",
    });
    expect(parse(["--pause", "held", "--until", "RISA-5"], IDS)).toMatchObject({
      pause: "held",
      until: "RISA-5",
    });
  });

  it("is refused without --pause, or with a bad id", () => {
    expect(() => parse(["--until", "RISA-5"], IDS)).toThrow("--until goes with --pause");
    expect(() => parse(["--pause", "--until", "1403"], IDS)).toThrow("--until takes an item id");
    expect(() => parse(["--pause", "--until"], IDS)).toThrow("--until takes an item id");
  });
});

describe("the tick lifts the pause when its item ships", () => {
  useDispatchRepo();

  // The tick reads some facts through process.env and the current folder, as a dispatcher
  // in the fixture's main checkout would (dispatch-watcher.test.mjs does the same).
  /** @type {NodeJS.ProcessEnv} */
  let saved = {};
  let cwd = "";
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, env);
    cwd = process.cwd();
    process.chdir(main);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  const PAUSED = { at: "2026-11-30T09:00:00Z", why: "until RISA-1403 ships", until: "RISA-1403" };
  const pause = () => writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ paused: PAUSED }));
  const reports = () =>
    existsSync(asks)
      ? readdirSync(asks)
          .filter((f) => f.endsWith(".json"))
          .map((f) => JSON.parse(readFileSync(join(asks, f), "utf8")))
          .filter((a) => a.session === "dispatch-hold")
      : [];

  /** One tick in this process with LIST as the release listing; its lines. */
  const tickWith = async (/** @type {() => any[]} */ list) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const e = { ...env, RISA_CONFIG: process.env.RISA_CONFIG };
    let calls = 0;
    const releases = () => {
      calls++;
      return list();
    };
    const lines = tick(pathsOf(main, e), { env: e, say: () => {}, releases }).lines.join("\n");
    return { lines, calls };
  };

  it("clears a pause whose item a release carries and files one report", async () => {
    pause();
    const { lines, calls } = await tickWith(() => [rel("0.7.1", ["RISA-1403"]), rel("0.7.0", ["RISA-2"])]);
    expect(calls).toBe(1);
    expect(lines).toContain("pause lifted: RISA-1403 is in v0.7.1");
    expect(dstate().paused).toBeNull();
    const filed = reports();
    expect(filed).toHaveLength(1);
    expect(filed[0].text).toContain("RISA-1403 is in risa v0.7.1");
  }, 60_000);

  it("keeps the pause when no release carries the item", async () => {
    pause();
    const { lines } = await tickWith(() => [rel("0.7.0", ["RISA-2"])]);
    expect(lines).not.toContain("pause lifted");
    expect(dstate().paused).toEqual(PAUSED);
    expect(reports()).toHaveLength(0);
  }, 60_000);

  it("keeps the pause and logs one line when the hub is down", async () => {
    pause();
    const { lines } = await tickWith(() => {
      throw new HubDown("the hub can't serve the releases");
    });
    expect(lines.split("\n").filter((l) => l.startsWith("pause kept:"))).toEqual([
      "pause kept: couldn't read the releases for RISA-1403 (the hub can't serve the releases)",
    ]);
    expect(dstate().paused).toEqual(PAUSED);
    expect(reports()).toHaveLength(0);
  }, 60_000);

  it("reads no releases for a pause without until", async () => {
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ paused: { at: PAUSED.at, why: "by hand" } }),
    );
    const { calls } = await tickWith(() => [rel("0.7.1", ["RISA-1403"])]);
    expect(calls).toBe(0);
    expect(dstate().paused).toEqual({ at: PAUSED.at, why: "by hand" });
  }, 60_000);
});
