// No prompt grows back (RISA-5736): each kind's longest version is within its limit of printed words.
// Counted are Risa's own words, for a project in a fleet with every rule such a project gets. What is
// handed in (a brief, a card, a slice's section) and a list's rows (peers, projects, waits) are given as
// one word or one row, so only the words round them count. It compares no text.
//
// Over a limit: move the how-to into the skill for its moment (loops/plugin/skills), never raise the limit.
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { commitTail } from "../build/commit-tail.ts";
import { headlessPrompt } from "../build/slice-start.ts";
import { formatFields, sliceFields } from "../planning/door.ts";
import { FLAVORS, poolOf } from "../roles/persona.ts";
import { codexPreface } from "../providers/adapters/codex.ts";
import { moveLine } from "../providers/memory-retire.ts";
import { prompt } from "../roles/door.ts";
import { LONG_RUN_TURN_LINE } from "../sessions/agent-cli.ts";
import * as make from "../test-support/prompt-facts.ts";
import { promptLines } from "./fleet-prompt-lines.ts";

/** @typedef {import("../roles/door.ts").PromptKind} Kind */
/** @typedef {Record<string, object>} Axis a fact's versions, each by its name */

const { COMMON } = make;
const { preferences: _preferences, ...noPrefs } = COMMON.paths;
/** Where the preferences are, and whether the session runs on a program with no agents: every kind's. */
const PLACES = [
  { "": {}, "prefs in the store": { prefsInStore: true }, "no prefs": { paths: noPrefs } },
  { "": {}, "on Codex": { noAgentTool: true } },
];
const waits = { "": {}, waits: { waits: [{ id: "w", condition: "w" }] } };
const words = (/** @type {string} */ text) => text.split(/\s+/).filter(Boolean).length;
/** ROLE's longest name in each pack, as facts with EXTRA. */
const worn = (/** @type {string} */ role, extra = {}) =>
  Object.fromEntries(
    FLAVORS.flatMap((flavor) => {
      const [persona] = poolOf(role, flavor).toSorted(
        (a, b) => words(`${b.rank} ${b.name}`) - words(`${a.rank} ${a.name}`),
      );
      return persona
        ? [[`a ${flavor} persona${Object.keys(extra)}`, { ...extra, persona: { persona, flavor } }]]
        : [];
    }),
  );
/** A slice's facts as its plan's FIELDS line gives them, the defaults and warnings of those left out too. */
const planned = (/** @type {string} */ fields) => {
  const read = sliceFields(`## Slice 3: w\n\n${fields}\n`, 3);
  return { fields: formatFields(read).split("\n"), warnings: read.warnings };
};
const flag = (/** @type {string} */ name) => ({ "": {}, [name]: { [name]: true } });
const TOPIC = [flag("fixes"), flag("auto"), flag("storeTopic"), waits];
const BUILDING = [...TOPIC, flag("resume"), { "": {}, "no PRD": { hasPrd: false } }];
const noHub = { "": {}, "no hub": { hub: false } };
/** Only a session that talks to the user wears a persona. */
const talks = { "": {}, ...worn("researcher"), "not interactive": { interactive: false } };
const quoted = { "the user's words in its brief": { brief: "## From the user\n\n- w" } };
const brief = { "": {}, brief: { brief: "w" }, ...quoted };

/** A slice as it is started: in a session of its own, what its launcher adds counts too. */
const started = (/** @type {any} */ { launched, ...own }, /** @type {any} */ common) => {
  const made = make.slice(own, common);
  return launched ? { text: headlessPrompt({ prompt: made.text }) } : made;
};

/** The fleet's rules, for a fleet of one project with no ranks. */
const fleetLine = promptLines(
  /** @type {any} */ ({ store: "s", projects: { bakery: {} }, problems: [], outside: [] }),
  "bakery",
  "bake",
);
/** The memory notice at its longest (memory-retire.ts). */
const memoryLine = moveLine("2 entries", true);
const peer = { name: "p", main: null, backlog: null, lead: null, store: false };

/**
 * Each kind's limit, what makes its prompt, and the facts its versions differ by.
 * @type {Record<Kind, { limit: number, make: (own: any, common: any) => { text: string }, axes: Axis[] }>}
 */
