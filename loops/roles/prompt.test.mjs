// Each kind's prompt from its facts (prompt.ts, RISA-4803): which sections each fact turns
// on, what every prompt of a kind always has, and the values it carries, never its words
// (RISA-2879). Pure: no process starts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COMMON,
  LEAST,
  SLICE,
  WORN,
  backlog,
  builder,
  coordinator,
  guide,
  hotfix,
  orchestrator,
  plan,
  slice,
} from "../test-support/prompt-facts.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { prompt } from "./door.ts";
import { notesOf } from "./kinds/backlog.ts";
import { TOPIC } from "../sessions/research.ts";
import { SKILLS_DIR } from "./docs.ts";

/** The text of the skill NAME, and its ## headings. */
const skill = (/** @type {string} */ name) => readFileSync(join(SKILLS_DIR, name, "SKILL.md"), "utf8");
const headings = (/** @type {string} */ name) => [...skill(name).matchAll(/^## (.+)$/gm)].map((m) => m[1]);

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
      lead: ["lead"],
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
    expect(LEAST.tender().text).toContain("`bake tend --mark <key> <mark>`");
    // The marks `tend` takes for what the tender did (sessions/tend.ts), each beside its step.
    for (const mark of ["nudged", "answered", "restarted", "handed"])
      expect(skill("lanes")).toContain(`Mark \`${mark}\``);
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

it("a backlog session carries the projects that share it, the relay the main one's alone", () => {
  const main = backlog({ sharing: ["mill", "well"] });
  expect(main.sections).toEqual(["backlog", "sharing", "sharing-relay", "bye"]);
  const extra = backlog({ sharing: ["mill"], extra: "rye" });
  expect(extra.sections).toEqual(expect.arrayContaining(["sharing", "sharing-read"]));
  expect(extra.sections).not.toContain("sharing-relay");
});

it("each project that shares the chat has a note of its own, a topic research takes, and is told one it can't guess (RISA-5843)", () => {
  const long = `oven-${"works-".repeat(12)}`;
  const names = ["oven-works", "Oven_Works", "oven_works", "oven--works", "Bäckerei", long, `${long}2`];
  // Nor is a name that is another's note made plain.
  names.push(notesOf("Oven_Works").replace("backlog-notes-", ""));
  const notes = names.map(notesOf);
  expect(new Set(notes).size).toBe(names.length);
  for (const note of notes) expect(note).toMatch(TOPIC);
  expect(notes[0]).toBe("backlog-notes-oven-works");
  const { text } = backlog({ sharing: ["oven-works", "Oven_Works"] });
  expect(text).toContain(notes[1]);
  expect(text).not.toMatch(/backlog-notes-oven-works(?!--)/);
});

describe("the backlog's guide", () => {
  it("names a section of the desk skill for each task", () => {
    const sections = [...guide().text.matchAll(/^ {2}- _([^_]+)_/gm)].map((m) => m[1]);
    const desk = headings("desk");
    expect(sections.length).toBeGreaterThan(0);
    expect(desk).toEqual(expect.arrayContaining(sections));
  });

  it("says how the dispatcher runs, by its pid", () => {
    expect(guide().sections).toEqual(["backlog", "guide"]);
    const running = guide({ dispatcher: "4242" });
    expect(running.sections).toEqual(["backlog", "guide", "dispatcher"]);
    expect(running.text).toContain("4242");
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

  it("the coordinator alone is told to keep its own chat quiet, by the rule itself (RISA-6018)", () => {
    const shared = wordsAt(new URL("./words/shared.md", import.meta.url));
    const rule = fragmentText("quiet-chat", shared, { values: new Map(), on: new Set() }).trim();
    expect(rule).not.toBe("");
    expect(LEAST.coordinator().text).toContain(rule);
    expect(LEAST.hotfix().text).not.toContain(rule);
    // Nor is it told the opposite beside it (RISA-6056): no persona's log, no user who follows along.
    const persona = { persona: { rank: "Lieutenant", name: "Tilly" }, flavor: "starfleet" };
    const { text, sections } = coordinator({ persona });
    expect(sections).not.toContain("flavor");
    expect(text).not.toMatch(/\b(captain's log|narration of|follows? (this|your|the) (tab|chat))\b/i);
  });

  it("a coordinator is told whose chat its project shares, and only then", () => {
    expect(coordinator({ chat: "oven-works" }).sections).toEqual(["coordinator", "shares-chat"]);
    expect(LEAST.coordinator().sections).not.toContain("shares-chat");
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
    expect(plan().text).toContain("`bake skeptic run --kind plan`");
    expect(skill("planning")).toContain("`risa skeptic run --kind plan --topic <topic> ");
    expect(orchestrator().text).toContain("work/plans/loaf-prd.md");
    expect(orchestrator({ fixes: true }).sections).toContain("fixes-topic");
    expect(orchestrator().sections).not.toContain("fixes-topic");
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
    });
    expect(all.sections).toEqual(["plan", "run-through", "builder", "store-topic", "bye"]);
    // The skeptic's checklist is printed by a command, never in the prompt (RISA-5736).
    for (const said of ["SAM-1 SAM-2", "skeptic plan --topic loaf --checklist", "/srv/check-plan"])
      expect(all.text).toContain(said);
  });

  it("reads the mail left for it before it began, and answers it (RISA-2970)", () => {
    for (const said of ["`bake messages`", "bake message --reply <id>", "bake messages --done <id>"])
      expect(plan().text).toContain(said);
  });

  it("asks a fix topic's planner for no PRD (RISA-4326)", () => {
    expect(plan().text).toContain("work/plans/loaf-prd.md");
    const fixes = plan({ fixes: true });
    expect(fixes.sections).toContain("fix-plan");
    expect(fixes.text).not.toContain("work/plans/loaf-prd.md");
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
