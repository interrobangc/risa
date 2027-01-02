// The one choice of a session's model and program (start-choice.ts, RISA-5259): what was asked for stays, then
// the row's, then what it ran on, then the role's usual one; a restart and a hand-over choose the same.
import { describe, expect, it } from "vitest";
import { Refusal } from "../providers/door.ts";
import { namedModel } from "./named-model.ts";
import { startChoice } from "./start-choice.ts";

/** @typedef {import("./start-choice.ts").StartAsk} StartAsk */
const prd = (/** @type {Partial<StartAsk>} */ ask) => startChoice({ kind: "prd", when: "reopen", ...ask });
const machine = (/** @type {any} */ agents) => /** @type {any} */ ({ repos: [], path: "", agents });
const CODEX = machine({ orchestrator: { cli: "codex", model: "gpt-role", effort: "high" } });
const asked = /** @type {const} */ ("asked");
const row = /** @type {const} */ ("row");

describe("startChoice", () => {
  it("goes by the first of: asked now, asked before, the row's, what it ran on, the usual one", () => {
    const ran = { model: "haiku", modelBy: asked };
    const flags = ["builder-fable"];
    expect(prd({ asked: "sonnet", record: ran, flags })).toEqual({
      cli: "claude",
      model: "sonnet",
      by: "asked",
    });
    expect(prd({ record: ran, flags })).toEqual({ cli: "claude", model: "haiku", by: "asked" });
    expect(prd({ record: { model: "haiku" }, flags })).toEqual({ cli: "claude", model: "fable", by: "row" });
    expect(prd({ record: { model: "haiku" } })).toEqual({ cli: "claude", model: "haiku" });
    expect(prd({})).toEqual({ cli: "claude", model: "opus" });
  });

  it("answers a start, a restart and a hand-over alike", () => {
    for (const ask of [
      { record: { model: "haiku", modelBy: asked }, flags: ["builder-fable"] },
      { record: { model: "haiku" } },
      { record: { model: "fable", modelBy: row }, flags: [] },
    ]) {
      const [open, reopen, rotate] = /** @type {const} */ (["open", "reopen", "rotate"]).map((when) =>
        prd({ ...ask, when }),
      );
      expect(reopen).toEqual(rotate);
      expect(open).toEqual(rotate);
    }
  });

  it("leaves the row's model when its flag is gone, and keeps it, mark and all, when the row didn't read", () => {
    const record = { model: "fable", modelBy: row };
    expect(prd({ record, flags: [] })).toEqual({ cli: "claude", model: "opus" });
    expect(prd({ record, flags: null })).toEqual({ cli: "claude", model: "fable", by: "row" });
  });

  it("keeps another program's model the row had set, over the machine's entry, when the row didn't read", () => {
    const record = { cli: "codex", model: "gpt-lander", modelBy: row };
    const kept = { cli: "codex", model: "gpt-lander", by: "row" };
    expect(prd({ record, flags: null, machine: CODEX })).toEqual(kept);
    expect(prd({ record, flags: [], machine: CODEX })).toMatchObject({ model: "gpt-role" });
  });

  it("takes the program with the model: asked for, or the row's, over the machine's entry", () => {
    expect(prd({ asked: "gpt-test", machine: null })).toEqual({
      cli: "codex",
      model: "gpt-test",
      by: "asked",
    });
    expect(prd({ record: { cli: "codex", model: "gpt-old", modelBy: asked }, machine: CODEX })).toEqual({
      cli: "codex",
      model: "gpt-old",
      by: "asked",
    });
    expect(
      prd({ record: { cli: "codex", model: "gpt-old" }, flags: ["builder-fable"], machine: CODEX }),
    ).toEqual({
      cli: "claude",
      model: "fable",
      by: "row",
    });
  });

  it("leaves the program it ran on once the machine's setting for its role names another (RISA-4383)", () => {
    const codex = { cli: "codex", model: "gpt-old" };
    const usual = { cli: "claude", model: "opus" };
    expect(prd({ record: codex, machine: machine({}) })).toEqual(usual);
    expect(prd({ record: codex, machine: machine({ orchestrator: { cli: "claude" } }) })).toEqual(usual);
    expect(prd({ record: { model: "haiku" }, machine: CODEX })).toEqual({
      cli: "codex",
      model: "gpt-role",
      effort: "high",
    });
    // Nothing says it moved: no config read, an entry that is refused, a kind no entry can name.
    expect(prd({ record: codex, machine: null })).toMatchObject(codex);
    const refused = machine({ orchestrator: { cli: "claude", model: "gpt-role" } });
    expect(prd({ record: codex, machine: refused })).toMatchObject(codex);
    expect(prd({ kind: "hotfix", record: codex, machine: machine({}) })).toMatchObject(codex);
  });

  it("starts a row's builder or planner on Codex by its flag alone, over what it ran on and a Claude machine (RISA-6374)", () => {
    const ran = { record: { cli: "claude", model: "opus" }, machine: null };
    expect(prd({ ...ran, flags: ["builder", "builder-codex"] })).toMatchObject({ cli: "codex", by: "row" });
    expect(startChoice({ kind: "plan", when: "open", flags: ["planner-codex"] })).toMatchObject({
      cli: "codex",
      by: "row",
    });
    // The flag taken off: back to the role's usual model.
    const was = { cli: "codex", model: "gpt-6.3-astra", modelBy: row };
    expect(prd({ record: was, flags: ["builder"], machine: null }).cli).toBe("claude");
  });

  it("starts a session that never ran, or whose row's flag is gone, on the machine's entry for its role", () => {
    const usual = { cli: "codex", model: "gpt-role", effort: "high" };
    expect(prd({ machine: CODEX })).toEqual(usual);
    expect(prd({ record: { model: "fable", modelBy: row }, flags: [], machine: CODEX })).toEqual(usual);
  });

  it("reads the machine config only where its entry can count", () => {
    const never = () => {
      throw new Error("read");
    };
    prd({ asked: "sonnet", machine: never });
    prd({ record: { model: "haiku", modelBy: asked }, machine: never });
    prd({ flags: ["builder-fable"], machine: never });
    expect(() => prd({ machine: never })).toThrow("read");
  });

  it("refuses a model no program runs", () => {
    expect(() => prd({ asked: "warble-3" })).toThrow(Refusal);
  });

  it("holds the coordinator to its own model, whatever it ran on; a tender to its setting", () => {
    const of = (/** @type {StartAsk} */ ask) => startChoice(ask).model;
    const usual = of({ kind: "coordinator", when: "open" });
    const other = usual === "haiku" ? "sonnet" : "haiku";
    expect(of({ kind: "coordinator", when: "reopen", record: { model: other, modelBy: asked } })).toBe(usual);
    expect(of({ kind: "tender", when: "reopen", configured: other, record: { model: "sonnet" } })).toBe(
      other,
    );
  });
});

describe("namedModel", () => {
  it("takes a model its program can start that kind on, and refuses every other before anything is started", () => {
    for (const kind of ["prd", "plan", "backlog", "hotfix"])
      for (const model of ["sonnet", "gpt-test"]) expect(() => namedModel(kind, model)).not.toThrow();
    expect(() => namedModel("prd", "warble-3")).toThrow("warble-3");
    // Each of these always goes back to its own model, so a named one would be dropped in silence.
    for (const kind of ["tender", "coordinator", "inbox", "recovery", "task"])
      expect(() => namedModel(kind, "sonnet"), kind).toThrow(Refusal);
  });
});