const KINDS = {
  orchestrator: {
    limit: 1500,
    make: make.orchestrator,
    axes: [
      ...BUILDING,
      { "": {}, lander: { waves: "lander" }, "the lander's hold": { waves: "held" } },
      flag("standing"),
    ],
  },
  coordinator: {
    limit: 1300,
    make: (own, { additions, ...common }) =>
      make.coordinator(own, {
        ...common,
        ...(additions
          ? { roleDocs: { config: { roles: { coordinator: { additions: "w" } } }, root: "/" } }
          : {}),
      }),
    axes: [waits, { "": {}, "a shared chat": { chat: "w" } }],
  },
  backlog: {
    limit: 1300,
    make: (own, common) => make.backlog({ fleetLine, ...own }, common),
    axes: [
      waits,
      noHub,
      {
        "": {},
        "a brief": { brief: { text: "w" } },
        "the user's words": { brief: { text: "## From the user\n\n## Directives" } },
        "no brief": { brief: "none" },
      },
      {
        "": {},
        ...worn("backlog"),
        ...worn("backlog", { extra: "w" }),
        "an extra one, not interactive": { extra: "w", interactive: false },
      },
      {
        "": {},
        "a peer here": { peers: [{ ...peer, main: "/w", backlog: "w" }] },
        "a peer with a lead": { peers: [{ ...peer, lead: "w", store: true }] },
        "a peer with none": { peers: [{ ...peer, store: true }] },
      },
      { "": {}, "the memory notice": { memoryLine } },
      { "": {}, "projects that share it": { sharing: ["w"] } },
    ],
  },
  plan: {
    limit: 900,
    make: make.plan,
    axes: [...TOPIC, flag("builder"), { "": {}, items: { items: ["w"] } }],
  },
  builder: {
    limit: 900,
    make: make.builder,
    axes: [
      flag("auto"),
      flag("storeTopic"),
      waits,
      flag("resume"),
      {
        "": {},
        "no PRD": { hasPrd: false },
        card: { card: { text: "w" } },
        "a card not read": { card: "unreadable" },
        // A fix topic has neither a PRD nor a card.
        "a fix topic": { fixes: true, hasPrd: false },
      },
    ],
  },
  tender: { limit: 900, make: (_own, common) => make.LEAST.tender(common), axes: [] },
  hotfix: {
    limit: 800,
    make: make.hotfix,
    axes: [
      // Only the user's own wears a persona, and only another's has its item named.
      {
        "": {},
        ...worn("hotfix"),
        "a coordinator's": { by: "coordinator", item: "w" },
        "an orchestrator's": { by: "orchestrator", item: "w" },
      },
      { "": {}, fix: { fix: "w" } },
      noHub,
    ],
  },
  slice: {
    limit: 800,
    make: started,
    axes: [
      {
        "": {},
        "every field": planned("Stack: no · Reads: w · Tests: w · Model: opus · Blocked by: none · Repo: w"),
        "fields left out": planned("Repo: w · Model: sonnet · Blocked by: none · Check: t.test.mjs"),
        "malformed fields": planned(
          "Repo: w · Stack: off · Model: sonnet · Blocked by: — · Check: t.test.mjs",
        ),
        "a long malformed field": planned(`Stack: ${"w ".repeat(99)}`),
        "no fields": planned(""),
      },
      {
        "": {},
        "an item picked": { commitTail: commitTail(3, [], ["T-1", "T-2"]) },
        "items not read": { commitTail: commitTail(3, [], [], "w") },
        "no item": { commitTail: commitTail(3, []) },
      },
      { "": {}, "no PRD": { hasPrd: false } },
      flag("continuing"),
      { "": {}, "a side project's": { side: { project: "w", home: "/w" } } },
      { "": {}, "a brief": { brief: "w" }, "built again": { redoBrief: "w", brief: "w" } },
      flag("testFile"),
      {
        "": {},
        "a session of its own": { launched: true, ownSession: true },
        // On a program nothing in the background wakes (slice-start.ts).
        "a session of its own, waiting in the foreground": { launched: true },
      },
      { "": {}, "a stack": { stack: { portEnv: "w" } } },
      { "": {}, "an attempt": { attempt: { tag: "w", base: "w" } }, "may step up": { mayStepUp: true } },
    ],
  },
  task: { limit: 750, make: make.task, axes: [{ "": { brief: "w" }, ...quoted }] },
  recover: {
    limit: 750,
    make: (own, common) => prompt("recover", { ...COMMON, ...common, ...own }),
    axes: [{ "": {}, "a stack not back": { notBack: ["w"] } }],
  },
  tidy: { limit: 750, make: (_own, common) => make.LEAST.tidy(common), axes: [] },
  inbox: {
    limit: 750,
    make: make.inbox,
    axes: [
      { "": {}, ...worn("inbox") },
      {
        "": {},
        "a store": { inbox: { store: "w", command: "w", projects: [] } },
        "a store's projects": {
          inbox: { store: "w", command: "w", projects: [{ project: "w", name: "x", main: "/w" }] },
        },
      },
    ],
  },
  researcher: { limit: 650, make: make.researcher, axes: [brief, talks, noHub] },
  lead: { limit: 650, make: make.lead, axes: [brief] },
  "backlog-guide": {
    limit: 200,
    make: (own, common) => prompt("backlog-guide", { ...COMMON, ...common, dispatcher: null, ...own }),
    axes: [{ "": {}, "a dispatcher": { dispatcher: "1" } }],
  },
};
/** The common facts one kind alone turns on. @type {Partial<Record<Kind, Axis[]>>} */
const COMMON_AXES = { coordinator: [{ "": {}, "the project's additions": { additions: true } }] };

