// The fleet's account mode on the hub (fleet-mode.ts, RISA-2660), on one fresh hub for the file, reached
// through hubCall's child. All names are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import {
  FLEET_KEY,
  KEEP_MS,
  KIND,
  fleetLock,
  fleetModeNow,
  forgetFleetMode,
  readFleetMode,
  setFleetMode,
} from "./fleet-mode.ts";

const T0 = "2026-12-01T09:00:00.000Z";
const root = tempDir("fleet-mode-");
let url = "";
let dropHub = async () => {};
/** @type {any} */
let opts;
/** @type {NodeJS.ProcessEnv} */
let env;
let calls = 0;

beforeAll(async () => {
  ({ url, drop: dropHub } = await freshHub(join(root, "hub")));
  env = {
    ...process.env,
    RISA_HUB_URL: url,
    // Read at each call: the runner raises the connect's wait as a case starts, and again after its
    // beforeEach hooks (test-runner.ts), so a copy would hold an older one (RISA-5615).
    get RISA_HUB_CONNECT_SECS() {
      return process.env.RISA_HUB_CONNECT_SECS;
    },
  };
  opts = {
    hub: (/** @type {string} */ op, /** @type {any} */ args) => {
      calls++;
      return hubCall(op, args, { env });
    },
    // Shown: a hub that didn't serve fails the case, and this line alone says why (RISA-5615).
    log: (/** @type {string} */ line) => console.error(line),
    dir: join(root, "cache"),
  };
}, scaledWait(BASE.hookTimeout));
beforeEach(() => forgetFleetMode());
afterAll(() => dropHub());
afterAll(() => removeTemp(root));

const down = () => {
  throw new HubDown("no answer");
};

describe("the fleet's account mode", () => {
  it("reads null with no row, and with no hub configured", () => {
    expect(readFleetMode(opts)).toBeNull();
    expect(fleetModeNow(env, opts)).toBeNull();
    expect(fleetLock(env, opts)).toBeNull();
    const none = { ...process.env, RISA_HUB_URL: "", RISA_MACHINE_CONFIG: "" };
    expect(fleetModeNow(none)).toBeNull();
    expect(fleetLock(none)).toBeNull();
  });

  it("reads back what was set", () => {
    const row = { mode: "round-robin", why: "even them out", by: { machine: "galley" }, at: T0 };
    setFleetMode(/** @type {any} */ (row), opts);
    expect(readFleetMode(opts)).toEqual(row);
    expect(fleetLock(env, opts)).toBeNull();
    const lock = { mode: "fleet-locked", account: "personal", why: "drain it", by: null, at: T0 };
    setFleetMode(/** @type {any} */ (lock), opts);
    expect(fleetModeNow(env, opts)).toEqual(lock);
    expect(fleetLock(env, opts)).toBe("personal");
  });

  it("a hub that can't serve reads unread", () => {
    // Its own cache folder: a down hub is left alone for a while, by folder.
    const o = { ...opts, hub: down, dir: join(root, "cache-down") };
    expect(fleetModeNow(env, o)).toBe("unread");
    expect(fleetLock(env, o)).toBe("unread");
    expect(() => readFleetMode(o)).toThrow(/can't serve/);
  });

  it("refuses to write a row that isn't a mode, and throws on a malformed one", () => {
    for (const bad of [
      { mode: "sideways", why: "x", at: T0 },
      { mode: "fleet-locked", why: "x", at: T0 },
      { mode: "balanced", account: "work", why: "x", at: T0 },
    ])
      expect(() => setFleetMode(/** @type {any} */ (bad), opts)).toThrow(/not an account mode/);
    opts.hub("records.put", { kind: KIND, key: FLEET_KEY, record: { mode: "sideways" }, at: T0 });
    expect(() => readFleetMode(opts)).toThrow(/can't be read/);
    expect(() => fleetModeNow(env, opts)).toThrow(/can't be read/);
    setFleetMode({ mode: "balanced", why: "back", at: T0 }, opts);
  });

  it("keeps a read for a while in the process, and a set forgets it", () => {
    const t = Date.parse(T0);
    setFleetMode({ mode: "balanced", why: "back", at: T0 }, opts);
    expect(fleetModeNow(env, { now: t, log: opts.log, dir: opts.dir })).toMatchObject({ mode: "balanced" });
    // Written behind this process's back: the kept answer stands until it is old.
    opts.hub("records.put", {
      kind: KIND,
      key: FLEET_KEY,
      record: { mode: "round-robin", why: "x", at: T0 },
      at: T0,
    });
    const at = (/** @type {number} */ now) => fleetModeNow(env, { now, log: opts.log, dir: opts.dir });
    expect(at(t + KEEP_MS - 1)).toMatchObject({ mode: "balanced" });
    expect(at(t + KEEP_MS)).toMatchObject({ mode: "round-robin" });
    setFleetMode({ mode: "machine-locked", why: "y", at: T0 }, opts);
    expect(at(t + KEEP_MS + 1)).toMatchObject({ mode: "machine-locked" });
    expect(calls).toBeGreaterThan(0);
  });
});
