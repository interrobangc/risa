// Each kind's prompt from its facts (prompt.ts, RISA-4803): which sections each fact turns
// on, what every prompt of a kind always has, and the values it carries, never its words
// (RISA-2879). Pure: no process starts.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { GUIDE_TASKS, prompt } from "./door.ts";

/** @type {import("./door.ts").CommonFacts} */
const COMMON = {
  commands: {
    prd: "bake",
    backlog: "bake list",
    check: "bake check",
    toolingTests: "bake check tools",
    log: "bake log",
    docBudget: "bake budget",
    format: "bake format",
  },
  paths: {
    agentsDoc: "BAKERS.md",
    plans: "work/plans",
    docs: "work/docs",
    inbox: "work/inbox.md",
    preferences: "work/taste.md",
  },
  prefixes: { id: "SAM-", prd: "prd/", slice: "slice/", plan: "plan/", hotfix: "mend/" },
  project: "bakery",
  trunk: "dev",
  main: "/srv/bakery",
  loopsDir: "/srv/bakery/.loops",
  roleDocs: { config: {}, root: "/srv/bakery" },
  prefsInStore: false,
  noAgentTool: false,
};
const BACKLOG = {
  ...{ brief: null, peers: [], fleetLine: "", memoryLine: "", waits: [], persona: null },
  ...{ extra: null, interactive: true, hub: true },
};
const HOTFIX = { name: "trim", by: null, item: null, fix: null, persona: null };
const TRUNK_INBOX = {
  mainPrd: "bake -C /srv/bakery",
  inbox: { command: "bake -C /srv/bakery list" },
  persona: null,
};
const TOPIC = {
  topic: "loaf",
  storeTopic: false,
  hasPrd: true,
  fixes: false,
  auto: false,
  resume: false,
  waits: [],
};
const LED = {
  backlogSession: "bakery",
  waves: /** @type {const} */ ("itself"),
  standing: false,
};
const PLANNED = {
  topic: "loaf",
  storeTopic: false,
  builder: false,
  fixes: false,
  auto: false,
  items: [],
  checkPlan: "/srv/check-plan",
  checklist: null,
  waits: [],
};
const SLICE = {
  topic: "loaf",
  hasPrd: true,
  n: 3,
  continuing: false,
  worktree: "/srv/bakery/.loops/loaf-3",
  branch: "slice/loaf/3",
  topicBranch: "prd/loaf",
  scope: "loaf",
  fields: ["Stack: no", "Reads: none"],
  warnings: [],
  side: null,
  commitTail: ", ending `(slice 3, SAM-9)`",
  brief: null,
  redoBrief: null,
  testFile: false,
  ownSession: false,
  stack: null,
  attempt: null,
  mayStepUp: false,
};
const WORN = { persona: { rank: "Admiral", name: "Morrow" }, flavor: "starfleet" };

const backlog = (extra = {}, common = {}) =>
  prompt("backlog", { ...COMMON, ...common, ...BACKLOG, ...extra });
const guide = (extra = {}, common = {}) =>
  prompt("backlog-guide", { ...COMMON, ...common, task: null, dispatcher: null, ...extra });
const orchestrator = (extra = {}, common = {}) =>
  prompt("orchestrator", { ...COMMON, ...common, ...TOPIC, ...LED, ...extra });
const builder = (extra = {}, common = {}) =>
  prompt("builder", { ...COMMON, ...common, ...TOPIC, card: null, ...extra });
const plan = (extra = {}, common = {}) => prompt("plan", { ...COMMON, ...common, ...PLANNED, ...extra });
const slice = (extra = {}, common = {}) => prompt("slice", { ...COMMON, ...common, ...SLICE, ...extra });
const hotfix = (extra = {}, common = {}) => prompt("hotfix", { ...COMMON, ...common, ...HOTFIX, ...extra });

