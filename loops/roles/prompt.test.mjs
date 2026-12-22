// A standing kind's prompt from its facts (prompt.ts, RISA-4803): which sections each fact turns
// on, what every prompt of a kind always has, and the values it carries, never its words
// (RISA-2879). Pure: no process starts.
import { describe, expect, it } from "vitest";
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
  skepticRuns: false,
};
const BACKLOG = { brief: null, peers: [], fleetLine: "", memoryLine: "", waits: [], persona: null };
const HOTFIX = { name: "trim", by: null, item: null, fix: null, persona: null };
const TRUNK_INBOX = {
  mainPrd: "bake -C /srv/bakery",
  inbox: { command: "bake -C /srv/bakery list" },
  persona: null,
};
const WORN = { persona: { rank: "Admiral", name: "Morrow" }, flavor: "starfleet" };

const backlog = (extra = {}, common = {}) =>
  prompt("backlog", { ...COMMON, ...common, ...BACKLOG, ...extra });
const guide = (extra = {}, common = {}) =>
  prompt("backlog-guide", { ...COMMON, ...common, task: null, dispatcher: null, ...extra });
const hotfix = (extra = {}, common = {}) => prompt("hotfix", { ...COMMON, ...common, ...HOTFIX, ...extra });

/** Each kind with the least its facts may hold. @type {Record<string, (common?: object) => import("./door.ts").Prompt>} */
const LEAST = {
  backlog: (common) => backlog({}, common),
  "backlog-guide": (common) => guide({}, common),
  coordinator: (common) => prompt("coordinator", { ...COMMON, ...common, waits: [] }),
  hotfix: (common) => hotfix({}, common),
  inbox: (common) => prompt("inbox", { ...COMMON, ...common, ...TRUNK_INBOX }),
  recover: (common) => prompt("recover", { ...COMMON, ...common }),
  researcher: (common) =>
    prompt("researcher", { ...COMMON, ...common, name: "flows", brief: null, persona: null }),
  task: (common) => prompt("task", { ...COMMON, ...common, name: "ship-v1", brief: "Ship it." }),
  tender: (common) => prompt("tender", { ...COMMON, ...common }),
  tidy: (common) => prompt("tidy", { ...COMMON, ...common }),
};

describe("every standing kind", () => {
  it("has the sections its role always has, and no other without a fact that asks for it", () => {
    expect(Object.fromEntries(Object.entries(LEAST).map(([kind, make]) => [kind, make().sections]))).toEqual({
      backlog: ["backlog", "bye"],
      "backlog-guide": ["backlog", "guide"],
      coordinator: ["coordinator"],
      hotfix: ["hotfix", "ask-first", "bye"],
      inbox: ["inbox"],
      recover: ["recover", "bye"],
      researcher: ["researcher"],
      task: ["task", "brief"],
      tender: ["tender"],
      tidy: ["tidy"],
    });
  });

  it.each(Object.keys(LEAST))(
    "%s: leaves no mark unfilled, and chooses by the program and the skeptic",
    (kind) => {
      const { text, sections } = LEAST[kind]();
      expect(text).not.toMatch(/\{\{|undefined|\bnull\b/);
      expect(text.endsWith("\n")).toBe(true);
      const both = LEAST[kind]({ noAgentTool: true, skepticRuns: true });
      expect(both.sections).toEqual(["skeptic-run", "no-agent-tool", ...sections]);
    },
  );

  it("names the report command wherever a kind reports, the inbox's on the main checkout", () => {
    for (const kind of ["hotfix", "recover", "tidy", "tender"])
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
    const peer = { name: "far", main: null, backlog: null, home: null, store: true };
    const one = backlog({ peers: [peer] });
    expect(one.sections).toContain("peers");
    expect(one.text).toContain("far");
    const near = { name: "near", main: "/srv/near", backlog: "near list", home: "boxone", store: true };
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

  it("keeps the generic fix topics when the project's own file is missing", () => {
    const roleDocs = { config: { roles: { backlog: { additions: "no-such.md" } } }, root: "/srv/bakery" };
    expect(guide({}, { roleDocs }).sections).toEqual(["backlog", "guide"]);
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
    const researcher = prompt("researcher", { ...COMMON, name: "flows", brief: text, persona });
    expect(researcher.sections).toEqual(["researcher", "brief", "flavor"]);
    const task = prompt("task", { ...COMMON, name: "ship-v1", brief: text });
    for (const p of [researcher, task]) expect(p.text).toContain('- "ship it"');
    expect(task.text).not.toBe(prompt("task", { ...COMMON, name: "ship-v1", brief: '- "ship it"' }).text);
  });
});
