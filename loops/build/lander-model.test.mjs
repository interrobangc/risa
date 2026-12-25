// The orchestrator's model (lander-model.ts) and its two keys: the project's `lander.model`
// (config.ts) and the machine's `sessions.landerModel` (machine.ts). Configs are temp files.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../config/config.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { landerSetting, orchestratorModel } from "./lander-model.ts";
import { MachineConfigError, landerModelOf, loadMachineConfig } from "../config/machine.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const FLAGGED = { topic: "crust", flags: ["standing", "lander"] };
const PLAIN = { topic: "crust", flags: ["standing"] };
const project = (/** @type {string} */ model) => ({ lander: { model } });
const machine = (/** @type {string} */ landerModel) => ({ repos: [], path: "", sessions: { landerModel } });

describe("orchestratorModel", () => {
  it("on a flagged row: the project's key, else the machine's, else opus; over the record's model", () => {
    const record = { model: "opus" };
    expect(
      orchestratorModel({ when: "reopen", row: FLAGGED, config: project("sonnet"), machine: null, record }),
    ).toBe("sonnet");
    expect(
      orchestratorModel({
        when: "reopen",
        row: FLAGGED,
        config: project("sonnet"),
        machine: machine("haiku"),
        record,
      }),
    ).toBe("sonnet");
    expect(
      orchestratorModel({ when: "reopen", row: FLAGGED, config: {}, machine: machine("haiku"), record }),
    ).toBe("haiku");
    expect(
      orchestratorModel({
        when: "reopen",
        row: FLAGGED,
        config: {},
        machine: null,
        record: { model: "sonnet" },
      }),
    ).toBe("opus");
    expect(
      orchestratorModel({
        when: "reopen",
        row: { lander: true },
        config: project("sonnet"),
        machine: null,
        record: null,
      }),
    ).toBe("sonnet");
  });

  it("a wave handed back is finished on opus, whatever the keys, the saved model and the flag say", () => {
    const back = { model: "sonnet", landerBack: 2 };
    for (const row of [FLAGGED, PLAIN])
      for (const [config, mach] of [
        [project("sonnet"), null],
        [{}, machine("sonnet")],
        [project("sonnet"), machine("haiku")],
      ])
        expect(
          orchestratorModel({
            when: "reopen",
            row,
            config,
            machine: /** @type {any} */ (mach),
            record: back,
          }),
        ).toBe("opus");
    expect(
      orchestratorModel({
        when: "reopen",
        row: FLAGGED,
        config: project("sonnet"),
        machine: null,
        record: { model: "sonnet" },
      }),
    ).toBe("sonnet");
  });

  it("a row without the flag, or none, or no config: the record's model, else opus, whatever the keys", () => {
    for (const row of [PLAIN, null]) {
      expect(
        orchestratorModel({
          when: "reopen",
          row,
          config: project("sonnet"),
          machine: machine("haiku"),
          record: { model: "fable" },
        }),
      ).toBe("fable");
      expect(
        orchestratorModel({
          when: "reopen",
          row,
          config: project("sonnet"),
          machine: machine("haiku"),
          record: null,
        }),
      ).toBe("opus");
    }
    expect(
      orchestratorModel({
        when: "reopen",
        row: FLAGGED,
        config: null,
        machine: null,
        record: { model: "fable" },
      }),
    ).toBe("opus");
  });
});

describe("landerSetting", () => {
  it("is the setting's model on a lander's row, the role's usual one too, and none where it doesn't count", () => {
    for (const model of ["sonnet", "opus"]) {
      const set = { config: project(model), machine: null };
      expect(landerSetting({ ...set, row: FLAGGED, record: null })).toBe(model);
      expect(landerSetting({ ...set, row: PLAIN, record: null })).toBeUndefined();
      expect(landerSetting({ ...set, row: FLAGGED, record: { landerBack: 2 } })).toBeUndefined();
    }
    expect(landerSetting({ row: FLAGGED, config: {}, machine: null, record: null })).toBeUndefined();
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
