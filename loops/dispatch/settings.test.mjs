// The settings changed from any shell (settings.ts, RISA-5075): each change is stored where the tick reads it
// and logged once.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { setAllowance, setCap, setWaveGo, setWaveMin } from "./settings.ts";
import { pathsOf } from "./state.ts";

let main = "";
/** @type {ReturnType<typeof pathsOf>} */
let p;
/** @type {string[]} */
let logged = [];
const log = (/** @type {string[]} */ lines) => void logged.push(...lines);

beforeEach(() => {
  main = testTempDir("dispatch-settings-");
  execFileSync("git", ["init", "-q", main]);
  p = pathsOf(main, { RISA_NOTICES_DIR: join(main, "notices") });
  logged = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("a setting changed from a shell", () => {
  const go = { by: "user", why: "one small wave" };
  for (const [name, file, set, back] of /** @type {const} */ ([
    ["the cap", "cap", () => setCap(p, "3", log), () => setCap(p, "default", log)],
    ["the wave minimum", "waveMin", () => setWaveMin(p, "5", log), () => setWaveMin(p, "default", log)],
    ["the allowance", "allow", () => setAllowance(p, "bread", log), () => setAllowance(p, "none", log)],
  ]))
    it(`${name} is stored and logged once, and once more when taken back`, () => {
      set();
      expect(logged).toHaveLength(1);
      expect(readFileSync(p[file], "utf8").trim()).not.toBe("");
      back();
      expect(logged).toHaveLength(2);
      expect(existsSync(p[file])).toBe(false);
    });

  it("a wave's go is stored and logged once, taken back once, and a second taking back says there was none", () => {
    setWaveGo(p, "bread", go, log);
    expect(logged).toHaveLength(1);
    expect(readFileSync(join(p.waveGo, "bread.json"), "utf8")).toContain(go.why);
    setWaveGo(p, "bread", { ...go, why: "none" }, log);
    setWaveGo(p, "bread", { ...go, why: "none" }, log);
    expect(logged.slice(1)).toEqual(["bread: its wave go is taken back", "bread: had no wave go"]);
  });
});
