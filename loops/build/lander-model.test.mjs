// The orchestrator's model (lander-model.ts) and its two keys: the project's `lander.model`
// (config.ts) and the machine's `sessions.landerModel` (machine.ts). Configs are temp files.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../config/config.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { settingFacts } from "./lander-model.ts";
import { MachineConfigError, landerModelOf, loadMachineConfig } from "../config/machine.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const FLAGGED = { topic: "crust", flags: ["standing", "lander"] };
const PLAIN = { topic: "crust", flags: ["standing"] };
const project = (/** @type {string} */ model) => ({ lander: { model } });
const machine = (/** @type {string} */ landerModel) => ({ repos: [], path: "", sessions: { landerModel } });

describe("settingFacts", () => {
  const ran = { model: "haiku" };
  const flags = ["standing", "lander"];

  it("names the project's key, else the machine's, beside the lander row's flags", () => {
    const row = FLAGGED;
    expect(settingFacts({ row, config: project("sonnet"), machine: machine("haiku"), record: ran })).toEqual({
      flags,
      configured: "sonnet",
      record: ran,
    });
    expect(settingFacts({ row, config: null, machine: machine("haiku"), record: ran }).configured).toBe(
      "haiku",
    );
    // As lander.ts reads a row, too.
    const as = settingFacts({
      row: { lander: true },
      config: project("sonnet"),
      machine: null,
      record: null,
    });
    expect(as.flags).toEqual(["lander"]);
  });

  it("with neither key set a lander row is as any other, its other flags kept", () => {
    const row = { flags: ["lander: nightly", "builder-fable"] };
    expect(settingFacts({ row, config: {}, machine: null, record: ran })).toEqual({
      flags: ["builder-fable"],
      record: ran,
    });
  });

  it("a row not read, or a lander's whose config didn't load, says nothing: null, never no flags", () => {
    expect(settingFacts({ row: null, config: project("sonnet"), record: ran })).toEqual({
      flags: null,
      record: ran,
    });
    expect(settingFacts({ row: FLAGGED, config: null, machine: null, record: ran }).flags).toBeNull();
    expect(settingFacts({ row: PLAIN, config: null, machine: null, record: ran }).flags).toEqual([
      "standing",
    ]);
  });

  it("a wave handed back sets the row, the key and the saved model aside, but not a model asked for", () => {
    const back = (/** @type {any} */ more) =>
      settingFacts({
        row: FLAGGED,
        config: project("sonnet"),
        machine: null,
        record: { model: "sonnet", landerBack: 2, ...more },
      });
    expect(back({})).toEqual({ flags: [], record: null });
    expect(back({ modelBy: "asked" })).toMatchObject({ flags: [], record: { model: "sonnet" } });
  });
});

describe("the keys", () => {
  it("a project's lander.model loads as a name and is refused as a list", () => {
    const dir = testTempDir("lander-model-");
    const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const write = (/** @type {unknown} */ model) => {
      const f = join(dir, `risa-${typeof model}.json`);
      writeFileSync(f, JSON.stringify({ ...base, lander: { model } }));
      return f;
    };
    expect(loadConfig({ path: write("sonnet") }).config.lander).toEqual({ model: "sonnet" });
    expect(() => loadConfig({ path: write(["sonnet"]) })).toThrow(ConfigError);
  });

  it("a machine's sessions.landerModel loads as a name; a list or a space is refused as inboxModel is", () => {
    const dir = testTempDir("lander-model-");
    let n = 0;
    const file = (/** @type {unknown} */ raw) => {
      const f = join(dir, `machine-${n++}.json`);
      writeFileSync(f, JSON.stringify(raw));
      return f;
    };
    const loaded = loadMachineConfig({ path: file({ repos: [], sessions: { landerModel: "sonnet" } }) });
    expect(landerModelOf(loaded)).toBe("sonnet");
    expect(
      landerModelOf(loadMachineConfig({ path: file({ repos: [], sessions: { inboxModel: "opus" } }) })),
    ).toBe(undefined);
    for (const landerModel of [["sonnet"], "claude sonnet"]) {
      const bad = () => loadMachineConfig({ path: file({ repos: [], sessions: { landerModel } }) });
      expect(bad).toThrow(MachineConfigError);
      expect(bad).toThrow("sessions.landerModel: must be a model name (letters, digits, . _ : -)");
    }
  });
});
