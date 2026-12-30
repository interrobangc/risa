// Each generic role doc ends with a pinned heading: a project's additions continue
// the generic doc's last section (docs.ts), so a fold-in must not move it.
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { sectionOf } from "../shared/headings.ts";
import { SKILLS } from "./docs.ts";
import { LAST_HEADINGS, lastHeading } from "../checks/docs-headings.ts";

const docs = new URL("../docs/", import.meta.url);
const words = new URL("./words/", import.meta.url);

it("pins every generic doc", () => {
  const files = readdirSync(docs)
    .filter((f) => f.endsWith(".md"))
    .sort();
  expect(files).toEqual(Object.keys(LAST_HEADINGS).sort());
});

for (const [file, heading] of Object.entries(LAST_HEADINGS)) {
  it(`${file} ends with ${heading}`, () => {
    const got = lastHeading(readFileSync(new URL(file, docs), "utf8"));
    expect(
      got,
      `loops/docs/${file} must end with "${heading}" (now "${got}"): a project's additions continue the generic doc's last section, so keep it last`,
    ).toBe(heading);
  });
}

// Docs and prompts send readers to a section (`{{prd}} doc machinery "The dispatcher"`):
// each must name a generic doc's heading,
// or `prd doc` prints "no section" (RISA-1051).
const REFS = [/(?:\{\{prd\}\}|\brisa) doc ([a-z-]+) "([^"]+)"/g];

const refsIn = (/** @type {URL} */ dir) =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .flatMap((f) => {
      const text = readFileSync(new URL(f, dir), "utf8");
      return REFS.flatMap((re) =>
        [...text.matchAll(re)].map((m) => ({ from: f, role: m[1], section: m[2] })),
      );
    });

const refs = [
  ...refsIn(docs).map((r) => ({ ...r, from: `loops/docs/${r.from}` })),
  ...refsIn(new URL("../../docs/", import.meta.url)).map((r) => ({ ...r, from: `docs/${r.from}` })),
  ...refsIn(words).map((r) => ({ ...r, from: `loops/roles/words/${r.from}` })),
  ...SKILLS.flatMap((s) =>
    refsIn(new URL(`../plugin/skills/${s}/`, import.meta.url)).map((r) => ({ ...r, from: `skill ${s}` })),
  ),
];

// A cue names its skill's section in prose (`risa:wave`, _For a slice_): a prompt that sends a session
// to a section that isn't there leaves it without the step (RISA-5736).
const cueFiles = [
  ...readdirSync(words).map((f) => ({ from: f, text: readFileSync(new URL(f, words), "utf8") })),
  ...SKILLS.map((s) => ({
    from: `skill ${s}`,
    text: readFileSync(new URL(`../plugin/skills/${s}/SKILL.md`, import.meta.url), "utf8"),
  })),
];
/** The cues in TEXT: each skill and section named together. */
const cuesIn = (/** @type {string} */ text) =>
  [...text.matchAll(/`(?:risa:|\{\{prd\}\} doc )([a-z]+)`(?: \([^)]*\))?(?:, | \()_([^_]+)_/g)].map((m) => ({
    skill: m[1] ?? "",
    section: m[2] ?? "",
  }));
const cues = cueFiles.flatMap(({ from, text }) => cuesIn(text).map((c) => ({ from, ...c })));

it("reads a cue in each form it is written in", () => {
  expect(
    cuesIn("Open `risa:oven`, _Warm it_, or `{{prd}} doc till` (_Count it_); `risa:shelf` alone."),
  ).toEqual([
    { skill: "oven", section: "Warm it" },
    { skill: "till", section: "Count it" },
  ]);
});

it.each(cues)("$from: the $skill skill's $section section exists", ({ skill, section }) => {
  expect(SKILLS).toContain(skill);
  const text = readFileSync(new URL(`../plugin/skills/${skill}/SKILL.md`, import.meta.url), "utf8");
  expect(sectionOf(text, section), `the ${skill} skill has no "${section}" section`).toBeDefined();
});

it("finds section references in the generic docs and the prompts", () => {
  for (const prefix of ["loops/docs/", "loops/roles/words/"])
    expect(refs.filter((r) => r.from.startsWith(prefix)).length, prefix).toBeGreaterThan(0);
});

// Sections only a project's additions have, not the generic doc: each must exist in
// Risa's own additions for that role (docs/<role>.md). A prompt may name one only
// behind compose.ts's fixTopics or in a tool.self branch, where it exists.
const ADDITIONS_ONLY = ["backlog Fix topics"];