/** Each kind with the least its facts may hold. @type {Record<string, (common?: object) => import("./door.ts").Prompt>} */
const LEAST = {
  orchestrator: (common) => orchestrator({}, common),
  builder: (common) => builder({}, common),
  plan: (common) => plan({}, common),
  slice: (common) => slice({}, common),
  backlog: (common) => backlog({}, common),
  "backlog-guide": (common) => guide({}, common),
  coordinator: (common) => prompt("coordinator", { ...COMMON, ...common, waits: [] }),
  hotfix: (common) => hotfix({}, common),
  inbox: (common) => prompt("inbox", { ...COMMON, ...common, ...TRUNK_INBOX }),
  recover: (common) => prompt("recover", { ...COMMON, ...common }),
  researcher: (common) =>
    prompt("researcher", {
      ...COMMON,
      ...common,
      name: "flows",
      brief: null,
      persona: null,
      interactive: true,
      hub: true,
    }),
  task: (common) => prompt("task", { ...COMMON, ...common, name: "ship-v1", brief: "Ship it." }),
  tender: (common) => prompt("tender", { ...COMMON, ...common }),
  tidy: (common) => prompt("tidy", { ...COMMON, ...common }),
};

describe("every kind", () => {
  it("has the sections its role always has, and no other without a fact that asks for it", () => {
    expect(Object.fromEntries(Object.entries(LEAST).map(([kind, make]) => [kind, make().sections]))).toEqual({
      backlog: ["backlog", "bye"],
      "backlog-guide": ["backlog", "guide"],
      builder: ["builder", "no-card", "prefs-doc", "bye", "attended"],
      coordinator: ["coordinator"],
      hotfix: ["hotfix", "ask-first", "bye"],
      inbox: ["inbox"],
      orchestrator: ["orchestrator", "prefs-line", "code-review", "bye", "attended", "ask-first"],
      plan: ["plan", "bye"],
      recover: ["recover", "bye"],
      researcher: ["researcher"],
      slice: ["slice", "format"],
      task: ["task", "brief"],
      tender: ["tender"],
      tidy: ["tidy"],
    });
  });

  it.each(Object.keys(LEAST))("%s: leaves no mark unfilled, and chooses by the program", (kind) => {
    const { text, sections } = LEAST[kind]();
    expect(text.replaceAll("/dev/null", "")).not.toMatch(/\{\{|undefined|\bnull\b/);
    expect(text.endsWith("\n")).toBe(true);
    const other = LEAST[kind]({ noAgentTool: true });
    expect(other.sections).toEqual(["no-agent-tool", ...sections]);
    // A skeptic is a run of its own on every program: no prompt names an agent type for one.
    for (const said of [text, other.text])
      expect(said).not.toMatch(/subagent_type|risa-(plan-|code-)?skeptic\b/);
  });

  it("names the report command wherever a kind reports, the inbox's on the main checkout", () => {
    for (const kind of ["orchestrator", "builder", "plan", "slice", "hotfix", "recover", "tidy", "tender"])
      expect(LEAST[kind]().text, kind).toContain('`bake report "');
    expect(LEAST.inbox().text).toContain('`bake -C /srv/bakery report "');
    expect(LEAST.inbox().text).toContain("bake -C /srv/bakery list inbox add");
  });

  it("names the commands that are a kind's whole work", () => {
    expect(LEAST.recover().text).toContain("`bake recover --dry-run --json`");
    expect(LEAST.tidy().text).toContain("`bake tidy --yes`");
    const tender = LEAST.tender().text;
    expect(tender).toContain("`bake tend --mark <key> <mark>`");
    // The marks `tend` takes for what the tender did (sessions/tend.ts).
    for (const mark of ["nudged", "answered", "restarted", "handed"]) expect(tender).toContain(`\`${mark}\``);
  });

  it("names its role's doc for the bye checks by the command, whatever the config says of the role", () => {
    for (const [kind, role] of [
      ["orchestrator", "orchestrator"],
      ["builder", "builder"],
      ["plan", "planner"],
      ["backlog", "backlog"],
      ["hotfix", "hotfix"],
      ["recover", "recovery"],
    ])
      expect(LEAST[kind]().text, kind).toContain(`\`bake doc ${role}\``);
  });

  it("throws for a value its words print that has none, and gives no half prompt", () => {
    const commands = { ...COMMON.commands, prd: /** @type {any} */ (undefined) };
    // The inbox runs from outside the repository: it prints the command as it runs from there.
    for (const kind of Object.keys(LEAST).filter((k) => k !== "inbox"))
      expect(() => LEAST[kind]({ commands }), kind).toThrow(
        /loops\/roles\/words\/[\w-]+\.md:\d+: \{\{\w+\}\} has no value/,
      );
  });
});

describe("the recovery agent", () => {
  it("is told what didn't come back, and passes it on, only when something didn't (RISA-5725)", () => {
    const some = prompt("recover", { ...COMMON, notBack: ["stack oven", "server till"] });
    expect(some.sections).toEqual(["recover", "not-back", "bye"]);
    expect(some.text.split("stack oven, server till")).toHaveLength(3);
    expect(prompt("recover", { ...COMMON, notBack: [] }).text).toBe(LEAST.recover().text);
  });
});

describe("the backlog", () => {
  it("opens with the brief, and counts either heading as the user's words", () => {
    const sections = (/** @type {string} */ text) => backlog({ brief: { text } }).sections;
    const quoted = backlog({ brief: { text: '## From the user\n\n- "file {{the}} bug"' } });
    expect(quoted.sections).toEqual(["backlog", "brief", "from-the-user", "bye"]);
    expect(quoted.text).toContain('- "file {{the}} bug"');
    expect(sections("In hand.\n\n### Directives  \n- go")).toContain("from-the-user");
    expect(sections("In hand: one. ## From the user")).toEqual(["backlog", "brief", "bye"]);
    expect(backlog({ brief: "none" }).sections).toEqual(["backlog", "no-brief", "bye"]);
  });

  it("lists each peer by where its session is, and what to run in a checkout here", () => {
    const peer = { name: "far", main: null, backlog: null, lead: null, store: true };
    const one = backlog({ peers: [peer] });
    expect(one.sections).toContain("peers");
    expect(one.text).toContain("far");
    const near = { name: "near", main: "/srv/near", backlog: "near list", lead: "boxone", store: true };
    const { text } = backlog({ peers: [peer, near] });
    for (const said of ["/srv/near", "near list", "boxone"]) {
      expect(text).toContain(said);
      expect(one.text).not.toContain(said);
    }
  });

  it("carries the fleet's lines, the memory notice and the waits as they are, the persona's line last", () => {
    const { text, sections } = backlog(
      {
        fleetLine: "- **The fleet:** {{raw}} ranks",
        memoryLine: "- auto memory: 2 entries",
        waits: [
          { id: "w-1", condition: "time:x", note: "land it" },
          { id: "w-2", condition: "pr:9" },
        ],
        persona: WORN,
      },
      { prefsInStore: true },
    );
    expect(sections).toEqual([
      "backlog",
      "prefs-store",
      "fleet",
      "memory-notice",
      "bye",
      "watches",
      "flavor",
    ]);
    for (const said of [
      "- **The fleet:** {{raw}} ranks\n",
      "- auto memory: 2 entries\n",
      "job w-1",
      "land it",
      "job w-2",
    ])
      expect(text).toContain(said);
    expect(text.trimEnd().split("\n").at(-1)).toContain("Admiral Morrow");
    expect(text.indexOf("job w-2")).toBeGreaterThan(text.indexOf("job w-1"));
  });

  it("wears nothing under a flavor with no persona", () => {
    expect(backlog({ persona: { persona: null, flavor: "none" } }).sections).not.toContain("flavor");
  });
});

describe("the backlog's guide", () => {
  it("indexes every task, and prints one task's rules alone", () => {
    const index = guide().text;
    for (const task of GUIDE_TASKS) {
      expect(index).toContain(`\`${task}\``);
      const part = guide({ task });
      expect(part.sections).toEqual(["backlog", "guide", `guide-${task}`]);
      expect(part.text).not.toBe(index);
    }
  });

  it("says how the dispatcher runs only in the parts that depend on it", () => {
    const asks = [null, ...GUIDE_TASKS].filter((task) =>
      guide({ task, dispatcher: "4242" }).sections.includes("dispatcher"),
    );
    expect(asks).toEqual([null, "prd", "run"]);
    expect(guide({ dispatcher: "4242" }).text).toContain("4242");
  });

  it("keeps the generic fix topics when the project's own file is missing, and says so (RISA-4885)", () => {
    const roleDocs = { config: { roles: { backlog: { additions: "no-such.md" } } }, root: "/srv/bakery" };
    const said = [expect.stringContaining("no-such.md")];
    expect(guide({}, { roleDocs })).toMatchObject({ sections: ["backlog", "guide"], notes: said });
    expect(orchestrator({}, { roleDocs }).notes).toEqual(said);
    expect(guide().notes).toEqual([]);
  });
});

describe("a hotfix", () => {
  it("the user's asks first; anyone else's runs through and ends itself, an orchestrator's asking that one", () => {
    expect(hotfix({ fix: "Trim it" }).sections).toEqual(["hotfix", "ask-first", "fix", "bye"]);
    expect(hotfix({ by: "coordinator" }).sections).toEqual(["hotfix", "run-through", "close", "bye"]);
    expect(hotfix({ by: "orchestrator", item: "SAM-77" }).sections).toEqual([
      "hotfix",
      "run-through",
      "to-orchestrator",
      "item",
      "close",
      "bye",
    ]);
    expect(hotfix({ by: "orchestrator", item: "SAM-77" }).text).toContain("SAM-77");
    // Each ends with `rm`, the user's too: both are told to stop what they started first (RISA-5172).
    for (const one of [hotfix(), hotfix({ by: "coordinator" })])
      expect(one.text).toContain("Stop what you started before your last step");
  });

  it("works in its own worktree and branch, and names the project's file for its doc", () => {
    const { text } = hotfix({ fix: "Trim the {{day}}" });
    for (const said of ["/srv/bakery/.loops/hotfix-trim", "mend/trim", "Trim the {{day}}"])
      expect(text).toContain(said);
    const roles = { hotfix: { additions: "work/more.md", replacement: "work/own.md" } };
    const own = hotfix({}, { roleDocs: { config: { roles }, root: "/srv/bakery" } }).text;
    expect(own).toContain("work/own.md");
    expect(own).not.toContain("work/more.md");
  });
});

describe("the inbox", () => {
  it("lists the store's projects, each under the name the command takes", () => {
    const projects = [
      { project: "bakery", name: "bakery", main: "/srv/bakery" },
      { project: "ideas", name: "shop", main: null },
    ];
    const store = (/** @type {typeof projects} */ list) =>
      prompt("inbox", {
        ...COMMON,
        mainPrd: "bake",
        inbox: { store: "git@example.com:s.git", command: "node /opt/store.ts", projects: list },
        persona: null,
      });
    const { text, sections } = store(projects);
    expect(sections).toEqual(["inbox", "store"]);
    for (const said of ["git@example.com:s.git", "node /opt/store.ts add", "- `ideas` (the shop project)"])
      expect(text).toContain(said);
    expect(store([]).text).not.toContain("- `ideas`");
  });
});

describe("the coordinator, the tender, a researcher and a task", () => {
  it("point the coordinator at the project's additions, and both at the preferences where they are", () => {
    const roleDocs = { config: { roles: { coordinator: { additions: "work/co.md" } } }, root: "/srv/bakery" };
    const { text, sections } = LEAST.coordinator({ roleDocs });
    expect(sections).toEqual(["coordinator", "additions"]);
    expect(text).toContain("work/co.md");
    for (const kind of ["coordinator", "tender"]) {
      expect(LEAST[kind]().text, kind).toContain("work/taste.md");
      const none = LEAST[kind]({ paths: { ...COMMON.paths, preferences: undefined } });
      expect(none.text, kind).not.toContain("work/taste.md");
      expect(LEAST[kind]({ prefsInStore: true }).text, kind).not.toContain("work/taste.md");
    }
  });

  it("open a researcher and a task with their brief, and only the researcher wears a persona", () => {
    const text = '## From the user\n\n- "ship it"';
    const persona = { persona: { rank: "Lieutenant", name: "Tilly" }, flavor: "starfleet" };
    const researcher = prompt("researcher", {
      ...COMMON,
      name: "flows",
      brief: text,
      persona,
      interactive: true,
      hub: true,
    });
    expect(researcher.sections).toEqual(["researcher", "brief", "flavor"]);
    const task = prompt("task", { ...COMMON, name: "ship-v1", brief: text });
    for (const p of [researcher, task]) expect(p.text).toContain('- "ship it"');
    expect(task.text).not.toBe(prompt("task", { ...COMMON, name: "ship-v1", brief: '- "ship it"' }).text);
  });
});

describe("the orchestrator", () => {
  const WAVES = ["lander", "lander-hold", "code-review", "standing"];
  const waves = (/** @type {object} */ facts) =>
    orchestrator(facts).sections.filter((s) => WAVES.includes(s));

  it("waits for the user's go unless it takes over, and asks nobody unattended", () => {
    const end = (/** @type {object} */ facts) => orchestrator(facts).sections.slice(-2);
    expect(end({})).toEqual(["attended", "ask-first"]);
    expect(end({ resume: true })).toEqual(["resume", "attended"]);
    expect(end({ auto: true })).toEqual(["bye", "run-through"]);
    expect(end({ auto: true, resume: true })).toEqual(["resume", "run-through"]);
  });

  it("has how a wave runs, or the hold alone while code has one", () => {
    expect(waves({})).toEqual(["code-review"]);
    expect(waves({ standing: true })).toEqual(["standing"]);
    expect(waves({ waves: "lander" })).toEqual(["lander", "code-review"]);
    expect(waves({ waves: "lander", standing: true })).toEqual(["lander", "standing"]);
    expect(waves({ waves: "held", standing: true })).toEqual(["lander-hold"]);
  });

  it("names the review's model, its plan files, and the fix topic's own rules for one alone", () => {
    // Each skeptic is a run of the command, which picks its model: the prompt names none.
    expect(orchestrator().text).toContain("`bake skeptic run --kind code`");
    expect(plan().text).toContain("`bake skeptic run --kind plan --topic loaf ");
    expect(builder().text).toContain("`bake skeptic run --kind ask --topic loaf ");
    expect(orchestrator().text).toContain("work/plans/loaf-prd.md");
    expect(orchestrator({ fixes: true }).sections).toContain("fixes-topic");
    expect(orchestrator().sections).not.toContain("fixes-topic");
  });

  it("points to the project's own fix topics where its additions have them, else lists the generic ones", () => {
    const at = testTempDir("roles-prompt-");
    writeFileSync(join(at, "own.md"), "# Ours\n\n## Fix topics\n\nBy urgency.\n");
    const roleDocs = { config: { roles: { backlog: { additions: "own.md" } } }, root: at };
    for (const made of [orchestrator({}, { roleDocs }), guide({}, { roleDocs })]) {
      expect(made.sections).toContain("fix-topics-own");
      expect(made.notes).toEqual([]);
    }
    expect(orchestrator().sections).not.toContain("fix-topics-own");
  });
});

describe("the builder", () => {
  it("has its card as it is, is sent to one that can't be read, or goes by the plan with none", () => {
    const card = builder({ card: { text: "**Won't do:** {{raw}} ovens." } });
    expect(card.sections).toContain("card");
    expect(card.text).toContain("**Won't do:** {{raw}} ovens.");
    expect(builder({ card: "unreadable" }).sections).toContain("bad-card");
    expect(builder().sections).toContain("no-card");
  });

  it("reads the preferences where they are kept, and none where the project has none", () => {
    expect(builder().sections).toContain("prefs-doc");
    expect(builder({}, { prefsInStore: true }).sections).toContain("prefs-store");
    const paths = { ...COMMON.paths, preferences: undefined };
    expect(builder({}, { paths }).sections.filter((s) => s.startsWith("prefs"))).toEqual([]);
  });

  it("runs through or attended, takes over, and works a fix topic in batches", () => {
    expect(builder({ auto: true }).sections.at(-1)).toBe("run-through");
    expect(builder({ resume: true }).sections.slice(-2)).toEqual(["resume", "attended"]);
    expect(builder({ fixes: true }).sections).toContain("fixes-builder");
    // A fix topic's builder ends with `rotate`: it is told to stop what it started too (RISA-5171).
    for (const one of [builder(), builder({ fixes: true })])
      expect(one.text).toContain("Stop what you started before your last step");
  });
});

describe("the planner", () => {
  it("has each part by its fact", () => {
    expect(plan().sections).toEqual(["plan", "bye"]);
    const all = plan({
      storeTopic: true,
      builder: true,
      auto: true,
      items: ["SAM-1", "SAM-2"],
      checklist: "- {{raw}} checks",
    });
    expect(all.sections).toEqual([
      "plan",
      "store-planner",
      "run-through",
      "builder",
      "checklist",
      "store-topic",
      "bye",
    ]);
    for (const said of ["SAM-1 SAM-2", "- {{raw}} checks", "/srv/check-plan"])
      expect(all.text).toContain(said);
  });

  it("asks a fix topic's planner for no PRD (RISA-4326)", () => {
    expect(plan().text).toContain("work/plans/loaf-prd.md, opening");
    const fixes = plan({ fixes: true });
    expect(fixes.sections).toContain("fix-plan");
    expect(fixes.text).not.toContain("work/plans/loaf-prd.md, opening");
  });
});

describe("a slice", () => {
  it("has each part by its fact, its brief last", () => {
    expect(slice().sections).toEqual(["slice", "format"]);
    const all = slice({
      side: { project: "mill", home: "/srv/bakery" },
      redoBrief: "/srv/why.md",
      testFile: true,
      ownSession: true,
      warnings: ["no Tests field", "no Reads field"],
      stack: { portEnv: "web/.env" },
      attempt: { tag: "attempt/3", base: "abc123" },
      mayStepUp: true,
      continuing: true,
      brief: "## Slice 3: {{raw}}",
    });
    expect(all.sections).toEqual([
      "slice",
      "side",
      "redo-brief",
      "test-file",
      "headless",
      "fields-warning",
      "stack",
      "format",
      // An attempt to review stands in for asking for a stronger model.
      "rerun",
      "continue",
      "brief",
    ]);
    for (const said of [
      "/srv/why.md",
      "no Tests field; no Reads field",
      "web/.env",
      "abc123..attempt/3",
      "(slice 3, SAM-9)",
      "  - Stack: no\n  - Reads: none\n",
    ])
      expect(all.text).toContain(said);
    expect(all.text.trimEnd().endsWith("## Slice 3: {{raw}}")).toBe(true);
    expect(slice({ mayStepUp: true }).sections).toContain("step-up");
  });

  it("trusts the commits it continues from, but not a lesser model's attempt", () => {
    const trust = "don't redo committed work";
    expect(slice({ continuing: true }).text).toContain(trust);
    expect(slice({ continuing: true, attempt: { tag: "t", base: "b" } }).text).not.toContain(trust);
  });

  // RISA-3382: a subagent can't message its parent; it asks by ending its turn.
  it("asks by its last message as a subagent, by a message as a session of its own", () => {
    expect(slice().text).toContain("`Question:`");
    const own = slice({ ownSession: true }).text;
    expect(own).not.toContain("`Question:`");
    expect(own).toMatch(/message \S+ --to prd-loaf "<question>"/);
  });

  // RISA-1749: a helper starts in the orchestrator's checkout.
  it("hands a helper its own worktree", () => {
    const helper = slice()
      .text.split("\n")
      .find((l) => l.includes("Explore helper"));
    expect(helper).toContain(SLICE.worktree);
  });
});

// RISA-2482: a declared wait names its condition, which the command requires.
it("every wait a prompt shows how to declare names a condition", () => {
  for (const kind of ["orchestrator", "slice"]) {
    const watches = [...LEAST[kind]().text.matchAll(/job watch [^`]+/g)].map(([cmd]) => cmd);
    expect(watches.length, kind).toBeGreaterThan(0);
    expect(
      watches.filter((cmd) => !/--(for|stop-for|stop-from)\b/.test(cmd)),
      kind,
    ).toEqual([]);
  }
});
