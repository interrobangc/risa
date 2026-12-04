// Each generic role doc ends with a pinned heading: a project's additions continue
// the generic doc's last section (loops/doc.mjs), so a fold-in must not move it.
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { sectionOf } from "./doc.mjs";
import { LAST_HEADINGS, lastHeading } from "./docs-headings.mjs";

const docs = new URL("./docs/", import.meta.url);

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

// Docs and prompts send readers to a section (`{{prd}} doc machinery "The dispatcher"`;
// a prompt's `role_doc orchestrator "Models"`): each must name a generic doc's heading,
// or `prd doc` prints "no section" (RISA-1051).
const REFS = [
  /(?:\{\{prd\}\}|\$prd_cmd|\brisa) doc ([a-z-]+) \\?"([^"\\]+)\\?"/g,
  /\brole_doc ([a-z-]+) (?:"([^"]+)"|(\w+)\))/g,
];

const refsIn = (/** @type {URL} */ dir) =>
  readdirSync(dir)
    .filter((f) => /\.(md|sh)$/.test(f))
    .flatMap((f) => {
      const text = readFileSync(new URL(f, dir), "utf8");
      return REFS.flatMap((re) =>
        [...text.matchAll(re)].map((m) => ({ from: f, role: m[1], section: m[2] ?? m[3] })),
      );
    });

const refs = [
  ...refsIn(docs).map((r) => ({ ...r, from: `loops/docs/${r.from}` })),
  ...refsIn(new URL("../docs/", import.meta.url)).map((r) => ({ ...r, from: `docs/${r.from}` })),
  ...refsIn(new URL("./prompts/", import.meta.url)).map((r) => ({ ...r, from: `loops/prompts/${r.from}` })),
];

it("finds the section references", () => {
  expect(refs.map((r) => `${r.role} ${r.section}`)).toContain("machinery The dispatcher");
  expect(refs.map((r) => `${r.role} ${r.section}`)).toContain("orchestrator Models");
  expect(refs.map((r) => `${r.from}: ${r.role} ${r.section}`)).toEqual(
    expect.arrayContaining([
      "loops/docs/orchestrator.md: loop Hand-off",
      "loops/docs/recovery.md: hub When the hub is down",
      "loops/docs/project-config.md: services Declaring and opting in",
    ]),
  );
});

// Sections only a project's additions have, not the generic doc: each must exist in
// Risa's own additions for that role (docs/<role>.md). A prompt may name one only
// behind fix_topics_rule's additions test or in a tool.self branch, where it exists.
const ADDITIONS_ONLY = ["backlog Fix topics"];

it.each(refs)("$from: $role doc's $section section exists", ({ role, section }) => {
  const inAdditions = ADDITIONS_ONLY.includes(`${role} ${section}`);
  const file = inAdditions ? new URL(`../docs/${role}.md`, import.meta.url) : new URL(`${role}.md`, docs);
  const where = inAdditions ? `docs/${role}.md` : `loops/docs/${role}.md`;
  expect(
    sectionOf(readFileSync(file, "utf8"), section),
    `${where} has no "${section}" section`,
  ).toBeDefined();
});

// A prompt also cites its own handbook's sections in prose ("the handbook's _Models_"):
// each must be a heading of that handbook (RISA-1130).
const HANDBOOK = { "orchestrator.sh": "orchestrator", "plan.sh": "planner", "slice.sh": "loop" };
const cites = Object.entries(HANDBOOK).flatMap(([file, role]) =>
  [
    ...readFileSync(new URL(`./prompts/${file}`, import.meta.url), "utf8").matchAll(
      /\b(?:the|your) handbook's _([^_]+)_/g,
    ),
  ].map((m) => ({ file, role, section: m[1] })),
);

it("finds the handbook citations", () => {
  expect(cites.map((c) => c.section)).toContain("Docs at landing");
});

it.each(cites)(
  "loops/prompts/$file: the handbook section $section exists in $role.md",
  ({ role, section }) => {
    const text = readFileSync(new URL(`${role}.md`, docs), "utf8");
    expect(sectionOf(text, section), `loops/docs/${role}.md has no "${section}" section`).toBeDefined();
  },
);

// No prompt or handbook points a role at another role's whole handbook (RISA-2088): a
// doc command with no section (`{{prd}} doc hub`, `$(role_doc backlog)`) names the
// file's own role, or it names the one section it needs, or the lines are written in
// place. A prompt's role by OWN_ROLE (the shared helpers and other builders have none);
// a handbook's by its file name.
const OWN_ROLE = {
  "plan.sh": "planner",
  "orchestrator.sh": "orchestrator",
  "slice.sh": "loop",
  "backlog.sh": "backlog",
  "hotfix.sh": "hotfix",
  "recover.sh": "recovery",
};
const WHOLE = [
  /(?:\{\{prd\}\}|\$prd_cmd|\brisa) doc ([a-z-]+)(?![a-z-]| \\?"| [A-Z])/g,
  /\$\(role_doc ([a-z-]+)\)/g,
];
const generic = new Set(Object.keys(LAST_HEADINGS));

const wholeIn = (
  /** @type {URL} */ dir,
  /** @type {string} */ prefix,
  /** @type {(f: string) => boolean} */ keep,
) =>
  readdirSync(dir)
    .filter((f) => /\.(md|sh)$/.test(f) && keep(f))
    .flatMap((f) => {
      const text = readFileSync(new URL(f, dir), "utf8");
      const own = f.endsWith(".md") ? f.slice(0, -3) : OWN_ROLE[/** @type {keyof typeof OWN_ROLE} */ (f)];
      return WHOLE.flatMap((re) =>
        [...text.matchAll(re)].map((m) => ({ from: `${prefix}${f}`, role: m[1], own, pointer: m[0] })),
      );
    });

const wholes = [
  ...wholeIn(docs, "loops/docs/", () => true),
  ...wholeIn(new URL("../docs/", import.meta.url), "docs/", (f) => generic.has(f)),
  ...wholeIn(new URL("./prompts/", import.meta.url), "loops/prompts/", () => true),
];

it("finds the whole-handbook pointers", () => {
  expect(wholes.map((w) => `${w.from} ${w.role}`)).toContain("loops/prompts/plan.sh planner");
});

it.each(wholes)("$from: $pointer is its own role's handbook", ({ from, role, own, pointer }) => {
  expect(
    role,
    `${from} points at the whole ${role} handbook (${pointer}): name the section it needs, or write the lines in place`,
  ).toBe(own);
});