it.each(refs)("$from: $role doc's $section section exists", ({ role, section }) => {
  const inAdditions = ADDITIONS_ONLY.includes(`${role} ${section}`);
  const skill = SKILLS.includes(role);
  const file = skill
    ? new URL(`../plugin/skills/${role}/SKILL.md`, import.meta.url)
    : inAdditions
      ? new URL(`../../docs/${role}.md`, import.meta.url)
      : new URL(`${role}.md`, docs);
  const where = inAdditions ? `docs/${role}.md` : `loops/docs/${role}.md`;
  expect(
    sectionOf(readFileSync(file, "utf8"), section),
    `${where} has no "${section}" section`,
  ).toBeDefined();
});

// A prompt also cites its own handbook's sections in prose ("the handbook's _Models_"):
// each must be a heading of that handbook (RISA-1130).
const HANDBOOK = { orchestrator: "orchestrator", plan: "planner", slice: "loop" };
const promptOf = (/** @type {string} */ file) => file.replace(/\.md$/, "");
const cites = Object.entries(HANDBOOK).flatMap(([prompt, role]) =>
  readdirSync(words)
    .filter((f) => f.endsWith(".md") && promptOf(f) === prompt)
    .flatMap((file) =>
      [...readFileSync(new URL(file, words), "utf8").matchAll(/\b(?:the|your) handbook's _([^_]+)_/g)].map(
        (m) => ({ file, role, section: m[1] }),
      ),
    ),
);

it("finds handbook citations in each prompt", () => {
  for (const prompt of Object.keys(HANDBOOK))
    expect(cites.filter((c) => promptOf(c.file) === prompt).length, prompt).toBeGreaterThan(0);
});

it.each(cites)(
  "loops/roles/words/$file: the handbook section $section exists in $role.md",
  ({ role, section }) => {
    const text = readFileSync(new URL(`${role}.md`, docs), "utf8");
    expect(sectionOf(text, section), `loops/docs/${role}.md has no "${section}" section`).toBeDefined();
  },
);

// No prompt or handbook points a role at another role's whole handbook (RISA-2088): a
// doc command with no section (`{{prd}} doc hub`) names the
// file's own role, or it names the one section it needs, or the lines are written in
// place. A prompt's role by OWN_ROLE, keyed by its name (the
// shared rules and other builders have none); a handbook's by its file name. A skill is any
// role's (RISA-4683): it is read whole, at its moment.
const OWN_ROLE = {
  builder: "builder",
  plan: "planner",
  orchestrator: "orchestrator",
  slice: "loop",
  backlog: "backlog",
  "backlog-guide": "backlog",
  hotfix: "hotfix",
  recover: "recovery",
};
const WHOLE = [/(?:\{\{prd\}\}|\brisa) doc ([a-z-]+)(?![a-z-]| "| [A-Z])/g];
const generic = new Set(Object.keys(LAST_HEADINGS));

const wholeIn = (
  /** @type {URL} */ dir,
  /** @type {string} */ prefix,
  /** @type {(f: string) => boolean} */ keep,
  /** @type {(name: string) => string | undefined} */ ownRole = (name) => name,
) =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".md") && keep(f))
    .flatMap((f) => {
      const text = readFileSync(new URL(f, dir), "utf8");
      const own = ownRole(promptOf(f));
      return WHOLE.flatMap((re) =>
        [...text.matchAll(re)]
          .filter((m) => !SKILLS.includes(m[1]))
          .map((m) => ({ from: `${prefix}${f}`, role: m[1], own, pointer: m[0] })),
      );
    });

const wholes = [
  ...wholeIn(docs, "loops/docs/", () => true),
  ...wholeIn(new URL("../../docs/", import.meta.url), "docs/", (f) => generic.has(f)),
  ...wholeIn(
    words,
    "loops/roles/words/",
    () => true,
    (name) => OWN_ROLE[/** @type {keyof typeof OWN_ROLE} */ (name)],
  ),
];

it("finds the whole-handbook pointers", () => {
  expect(wholes.length).toBeGreaterThan(0);
});

it.each(wholes)("$from: $pointer is its own role's handbook", ({ from, role, own, pointer }) => {
  expect(
    role,
    `${from} points at the whole ${role} handbook (${pointer}): name the section it needs, or write the lines in place`,
  ).toBe(own);
});
