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

describe("what else a role gets", () => {
  const gets = (/** @type {string} */ role, facts = {}) => describeRole(role, { when: "open", ...facts });

  it("holds a session a person talks with to no hard limit, and sizes an unknown kind as a planner's", () => {
    expect([gets("backlog").limits.hard, gets("inbox").limits.hard]).toEqual([null, null]);
    for (const kind of namesOf("kinds")) {
      const { soft, urgent, hard } = gets(kind).limits;
      expect(soft < urgent && urgent <= (hard ?? Infinity), kind).toBe(true);
    }
    expect(gets("unknown").limits).toEqual(gets("plan").limits);
    // What each limit is for, against the others': no number is repeated here (RISA-4856).
    const steps = (/** @type {string} */ kind) => gets(kind).limits;
    const [side, plan, prd, talk, coordinator, tender] = [
      "side",
      "plan",
      "prd",
      "backlog",
      "coordinator",
      "tender",
    ].map(steps);
    for (const step of /** @type {const} */ (["soft", "urgent"])) {
      // A side agent holds the most; then a planner, an orchestrator, a session a person talks with.
      expect([side, plan, prd, talk].map((l) => l[step])).toEqual(
        [side, plan, prd, talk].map((l) => l[step]).sort((a, b) => b - a),
      );
      expect(new Set([side, plan, prd, talk, tender].map((l) => l[step])).size, step).toBe(5);
      // The standing pair hold the least, and are reminded together; only the hard limits differ.
      expect(coordinator[step]).toBe(tender[step]);
      expect(tender[step]).toBeLessThan(talk[step]);
    }
    expect(steps("inbox")).toEqual(talk);
    // The tender and a side agent have no urgent step of their own; the coordinator has.
    expect([tender, side].map((l) => l.hard === l.urgent)).toEqual([true, true]);
    expect(coordinator.hard).toBeGreaterThan(coordinator.urgent);
    for (const kind of ["slice", "hotfix", "recovery", "helper"]) expect(steps(kind), kind).toEqual(plan);
    // A project sets the limits of the roles it may name, not of a slice, a side agent or a hotfix.
    const fixed = namesOf("kinds").filter((k) => !gets(k).limitsSet);
    expect(fixed.sort()).toEqual(["helper", "hotfix", "recovery", "side", "slice"]);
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
    expect(whole.sort()).toEqual(["helper", "hotfix", "recovery"]);
    const roles = { planner: { session: { keep: ["skills"] } } };
    expect(gets("plan", { roles }).drops).toEqual(["connectors", "plugins"]);
    expect(gets("prd", { roles }).drops).toHaveLength(3);
  });

  it("starts a session from settings that differ between a tab and the background, as today", () => {
    expect(gets("side").settings).toEqual({ tab: "watch", background: "context" });
    expect(gets("slice").settings).toEqual({ tab: null, background: "context" });
    for (const kind of ["tender", "coordinator"])
      expect(gets(kind).settings, kind).toEqual({ tab: "context", background: null });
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

  it("is attended when a person talks with it: a hotfix by its starter, a backlog session but a task", () => {
    const attended = (/** @type {string} */ role, by = "") => gets(role, { by }).attended;
    expect(namesOf("kinds").filter((k) => attended(k, "coordinator"))).toEqual(["backlog", "inbox"]);
    expect([attended("hotfix"), attended("hotfix", "user"), attended("hotfix", "coordinator")]).toEqual([
      true,
      true,
      false,
    ]);
    expect([
      roleOfSession("backlog", "task"),
      roleOfSession("backlog"),
      roleOfSession("hotfix", "task"),
    ]).toEqual(["task", "backlog", "hotfix"]);
    expect([attended("researcher"), attended("task")]).toEqual([true, false]);
  });
});

describe("a session's name", () => {
  it("gives its kind and topic, and back, for every kind that has names", () => {
    const topics = { prd: "a-b", plan: "a-b", hotfix: "a-b", side: "main-x", slice: "a-b" };
    for (const kind of namesOf("kinds").filter((k) => k !== "helper")) {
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
    for (const none of [["zed"], ["zed", "--kind", "helper"], ["zed", "--kind", "researcher"]])
      expect(role("--name", ...none, "--when", "open").status, none.join(" ")).toBe(3);
  });
});
