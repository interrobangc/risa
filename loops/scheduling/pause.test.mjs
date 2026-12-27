// The dispatch pause on the hub (pause.ts) on one fresh hub for the file,
// reached through hubCall's child; and the pure `standing` and `pauseText`.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { HUB_RESUMED } from "../dispatch/resume-line.ts";
import { HubDown } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { followers, liftPause, markFollower, readPause, setPause, standing } from "./pause.ts";
import { syncPause } from "../dispatch/pause-here.ts";
import { pauseText } from "./pause-words.ts";
import { readState, updateState } from "../dispatch/state.ts";

const T0 = "2026-12-01T09:00:00.000Z";
const T1 = "2026-12-01T09:05:00.000Z";
const T2 = "2026-12-01T09:10:00.000Z";

const root = tempDir("dispatch-pause-");
let url = "";
let dropHub = async () => {};
/** @type {any} */
let opts;

beforeAll(async () => {
  ({ url, drop: dropHub } = await freshHub(join(root, "hub")));
  const env = { ...process.env, RISA_HUB_URL: url };
  opts = {
    hub: (/** @type {string} */ op, /** @type {any} */ args) => {
      // The connect's wait as the runner raised it for this case, not as the file started (RISA-5615).
      const { RISA_HUB_CONNECT_SECS } = process.env;
      return hubCall(op, args, { env: { ...env, RISA_HUB_CONNECT_SECS } });
    },
    // Shown: a hub that didn't serve fails the case, and this line alone says why (RISA-5615).
    log: (/** @type {string} */ line) => console.error(line),
    dir: join(root, "cache"),
  };
}, scaledWait(BASE.hookTimeout));
afterAll(() => dropHub());
afterAll(() => removeTemp(root));

describe("the pause row", () => {
  it("reads back what was set, apart from other projects and follower marks", () => {
    const pause = { at: T0, why: "release freeze", until: "RISA-9", by: "agent", machine: "galley" };
    setPause("bakery", pause, opts);
    markFollower("bakery", "galley", T0, opts);
    markFollower("cellar", "pantry", T0, opts);
    expect(readPause("bakery", opts)).toMatchObject(pause);
    expect(readPause("cellar", opts)).toBeNull();
    expect(followers("bakery", opts)).toEqual(["galley"]);
    expect(followers("cellar", opts)).toEqual(["pantry"]);
  });

  it("lifts, keeps a newer row, and says none for no row", () => {
    setPause("larder", { at: T1, why: "x" }, opts);
    expect(liftPause("larder", { notAfter: T0 }, opts)).toBe("newer");
    expect(readPause("larder", opts)).toMatchObject({ at: T1 });
    expect(liftPause("larder", { notAfter: T2 }, opts)).toBe("lifted");
    expect(readPause("larder", opts)).toBeNull();
    expect(liftPause("larder", {}, opts)).toBe("none");
  });

  it("given a pause's own time, lifts that one alone, never an older or a newer one (RISA-3530)", () => {
    setPause("cellar", { at: T1, why: "x" }, opts);
    expect(liftPause("cellar", { ifAt: T2 }, opts)).toBe("none");
    expect(liftPause("cellar", { ifAt: T0 }, opts)).toBe("none");
    expect(readPause("cellar", opts)).toMatchObject({ at: T1 });
    expect(liftPause("cellar", { ifAt: T1 }, opts)).toBe("lifted");
    expect(readPause("cellar", opts)).toBeNull();
  });

  it("given the row that was read, writes over that one alone", () => {
    const put = (/** @type {string} */ at, /** @type {string | null} */ ifAt) =>
      setPause("pantry", { at, why: at }, { ...opts, ifAt });
    expect(put(T0, T1)).toBe(false);
    expect(readPause("pantry", opts)).toBeNull();
    expect(put(T0, null)).toBe(true);
    expect(put(T1, null)).toBe(false);
    expect(put(T2, T1)).toBe(false);
    expect(readPause("pantry", opts)).toMatchObject({ at: T0, why: T0 });
    expect(put(T1, T0)).toBe(true);
    expect(readPause("pantry", opts)).toMatchObject({ at: T1, why: T1 });
  });

  it("throws on a row it can't read, never null", () => {
    opts.hub("records.put", { kind: "dispatch-pause", key: "scullery", record: { why: "no time" }, at: T0 });
    expect(() => readPause("scullery", opts)).toThrow(/scullery/);
  });

  it("throws HubDown from each call when the hub is down", () => {
    const down = {
      ...opts,
      dir: join(root, "cache-down"),
      hub: () => {
        throw new HubDown("gone");
      },
    };
    const calls = [
      () => readPause("bakery", down),
      () => setPause("bakery", { at: T0, why: "x" }, down),
      () => liftPause("bakery", {}, down),
      () => markFollower("bakery", "galley", T0, down),
      () => followers("bakery", down),
    ];
    for (const call of calls) expect(call).toThrow(HubDown);
  });
});

describe("syncPause beside a lift holdStep begins after its read (RISA-3532)", () => {
  const COPY = { at: T0, why: "until RISA-9 ships", until: "RISA-9", hub: true };
  /** A sync of attic, which has no row, its copy COPY; LIFTING: holdStep marks its lift begun meanwhile. */
  const sync = (/** @type {string} */ name, /** @type {boolean} */ lifting) => {
    const file = join(root, `${name}.json`);
    writeFileSync(file, JSON.stringify({ paused: COPY }));
    const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
      const out = opts.hub(op, args);
      if (op === "records.list" && lifting) updateState(file, (s) => void (s.pauseLifting = T0));
      return out;
    };
    const env = { ...process.env, RISA_HUB_URL: url };
    const lines = syncPause({
      state: file,
      project: "attic",
      machine: "galley",
      env,
      follower: false,
      opts: { ...opts, hub },
    });
    return { lines, state: readState(file) };
  };

  it("leaves the copy and its lift to holdStep, saying nothing", () => {
    const { lines, state } = sync("lifting", true);
    expect(lines).not.toContain(HUB_RESUMED);
    expect(state).toMatchObject({ paused: COPY, pauseLifting: T0 });
  });

  it("with no lift begun, clears the copy as before", () => {
    const { lines, state } = sync("plain", false);
    expect(lines).toContain(HUB_RESUMED);
    expect(state.paused).toBeNull();
  });
});

describe("standing and pauseText", () => {
  const row = { at: T0, why: "a" };
  const unsent = { at: T1, why: "b" };
  it("the row stands over an unsent pause, but not one with until over one without", () => {
    expect(standing(row, unsent)).toBe(row);
    expect(standing({ ...row, until: "RISA-1" }, unsent)).toBe(unsent);
    expect(standing({ ...row, until: "RISA-1" }, { ...unsent, until: "RISA-2" }).until).toBe("RISA-1");
    expect(standing(null, unsent)).toBe(unsent);
    expect(standing(row, null)).toBe(row);
    expect(standing(null, null)).toBeNull();
  });

  it("describes a pause with and without who and where", () => {
    expect(pauseText({ why: "" }, null)).toBe("paused: by hand");
    expect(pauseText({ why: "freeze" }, "3 min")).toBe("paused, 3 min ago: freeze");
    expect(pauseText({ why: "freeze", by: "bo", machine: "galley" }, "3 min")).toBe(
      "paused, 3 min ago by bo on galley: freeze",
    );
    expect(pauseText({ why: "freeze", by: "by hand", machine: "galley" })).toBe(
      "paused by hand on galley: freeze",
    );
  });
});
