// What a role gets, through the door (describe.ts, RISA-4803): the model on each occasion, today's
// disagreements included, and which fact wins; its limits, tools, settings and names.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup } from "../test-support/test-temp.mjs";
import { namesOf } from "../config/names.ts";
import {
  countsAs,
  describe as describeRole,
  flagsChangeModel,
  isRole,
  kindOfName,
  nameOf,
  readName,
  roleOfSession,
  stepsUpTo,
  topicOfName,
} from "./door.ts";

/** @typedef {import("./door.ts").RoleFacts} Facts */
/** @type {(role: string, when: Facts["when"], facts?: Omit<Facts, "when">) => string | undefined} */
const claude = (role, when, facts = {}) => describeRole(role, { when, ...facts }).model.claude;
/** @type {(role: string, when: Facts["when"], facts?: Omit<Facts, "when">) => string | undefined} */
const codex = (role, when, facts = {}) => describeRole(role, { when, ...facts }).model.codex;
/** @type {(model?: string) => Facts["recorded"]} */
const ran = (model) => ({ provider: "claude", model });

describe("a role's model", () => {
  it("keeps each pair of answers today's programs give", () => {
    // A review as a job, and the lander's.
    expect([claude("review", "job"), claude("review", "request")]).toEqual([undefined, "sonnet"]);
    // No role and no recorded model: a job, a session opened again.
    expect([claude("side", "job"), claude("backlog", "reopen")]).toEqual(["sonnet", "opus"]);
    // A role with no job model of its own is a plain job.
    expect([claude("slice", "job"), claude("orchestrator", "job")]).toEqual(["sonnet", "sonnet"]);
    expect([claude("backlog", "request"), claude("researcher", "request")]).toEqual(["opus", "opus"]);
    // A recovery session with none recorded.
    expect(claude("recovery", "reopen")).toBeUndefined();
  });

  it("steps a slice up from any model but the one it is opened again on", () => {
    const again = claude("slice", "reopen");
    expect([stepsUpTo("slice", "sonnet"), stepsUpTo("slice", "opus")]).toEqual(["opus", null]);
    for (const model of ["sonnet", "opus"]) expect(stepsUpTo("slice", model) === null).toBe(model === again);
  });

  it("goes on with the recorded model where that counts, and never where it doesn't", () => {
    const recorded = ran("fable");
    for (const role of ["prd", "hotfix", "backlog", "recovery"])
      expect(claude(role, "reopen", { recorded }), role).toBe("fable");
    for (const role of ["prd", "backlog", "plan"])
      expect(claude(role, "rotate", { recorded }), role).toBe("fable");
    expect(claude("plan", "reopen", { recorded })).toBe("fable");
    expect(claude("coordinator", "reopen", { recorded })).toBe("opus");
    for (const role of ["tender", "inbox"]) expect(claude(role, "reopen", { recorded }), role).toBe("sonnet");
    // Another provider's model is none of this one's.
    expect(claude("prd", "rotate", { recorded: { provider: "codex", model: "gpt-test" } })).toBe("opus");
  });

  it("names a review's reviewers in order, and none for a role that reviews nothing", () => {
    for (const role of ["skeptic", "review"]) {
      const { reviewers, model } = describeRole(role, { when: "job" });
      expect(model).toEqual({});
      expect(reviewers.length).toBeGreaterThan(1);
      expect(new Set(reviewers.map((r) => r.model)).size).toBe(reviewers.length);
      expect(reviewers[0].effort).toBeTruthy();
    }
    for (const role of ["planner", "prd", "side"])
      expect(describeRole(role, { when: "job" }).reviewers).toEqual([]);
  });

  it("takes the row's flags: each review its own, the planner's over its recorded model", () => {
    const by = (/** @type {string} */ flag) => ({ flags: ["builder", flag] });
    const all = (/** @type {string} */ flag) => [
      claude("plan", "open", by(flag)),
      claude("skeptic", "job", by(flag)),
      claude("review", "job", by(flag)),
    ];
    expect(all("design-fable")).toEqual(["fable", "fable", "fable"]);
    expect(all("skeptic-fable")).toEqual(["opus", "fable", "fable"]);
    // A review with no flag of its own names no model: review chooses by the author (its reviewers).
    expect(all("plan-skeptic-fable")).toEqual(["opus", "fable", undefined]);
    expect(all("code-skeptic-fable")).toEqual(["opus", undefined, "fable"]);
    expect(all("design")).toEqual(["opus", undefined, undefined]);
    expect(claude("plan", "rotate", by("design-fable"))).toBe("fable");
    expect(claude("plan", "rotate", { ...by("design-fable"), recorded: ran("sonnet") })).toBe("fable");
    expect(["design-fable", "code-skeptic-fable", "standing"].map((f) => flagsChangeModel([f]))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("puts a builder-fable row's own session on Fable at every start, over its recorded model (RISA-5141)", () => {
    const row = { flags: ["builder", "builder-fable"] };
    const whens = /** @type {const} */ (["open", "reopen", "rotate"]);
    expect(whens.map((when) => claude("prd", when, row))).toEqual(["fable", "fable", "fable"]);
    expect(whens.map((when) => claude("prd", when, { ...row, recorded: ran("opus") }))).toEqual([
      "fable",
      "fable",
      "fable",
    ]);
    // A lander row's setting stays first.
    const lander = { flags: ["standing", "lander", "builder-fable"], configured: "haiku" };
    expect(claude("prd", "open", lander)).toBe("haiku");
    expect(claude("prd", "reopen", { ...lander, recorded: ran("sonnet") })).toBe("haiku");
    expect(flagsChangeModel(["builder-fable"])).toBe(true);
  });

  it("leaves a row without builder-fable as it was, and a record switched to Fable by hand on Fable", () => {
    const plain = { flags: ["builder"] };
    const whens = /** @type {const} */ (["open", "reopen", "rotate"]);
    expect(whens.map((when) => claude("prd", when, plain))).toEqual(["opus", "opus", "opus"]);
    expect(whens.map((when) => claude("prd", when, { ...plain, recorded: ran("sonnet") }))).toEqual([
      "sonnet",
      "sonnet",
      "sonnet",
    ]);
    for (const flags of [["builder"], ["builder", "builder-fable"]])
      for (const when of /** @type {const} */ (["reopen", "rotate"]))
        expect(claude("prd", when, { flags, recorded: ran("fable") })).toBe("fable");
  });

  it("puts a row's builder or its planner on Codex, each by its own flag, whatever the flags' order (RISA-6374)", () => {
    const cli = (/** @type {string} */ role, /** @type {string[]} */ ...flags) => {
      const { model, modelBy } = describeRole(role, { when: "open", flags, recorded: ran("sonnet") });
      return [model.claude?.startsWith("gpt-") ? "codex" : "claude", modelBy.claude];
    };
    expect(cli("prd", "builder", "builder-codex")).toEqual(["codex", "row"]);
    expect(cli("plan", "builder", "builder-codex")).toEqual(["claude", undefined]);
    expect(cli("plan", "planner-codex")).toEqual(["codex", "row"]);
    expect(cli("prd", "planner-codex")).toEqual(["claude", undefined]);
    for (const flags of [
      ["planner-codex", "design-fable"],
      ["design-fable", "planner-codex"],
    ]) {
      expect(cli("plan", ...flags)).toEqual(["codex", "row"]);
      expect(claude("review", "job", { flags })).toBe("fable");
    }
  });

  it("counts builder-fable for no session but the topic's own", () => {
    const facts = { configured: "haiku", recorded: ran("sonnet") };
    for (const role of ["coordinator", "backlog", "inbox", "tender", "plan", "slice", "hotfix", "task"])
      for (const when of /** @type {const} */ (["open", "reopen", "rotate"]))
        expect([role, when, claude(role, when, { ...facts, flags: ["builder-fable"] })]).toEqual([
          role,
          when,
          claude(role, when, { ...facts, flags: [] }),
        ]);
    for (const role of ["skeptic", "review", "planner"])
      expect(claude(role, "job", { flags: ["builder-fable"] })).toBe(claude(role, "job"));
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

  it("follows one rule at a start, a restart and a hand-over, and says who chose (model-override)", () => {
    const whens = /** @type {const} */ (["open", "reopen", "rotate"]);
    const recorded = (
      /** @type {string} */ model,
      /** @type {"asked" | "row" | undefined} */ by = undefined,
    ) => /** @type {const} */ ({ provider: "claude", model, by });
    for (const [role, flag] of [
      ["plan", "design-fable"],
      ["prd", "builder-fable"],
    ])
      for (const when of whens) {
        /** @type {(facts: Omit<Facts, "when">) => unknown[]} */
        const got = (facts) => {
          const { model, modelBy } = describeRole(role, { when, ...facts });
          return [model.claude, modelBy.claude];
        };
        const flags = [flag];
        const at = `${role} ${when}`;
        // Asked for: now, over one asked for before; and before, over the row.
        expect(got({ asked: "sonnet", flags, recorded: recorded("haiku", "asked") }), at).toEqual([
          "sonnet",
          "asked",
        ]);
        expect(got({ flags, recorded: recorded("haiku", "asked") }), at).toEqual(["haiku", "asked"]);
        expect(got({ flags, recorded: recorded("haiku") }), at).toEqual(["fable", "row"]);
        // The one it ran on, but not one a flag since taken off had chosen.
        expect(got({ flags: [], recorded: recorded("haiku") }), at).toEqual(["haiku", undefined]);
        expect(got({ flags: [], recorded: recorded("fable", "row") }), at).toEqual(["opus", undefined]);
        // A row that didn't read takes nothing off.
        expect(got({ flags: null, recorded: recorded("fable", "row") }), at).toEqual(["fable", "row"]);
        expect(got({ flags: [] }), at).toEqual(["opus", undefined]);
      }
    for (const when of whens) {
      expect(claude("task", when)).toBe("sonnet");
      expect(claude("backlog", when)).toBe("opus");
      for (const role of ["task", "backlog", "researcher", "hotfix"])
        expect(claude(role, when, { asked: "fable" }), role).toBe("fable");
      for (const role of ["tender", "coordinator", "inbox"])
        expect(claude(role, when, { asked: "fable", recorded: recorded("fable", "asked") }), role).toBe(
          claude(role, when),
        );
      const lander = { flags: ["lander"], configured: "haiku", recorded: ran("sonnet") };
      expect(claude("prd", when, lander)).toBe("haiku");
      expect(describeRole("prd", { when, ...lander }).modelBy.claude).toBe("row");
    }
  });

  it("puts a model asked for over another program's machine entry, and that over a merely recorded one", () => {
    const machine = /** @type {const} */ ({ cli: "codex", model: "gpt-own" });
    const ranThere = (/** @type {"asked" | undefined} */ by) =>
      /** @type {const} */ ({ provider: "codex", model: "gpt-old", by });
    expect(codex("prd", "reopen", { machine, recorded: ranThere("asked") })).toBe("gpt-old");
    expect(codex("prd", "reopen", { machine, recorded: ranThere(undefined) })).toBe("gpt-own");
    expect(codex("skeptic", "job", { machine, asked: "gpt-asked" })).toBe("gpt-own");
  });

  it("throws on a role it doesn't know", () => {
    expect(() => describeRole("toString", { when: "open" })).toThrow(/no role or kind "toString"/);
  });
});

describe("what else a role gets", () => {
  const gets = (/** @type {string} */ role, facts = {}) => describeRole(role, { when: "open", ...facts });

  it("holds a session a person talks with to no hard limit, and sizes an unknown kind as a planner's", () => {
    expect([gets("backlog").limits.hard, gets("inbox").limits.hard]).toEqual([null, null]);
    for (const kind of namesOf("kinds")) {
      const { soft, urgent, hard } = gets(kind).limits;
      expect(soft < urgent && urgent <= (hard ?? Infinity), kind).toBe(true);
    }
    expect(gets("unknown").limits).toEqual(gets("plan").limits);
    // Most to least, as each kind needs; no number is repeated here (RISA-4856).
    for (const step of /** @type {const} */ (["soft", "urgent"])) {
      const order = ["side", "plan", "prd", "backlog", "tender"].map((kind) => gets(kind).limits[step]);
      expect(order, step).toEqual([...order].sort((a, b) => b - a));
    }
  });

  it("counts the tender and the coordinator as roles of their own, but as the backlog's for the login", () => {
    for (const kind of ["tender", "coordinator"])
      expect(countsAs(kind)).toEqual({ project: kind, login: "backlog", machine: kind });
    expect(countsAs("plan")).toEqual({ project: "planner", login: "planner", machine: "topic-planner" });
    expect(countsAs("prd").machine).toBe("orchestrator");
    // A kind from another release counts as itself.
    expect(countsAs("nobody").login).toBe("nobody");
    expect(isRole("nobody")).toBe(false);
  });

  it("drops the unused load for every managed kind, less what the project keeps under the role's own name", () => {
    const whole = namesOf("kinds").filter((k) => !gets(k).drops.length);
    expect(whole.sort()).toEqual(["hotfix", "recovery"]);
    const roles = { planner: { session: { keep: ["skills"] } } };
    expect(gets("plan", { roles }).drops).toEqual(["connectors", "plugins"]);
    expect(gets("prd", { roles }).drops).toHaveLength(3);
  });

  it("starts a session from settings that differ between a tab and the background, as today", () => {
    expect(gets("side").settings).toEqual({ tab: "watch", background: "context" });
    expect(gets("slice").settings).toEqual({ tab: null, background: "context" });
    for (const kind of ["hotfix", "recovery"])
      expect(gets(kind).settings, kind).toEqual({ tab: null, background: "watch" });
    for (const kind of ["tender", "coordinator"])
      expect(gets(kind).settings, kind).toEqual({ tab: "context", background: "context" });
  });

  it("lets every session read a role's doc unasked, and only a setting or a print run takes tools away", () => {
    for (const kind of namesOf("kinds")) {
      const tools = gets(kind).tools.claude;
      expect(
        tools?.allowed.some((t) => ["Bash(risa doc *)", "Bash(risa *)"].includes(t)),
        kind,
      ).toBe(true);
      expect(tools?.only, kind).toBeNull();
    }
    expect(gets("tender", { tools: "Bash,Read" }).tools.claude?.only).toEqual(["Bash", "Read"]);
    expect(gets("coordinator", { tools: "Bash,Read" }).tools.claude?.only).toBeNull();
    expect(gets("fleet-brief").tools.claude?.only).toEqual([]);
  });

  it("is attended when a person talks with it: a hotfix by its starter, a researcher or a backlog session by its mark", () => {
    const attended = (/** @type {string} */ role, by = "") => gets(role, { by }).attended;
    expect(namesOf("kinds").filter((k) => attended(k, "coordinator"))).toEqual(["backlog", "inbox"]);
    expect([attended("hotfix"), attended("hotfix", "user"), attended("hotfix", "coordinator")]).toEqual([
      false,
      true,
      false,
    ]);
    expect([
      roleOfSession("backlog", "task"),
      roleOfSession("backlog"),
      roleOfSession("hotfix", "task"),
    ]).toEqual(["task", "backlog", "hotfix"]);
    // By its mark (RISA-5728); a session from before there were marks talks to the user.
    for (const role of ["researcher", "backlog"])
      expect(
        [true, false, undefined].map((interactive) => gets(role, { interactive }).attended),
        role,
      ).toEqual([true, false, true]);
    expect(gets("task", { interactive: true }).attended).toBe(false);
    // Always, whatever its record says (RISA-6049).
    expect(gets("lead", { interactive: false }).attended).toBe(true);
  });
});

describe("a session's name", () => {
  it("gives its kind and topic, and back, for every kind that has names", () => {
    const topics = { prd: "a-b", plan: "a-b", hotfix: "a-b", side: "main-x", slice: "a-b" };
    for (const kind of namesOf("kinds")) {
      const topic = topics[/** @type {keyof typeof topics} */ (kind)] ?? null;
      const n = kind === "slice" ? 3 : null;
      expect(readName(nameOf(kind, topic, n ?? undefined)), kind).toEqual({ kind, topic, n });
    }
    expect(["recover", "backlog-dawn", "slice-a-b-12"].map(kindOfName)).toEqual([
      "recovery",
      "backlog",
      "slice",
    ]);
    expect([topicOfName("plan-x", "plan"), topicOfName("plan-x", "prd")]).toEqual(["x", null]);
  });

  it("is no kind's when it only looks like one", () => {
    for (const name of ["", "prd-", "planner", "slice-a", "slice-3", "tender-2", "recovery", "x"])
      expect(kindOfName(name), name).toBeNull();
    // A researcher and a task have names of their own, and read as the backlog sessions they run as.
    expect(["researcher", "task", "backlog"].map((r) => nameOf(r, "x"))).toEqual([
      "researcher-x",
      "task-x",
      "backlog-x",
    ]);
    for (const name of ["researcher-x", "task-x", "backlog-x"])
      expect(readName(name)).toEqual({ kind: "backlog", topic: "x", n: null });
    expect(nameOf("orchestrator", "x")).toBe("prd-x");
    expect(() => nameOf("prd")).toThrow(/without a topic/);
    expect(() => nameOf("inbox", "x")).toThrow(/for x/);
  });
});

describe("role.ts, for shell callers", () => {
  const role = (/** @type {string[]} */ ...args) =>
    runGroup(process.execPath, [join(import.meta.dirname, "role.ts"), ...args], { encoding: "utf8" });

  /** The lines of a good run, as an object. */
  const lines = (/** @type {string[]} */ ...args) => {
    const r = role(...args);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    return Object.fromEntries(
      r.stdout
        .trim()
        .split("\n")
        .map((l) => /^([^=]*)=(.*)$/.exec(l)?.slice(1) ?? []),
    );
  };

  it("prints what a role gets, each fact by argument, and exits 2 on a bad role, occasion or list", () => {
    expect(lines("review", "--when", "job", "--flags", '["code-skeptic-fable"]').model_claude).toBe("fable");
    const facts = ["--recorded", "claude:fable", "--own", "codex:gpt-test", "--keep", "skills"];
    expect(lines("prd", "--when", "reopen", ...facts)).toMatchObject({
      model_claude: "fable",
      model_codex: "gpt-test",
      drops: "connectors,plugins",
      hands_off: "status",
    });
    const asked = ["--recorded", "claude:haiku", "--recorded-by", "asked", "--flags", '["builder-fable"]'];
    expect(lines("prd", "--when", "rotate", ...asked)).toMatchObject({
      model_claude: "haiku",
      model_by_claude: "asked",
    });
    for (const bad of [["nobody", "--when", "open"], ["prd"], ["prd", "--when", "open", "--flags", "x"]]) {
      const r = role(...bad);
      expect([r.status, r.stdout]).toEqual([2, ""]);
      expect(r.stderr).not.toBe("");
    }
  });

  it("reads a session's name, KIND over it and the role beside it, and exits 3 when no kind has it", () => {
    const named = (/** @type {string[]} */ ...args) => lines("--name", ...args, "--when", "open");
    expect(named("slice-a-b-3")).toMatchObject({ kind: "slice", name_topic: "a-b", name_n: "3" });
    expect(named("prd-x", "--kind", "backlog")).toMatchObject({ kind: "backlog", name_topic: "x" });
    // A label or a job after the lead is no topic of its session's.
    expect([named("backlog-x").name_topic, named("side-main-x").name_topic]).toEqual(["", ""]);
    expect([named("plan-x").name_topic, named("hotfix-x").name_topic]).toEqual(["x", "x"]);
    expect(named("backlog-x", "--role", "task")).toMatchObject({ table: "task", role_kind: "backlog" });
    // Only a role a session may have beside its kind goes with one.
    for (const not of ["orchestrator", "inbox", "nobody"])
      expect(named("prd-x", "--role", not).role_kind, not).toBe("");
    for (const none of [["zed"], ["zed", "--kind", "researcher"]])
      expect(role("--name", ...none, "--when", "open").status, none.join(" ")).toBe(3);
  });
});