/**
 * KIND's longest version: its name and its words. Every pick of every fact together is thousands of
 * renders, so each version of each fact is held in turn, and the other facts are moved to their longest
 * one by one until none makes the prompt longer: each version is in some prompt counted.
 * @param {Kind} kind
 */
function longest(kind) {
  const { make: made, axes: own } = KINDS[kind];
  const common = [...PLACES, ...(COMMON_AXES[kind] ?? [])];
  const axes = [...own, ...common];
  const counted = new Map();
  const count = (/** @type {string[]} */ picks) => {
    const key = picks.join("|");
    if (!counted.has(key)) {
      const facts = picks.map((name, i) => axes[i]?.[name]);
      const text = made(
        Object.assign({}, ...facts.slice(0, own.length)),
        Object.assign({}, ...facts.slice(own.length)),
      ).text;
      counted.set(key, {
        version: picks.filter(Boolean).join(", ") || "plain",
        words: words(text),
      });
    }
    return counted.get(key);
  };
  const plain = axes.map(() => "");
  count(plain);
  for (const [held, axis] of axes.entries())
    for (const name of Object.keys(axis)) {
      let picks = plain.with(held, name);
      for (let grew = true; grew;) {
        grew = false;
        for (const [i, other] of axes.entries())
          for (const pick of i === held ? [] : Object.keys(other)) {
            const next = picks.with(i, pick);
            if (count(next).words <= count(picks).words) continue;
            picks = next;
            grew = true;
          }
      }
    }
  return [...counted.values()].reduce((a, b) => (b.words > a.words ? b : a));
}

describe("a prompt's length", () => {
  // Before every run on Codex, a skeptic's and a job's too, so it is in no kind's own count.
  it.each([true, false])("what a launch on Codex adds is within 120 (the user's own session: %s)", (user) => {
    expect(words(codexPreface(LONG_RUN_TURN_LINE, user))).toBeLessThanOrEqual(120);
  });

  it("has a limit for every kind there are words for", () => {
    const kinds = readdirSync(new URL("../roles/words/", import.meta.url))
      .map((f) => f.replace(/\.md$/, ""))
      .filter((k) => k !== "shared");
    expect(Object.keys(KINDS).sort()).toEqual(kinds.sort());
  });

  it.each(/** @type {Kind[]} */ (Object.keys(KINDS)))(
    "%s: its longest version is within its limit",
    (kind) => {
      const { limit } = KINDS[kind];
      const found = longest(kind);
      expect(
        found.words,
        `the ${kind} prompt (${found.version}) is ${found.words} words, over its limit of ${limit}`,
      ).toBeLessThanOrEqual(limit);
    },
  );
});
