// The one choice of a start's program (program-choice.ts): its order, its refusals, and a third
// program, the parrot, known from its one file in a copy of loops/. All models are fictional.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { PARROT } from "../test-support/parrot-fixture.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { modelProblems, programFor, startRefusal } from "./program-choice.ts";

const machine = (/** @type {Record<string, unknown>} */ agents, sessions = {}) =>
  /** @type {any} */ ({ repos: [], path: "/m.json", agents, sessions });
const GPT = "gpt-test";

describe("programFor", () => {
  it("is the default program with nothing set, and with a role the machine doesn't name", () => {
    expect(programFor({ role: "skeptic" })).toEqual({ cli: "claude" });
    expect(programFor({ role: null, machine: machine({ review: { model: GPT } }) })).toEqual({
      cli: "claude",
    });
  });

  it("follows the machine's entry: a model alone, a cli alone, both, and its effort", () => {
    const of = (/** @type {unknown} */ entry) =>
      programFor({ role: "review", machine: machine({ review: entry }) });
    expect(of({ model: GPT, effort: "high" })).toEqual({ cli: "codex", model: GPT, effort: "high" });
    expect(of({ cli: "claude" })).toEqual({ cli: "claude" });
    expect(of({ cli: "codex", model: GPT })).toEqual({ cli: "codex", model: GPT });
    expect(of({ model: "opus" })).toEqual({ cli: "claude", model: "opus" });
  });

  it("puts an asked model above the entry, and leaves the entry's effort to the entry's program", () => {
    const m = machine({ review: { model: GPT, effort: "high" } });
    expect(programFor({ role: "review", asked: "sonnet", machine: m })).toEqual({
      cli: "claude",
      model: "sonnet",
    });
    expect(programFor({ role: "review", asked: "gpt-other", machine: m })).toEqual({
      cli: "codex",
      model: "gpt-other",
      effort: "high",
    });
    expect(programFor({ role: null, asked: GPT })).toEqual({ cli: "codex", model: GPT });
  });

  it("keeps a record's program above an asked model and the entry; a record naming none is the default one's", () => {
    const m = machine({ review: { model: GPT } });
    expect(programFor({ role: "review", asked: "opus", recorded: { cli: "codex" }, machine: m })).toEqual({
      cli: "codex",
      model: GPT,
    });
    expect(programFor({ role: "review", asked: GPT, recorded: {}, machine: m })).toEqual({ cli: "claude" });
  });

  it("refuses an asked model nobody runs, by name, and an entry whose model isn't its cli's, by role", () => {
    expect(() => programFor({ role: "review", asked: "warble-3" })).toThrow('"warble-3"');
    const wrong = machine({ planner: { cli: "claude", model: GPT } });
    expect(() => programFor({ role: "planner", machine: wrong })).toThrow("agents.planner");
    expect(() => programFor({ role: "skeptic", machine: wrong })).not.toThrow();
  });
});

describe("startRefusal", () => {
  it("goes on without a refused entry where the start's program is settled: a record's, an asked model's", () => {
    const machine = /** @type {any} */ ({
      repos: [],
      path: "",
      agents: { "topic-planner": { model: "warble-3" } },
    });
    const role = "topic-planner";
    expect(programFor({ role, recorded: { cli: "codex" }, machine })).toEqual({ cli: "codex" });
    expect(programFor({ role, asked: "sonnet", machine })).toEqual({ cli: "claude", model: "sonnet" });
    expect(() => programFor({ role, machine })).toThrow("warble-3");
  });

  it("refuses the tender on Codex for its tool list, a terminal start there, and nothing on the default program", () => {
    expect(startRefusal({ cli: "codex", kind: "tender" })).toContain("a list of tools");
    expect(startRefusal({ cli: "codex", kind: "hotfix" })).toBeNull();
    expect(startRefusal({ cli: "codex", kind: "hotfix", terminal: true })).toContain("background only");
    for (const kind of ["tender", "hotfix", "backlog", null])
      expect(startRefusal({ cli: "claude", kind, terminal: true })).toBeNull();
  });
});

describe("the machine check's models", () => {
  it("names an entry's model nobody runs, one that isn't its cli's, and a sessions model nobody runs", () => {
    const { problems } = modelProblems(
      machine(
        { skeptic: { model: "warble-3" }, review: { cli: "codex", model: "opus" }, slice: { model: GPT } },
        { inboxModel: "sonnet", landerModel: "warble-4" },
      ),
    );
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain("agents.skeptic");
    expect(problems[1]).toContain("agents.review");
    expect(problems[2]).toContain("sessions.landerModel");
  });

  it("notes an entry with no cli, and says nothing of one that names it", () => {
    const { problems, notes } = modelProblems(
      machine({ slice: { model: GPT }, review: { cli: "codex", model: GPT } }),
    );
    expect(problems).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("agents.slice");
  });
});

describe("a third agent program", () => {
  it("is chosen for the model its one file names, asked or in an entry", () => {
    const repo = testTempDir("program-choice-");
    copyLoops(repo, { roots: ["loops/sessions/program-choice.ts"] });
    writeFileSync(join(repo, "loops", "providers", "adapters", "parrot.ts"), PARROT);
    const mod = pathToFileURL(join(repo, "loops", "sessions", "program-choice.ts")).href;
    const script = `
import { programFor } from ${JSON.stringify(mod)};
const machine = { repos: [], path: "/m.json", agents: { slice: { model: "squawk" } } };
console.log(JSON.stringify([programFor({ role: null, asked: "squawk" }), programFor({ role: "slice", machine })]));`;
    const r = runShort(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      cwd: repo,
    });
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual([
      { cli: "parrot", model: "squawk" },
      { cli: "parrot", model: "squawk" },
    ]);
  });
});
