// What a role gets, through the door (describe.ts, RISA-4803): the model on each occasion, today's
// disagreements included, and which fact wins.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup } from "../test-support/test-temp.mjs";
import { describe as describeRole, flagsChangeModel } from "./door.ts";

/** @typedef {import("./door.ts").RoleFacts} Facts */
/** @type {(role: string, when: Facts["when"], facts?: Omit<Facts, "when">) => string | undefined} */
const claude = (role, when, facts = {}) => describeRole(role, { when, ...facts }).model.claude;
/** @type {(role: string, when: Facts["when"], facts?: Omit<Facts, "when">) => string | undefined} */
const codex = (role, when, facts = {}) => describeRole(role, { when, ...facts }).model.codex;
/** @type {(model?: string) => Facts["recorded"]} */
const ran = (model) => ({ provider: "claude", model });

describe("a role's model", () => {
  it.each(
    /** @type {[string, Facts["when"], string | undefined][]} */ ([
      ["prd", "open", "opus"],
      ["prd", "reopen", "opus"],
      ["prd", "rotate", "opus"],
      ["plan", "open", "opus"],
      ["plan", "rotate", "opus"],
      ["hotfix", "open", "opus"],
      ["hotfix", "reopen", "opus"],
      ["slice", "open", "opus"],
      ["slice", "reopen", "opus"],
      ["coordinator", "reopen", "opus"],
      ["tender", "reopen", "sonnet"],
      ["inbox", "open", "sonnet"],
      ["helper", "open", "haiku"],
      ["fleet-brief", "job", "sonnet"],
      ["changelog", "job", "sonnet"],
      ["wake", "job", "opus"],
      ["planner", "job", "opus"],
      ["skeptic", "job", "opus"],
    ]),
  )("%s, %s: %s with nothing else to go by", (role, when, model) => {
    expect(claude(role, when)).toBe(model);
  });

  it("keeps each pair of answers today's programs give", () => {
    // A review as a job, and the lander's.
    expect([claude("review", "job"), claude("review", "request")]).toEqual(["opus", "sonnet"]);
    // No role and no recorded model: a job, a session opened again.
    expect([claude("side", "job"), claude("backlog", "reopen")]).toEqual(["sonnet", "opus"]);
    // A role with no job model of its own is a plain job.
    expect([claude("slice", "job"), claude("orchestrator", "job")]).toEqual(["sonnet", "sonnet"]);
    // A task, started and opened again.
    expect([claude("task", "request"), claude("task", "reopen")]).toEqual(["sonnet", "opus"]);
    expect([claude("backlog", "request"), claude("researcher", "request")]).toEqual(["opus", "opus"]);
    // A backlog session with none recorded, opened again and rotated; a recovery session.
    expect([claude("backlog", "reopen"), claude("backlog", "rotate")]).toEqual(["opus", undefined]);
    expect(claude("recovery", "reopen")).toBeUndefined();
  });

  it("goes on with the recorded model where that counts, and never where it doesn't", () => {
    const recorded = ran("fable");
    for (const role of ["prd", "hotfix", "backlog", "recovery"])
      expect(claude(role, "reopen", { recorded }), role).toBe("fable");
    for (const role of ["prd", "backlog", "plan"])
      expect(claude(role, "rotate", { recorded }), role).toBe("fable");
    for (const role of ["plan", "coordinator"])
      expect(claude(role, "reopen", { recorded }), role).toBe("opus");
    for (const role of ["tender", "inbox"]) expect(claude(role, "reopen", { recorded }), role).toBe("sonnet");
    // Another provider's model is none of this one's.
    expect(claude("prd", "rotate", { recorded: { provider: "codex", model: "gpt-test" } })).toBe("opus");
  });

  it("takes the row's flags: each review its own, the planner's behind its recorded model on a rotation", () => {
    const by = (/** @type {string} */ flag) => ({ flags: ["builder", flag] });
    const all = (/** @type {string} */ flag) => [
      claude("plan", "open", by(flag)),
      claude("skeptic", "job", by(flag)),
      claude("review", "job", by(flag)),
    ];
    expect(all("design-fable")).toEqual(["fable", "fable", "fable"]);
    expect(all("skeptic-fable")).toEqual(["opus", "fable", "fable"]);
    expect(all("plan-skeptic-fable")).toEqual(["opus", "fable", "opus"]);
    expect(all("code-skeptic-fable")).toEqual(["opus", "opus", "fable"]);
    expect(all("design")).toEqual(["opus", "opus", "opus"]);
    expect(claude("plan", "rotate", by("design-fable"))).toBe("fable");
    expect(claude("plan", "rotate", { ...by("design-fable"), recorded: ran("sonnet") })).toBe("sonnet");
    expect(["design-fable", "code-skeptic-fable", "standing"].map((f) => flagsChangeModel([f]))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("takes the setting: the inbox's, the tender's, and on a lander row the orchestrator's over the recorded one", () => {
    for (const role of ["inbox", "tender"])
      expect(claude(role, "reopen", { configured: "haiku" })).toBe("haiku");
    const facts = { configured: "haiku", recorded: ran("fable") };
    expect(claude("prd", "reopen", { ...facts, flags: ["lander"] })).toBe("haiku");
    expect(claude("prd", "reopen", { flags: ["lander"], recorded: ran("fable") })).toBe("opus");
    expect(claude("prd", "reopen", facts)).toBe("fable");
  });

  it("counts the machine's Claude entry for a job alone, over the model asked for, and a Codex entry's always", () => {
    const own = /** @type {const} */ ({ cli: "claude", model: "haiku" });
    expect(claude("skeptic", "job", { machine: own, asked: "fable" })).toBe("haiku");
    expect(claude("skeptic", "job", { machine: { cli: "claude" }, asked: "fable" })).toBe("fable");
    expect(claude("orchestrator", "reopen", { machine: own })).toBe("opus");
    const other = /** @type {const} */ ({ cli: "codex", model: "gpt-test" });
    for (const [role, when] of /** @type {const} */ ([
      ["skeptic", "job"],
      ["plan", "open"],
      ["prd", "rotate"],
    ])) {
      expect(codex(role, when, { machine: other }), role).toBe("gpt-test");
      expect(codex(role, when), role).toBeUndefined();
    }
    const recorded = /** @type {const} */ ({ provider: "codex", model: "gpt-old" });
    expect(codex("prd", "reopen", { recorded })).toBe("gpt-old");
    expect(codex("prd", "reopen", { recorded, machine: other })).toBe("gpt-test");
  });

  it("throws on a role it doesn't know", () => {
    expect(() => describeRole("toString", { when: "open" })).toThrow(/no role or kind "toString"/);
  });
});

describe("role.ts, for shell callers", () => {
  const role = (/** @type {string[]} */ ...args) =>
    runGroup(process.execPath, [join(import.meta.dirname, "role.ts"), ...args], { encoding: "utf8" });

  it("prints the model per provider, and exits 2 on a bad role, occasion or list", () => {
    const flagged = role("review", "--when", "job", "--flags", '["code-skeptic-fable"]');
    expect([flagged.status, flagged.stdout]).toEqual([0, "model_claude=fable\n"]);
    for (const bad of [["nobody", "--when", "open"], ["prd"], ["prd", "--when", "open", "--flags", "x"]]) {
      const r = role(...bad);
      expect([r.status, r.stdout]).toEqual([2, ""]);
      expect(r.stderr).not.toBe("");
    }
  });
});
