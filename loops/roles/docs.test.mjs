// pnpm prd doc <role> [section] (doc.ts): on the sample project (generic alone,
// generic then additions, a replacement, a section, each error), and on the fixture
// project's config (fixture-project/): its role is split, printing the core's generic
// doc with its additions merged in (a ## section naming a generic one at its end), and the sections the prompts and docs name in the
// generic docs (loops/docs/) are in the merged text. This repo's own role
// docs are the project-data check's (project-check.mjs) and its own tests'.
// Assertions are on what the command resolves (the role, the headings and sections
// found, the exit code), never on a doc's wording (RISA-2879).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { ENFORCED, overBudget } from "../docs-budget.ts";
import { LAST_HEADINGS, lastHeading } from "../checks/docs-headings.ts";
import {
  DocError,
  GENERIC_DIR,
  dropPointer,
  fillNames,
  knownRoles,
  roleDoc,
  startDoc,
  validateDocs,
} from "./docs.ts";
import { headingsOf, mergeAdditions, sectionOf } from "../shared/headings.ts";
import { SAMPLE_CONFIG, makeRepo } from "../sample-project/repo.mjs";
import { tempDir, removeTemp, testTempDir } from "../test-support/test-temp.mjs";

const HERE = new URL("..", import.meta.url).pathname;
const FIXTURE_PROJECT = fileURLToPath(new URL("../fixture-project/risa.json", import.meta.url));
const tmp = realpathSync(tempDir("doc-"));
afterAll(() => removeTemp(tmp));

/** A doc's headings outside fences, each as its #s and text. @param {string} text */
const heads = (text) =>
  headingsOf(text.split("\n")).flatMap((h) => (h ? [`${"#".repeat(h.level)} ${h.text}`] : []));

const GENERIC_PLANNER =
  "# Planner\n\nGeneric intro.\n\n## Shape\n\nGeneric shape.\n\n### Detail\n\nDeep.\n\n## Fields\n\nGeneric fields.\n";
const ADDITIONS = "## Sample's rules\n\nThe sample's own.\n\n```sh\n# not a heading\n```\n";
const MACHINERY = "# Machinery\n\nThe generic machinery.\n";
const SLICE = "# Slice\n\nThe sample's slice doc, whole.\n";
const PLANNER_HEADS = ["# Planner", "## Shape", "### Detail", "## Fields"];

const repo = join(tmp, "sample");
makeRepo(repo, {
  files: {
    "loops/docs/planner.md": GENERIC_PLANNER,
    "loops/docs/machinery.md": MACHINERY,
    "handbook/roles/planner.md": ADDITIONS,
    "handbook/roles/slice.md": SLICE,
  },
});
const sampleDocs = join(repo, "loops/docs");

const doc = (/** @type {string[]} */ ...args) => {
  const env = { ...process.env };
  delete env.RISA_CONFIG;
  return spawnSync(process.execPath, [join(repo, "loops/roles/doc.ts"), ...args], {
    encoding: "utf8",
    env,
  });
};
const ok = (/** @type {string[]} */ ...args) => {
  const r = doc(...args);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return r.stdout;
};
const fails = (/** @type {string[]} */ ...args) => {
  const r = doc(...args);
  expect(r.status).toBe(2);
  expect(r.stdout).toBe("");
  return r.stderr;
};

describe("prd doc on the sample project", () => {
  it("fills the generic docs' command placeholders with the config's names: risa, never pnpm", () => {
    const sample = { ...JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")), roles: {} };
    const roles = readdirSync(GENERIC_DIR)
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.slice(0, -3));
    expect(roles.length).toBeGreaterThan(5);
    let named = 0;
    for (const role of roles) {
      const raw = readFileSync(join(GENERIC_DIR, `${role}.md`), "utf8");
      const text = roleDoc(role, { config: sample, root: repo });
      expect(raw, role).not.toMatch(/\bpnpm (prd|backlog)\b/);
      expect(text, role).not.toMatch(/\bpnpm\b|\{\{/);
      named += (text.match(/`risa /g) ?? []).length;
    }
    expect(named).toBeGreaterThan(20);
  });

  it("no generic doc names a literal backticked prd command: each is {{prd}}", () => {
    for (const f of readdirSync(GENERIC_DIR).filter((f) => f.endsWith(".md"))) {
      const raw = readFileSync(join(GENERIC_DIR, f), "utf8");
      expect(raw.match(/`prd [^`]*`/g) ?? [], f).toEqual([]);
    }
  });

  it("leaves a placeholder a config has no name for", () => {
    expect(fillNames("`{{prd}} land` and `{{backlog}} add`", { tool: { prd: "x", backlog: "x b" } })).toBe(
      "`x land` and `x b add`",
    );
    expect(fillNames("`{{prd}} land`", {})).toBe("`{{prd}} land`");
    // The hotfix branch prefix: the config's, else hotfix/ (RISA-1727).
    expect(fillNames("`{{hotfix}}x`", { branches: { prefixes: { hotfix: "fix/" } } })).toBe("`fix/x`");
    expect(fillNames("`{{hotfix}}x`", {})).toBe("`hotfix/x`");
  });

  it("prints a generic doc alone when the config names nothing for the role", () => {
    expect(ok("machinery")).toBe(readFileSync(join(sampleDocs, "machinery.md"), "utf8"));
  });

  it("prints the generic doc, then the additions", () => {
    expect(heads(ok("planner"))).toEqual([...PLANNER_HEADS, "## Sample's rules"]);
  });

  it("prints the builder's doc with a project's additions (RISA-4686)", () => {
    writeFileSync(join(repo, "builder-adds.md"), "## Sample's builder rules\n\nThe sample's own.\n");
    const config = { roles: { builder: { additions: "builder-adds.md" } } };
    const text = roleDoc("builder", { config, root: repo });
    const generic = readFileSync(join(GENERIC_DIR, "builder.md"), "utf8");
    expect(heads(text)).toEqual([...heads(generic), "## Sample's builder rules"]);
  });

  it("leaves out an additions file's opening comment, a pointer for its direct reader", () => {
    const config = { roles: { planner: { additions: "pointed.md" } } };
    writeFileSync(join(repo, "pointed.md"), `<!-- Read it whole: risa doc planner. -->\n\n${ADDITIONS}`);
    const text = roleDoc("planner", { config, root: repo, genericDir: sampleDocs });
    expect(heads(text)).toEqual([...PLANNER_HEADS, "## Sample's rules"]);
    expect(text).not.toContain("<!--");
  });

  it("leaves out an additions file's pointer back to this command, keeping its title", () => {
    const config = { roles: { planner: { additions: "pointer.md" } } };
    writeFileSync(
      join(repo, "pointer.md"),
      "# The sample's planner additions\n\nRead after the generic planner doc (`risa doc planner`).\n\n## Fields\n\nThe sample's fields.\n",
    );
    const text = roleDoc("planner", { config, root: repo, genericDir: sampleDocs });
    expect(text).not.toContain("risa doc planner");
    expect(heads(text)).toEqual([...PLANNER_HEADS, "# The sample's planner additions"]);
    // A paragraph naming another role's doc, or more than a line, is the reader's: it stays.
    const other = "# T\n\nSee `risa doc loop` too.\n\n## A\n";
    expect(dropPointer(other, "planner")).toBe(other);
    expect(dropPointer(other, "loop")).not.toContain("risa doc loop");
    expect(heads(dropPointer(other, "loop"))).toEqual(["# T", "## A"]);
    const long = "# T\n\nRead after `risa doc loop`,\nthen act.\n";
    expect(dropPointer(long, "loop")).toBe(long);
  });

  it("puts an additions ## section at the end of the generic section it names; the rest follow the doc", () => {
    const config = { roles: { planner: { additions: "targeted.md" } } };
    writeFileSync(
      join(repo, "targeted.md"),
      "Headless first.\n\n## Fields\n\nThe sample's fields.\n\n## Nowhere\n\nUnmatched.\n\n## Shape\n\nThe sample's shape.\n\n```sh\n## Fields\n```\n",
    );
    const text = roleDoc("planner", { config, root: repo, genericDir: sampleDocs });
    expect(heads(text)).toEqual([...PLANNER_HEADS, "## Nowhere"]);
    const shape = /** @type {string} */ (sectionOf(text, "Shape"));
    const fields = /** @type {string} */ (sectionOf(text, "Fields"));
    expect(shape.indexOf("Deep.")).toBeLessThan(shape.indexOf("The sample's shape."));
    expect(fields.indexOf("Generic fields.")).toBeLessThan(fields.indexOf("The sample's fields."));
    expect(fields.indexOf("The sample's fields.")).toBeLessThan(fields.indexOf("Headless first."));
    expect(roleDoc("planner", { config, root: repo, genericDir: sampleDocs, section: "Shape" })).toBe(shape);
  });

  it("mergeAdditions leaves the generic doc whole when every part is merged", () => {
    const merged = mergeAdditions("# T\n\n## A\n\na\n\n## B\n\nb\n", "## A\n\nmore a\n");
    expect(heads(merged)).toEqual(["# T", "## A", "## B"]);
    expect(sectionOf(merged, "A")).toContain("more a");
    expect(heads(mergeAdditions("# T\n\n## A\n\na\n", "## B\n\nb\n"))).toEqual(["# T", "## A", "## B"]);
  });

  it("prints a replacement alone, byte for byte", () => {
    expect(ok("loop")).toBe(readFileSync(join(repo, "handbook/roles/slice.md"), "utf8"));
  });

  it("prints one section of the merged doc, its subsections with it", () => {
    expect(heads(ok("planner", "Shape"))).toEqual(["## Shape", "### Detail"]);
    expect(heads(ok("planner", "Detail"))).toEqual(["### Detail"]);
    expect(heads(ok("planner", "Sample's rules"))).toEqual(["## Sample's rules"]);
    expect(heads(ok("planner", "Fields"))).toEqual(["## Fields"]);
  });

  it("refuses an unknown role, naming it and the roles", () => {
    const err = fails("nope");
    expect(err).toContain('"nope"');
    expect(err).toContain("machinery");
  });

  it("refuses an unknown section, and a fenced line is no heading", () => {
    expect(fails("planner", "Nope")).toContain('"Nope"');
    fails("planner", "not a heading");
  });

  it("refuses a named file that is missing, naming it", () => {
    expect(fails("backlog")).toContain("handbook/roles/backlog.md");
  });

  it("with no role, exits 2 naming the roles", () => {
    expect(fails()).toContain("machinery");
  });

  it("names the configured command in its usage and errors, never prd", () => {
    const renamed = join(tmp, "renamed");
    makeRepo(renamed, { files: { "loops/docs/machinery.md": MACHINERY } });
    const config = JSON.parse(readFileSync(join(renamed, "risa.json"), "utf8"));
    config.tool = { ...config.tool, prd: "samplectl", backlog: "samplectl backlog" };
    writeFileSync(join(renamed, "risa.json"), JSON.stringify(config));
    const run = (/** @type {string[]} */ ...args) => {
      const env = { ...process.env };
      delete env.RISA_CONFIG;
      return spawnSync(process.execPath, [join(renamed, "loops/roles/doc.ts"), ...args], {
        encoding: "utf8",
        env,
      });
    };
    const usage = run();
    expect(usage.status).toBe(2);
    expect(run("--help").stdout).toContain("samplectl doc");
    expect(usage.stderr).toContain("samplectl doc");
    const unknown = run("nosuchrole");
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("samplectl doc");
    expect(usage.stderr + unknown.stderr).not.toMatch(/\bprd doc\b/);
  });
});

describe("doc help", () => {
  it.each([["--help"], ["-h"], ["help"], ["planner", "--help"], ["planner", "-h"]])(
    "%s prints the usage and the roles on stdout, exit 0",
    (...args) => {
      const r = doc(...args);
      expect(r.status).toBe(0);
      expect(r.stderr).toBe("");
      expect(r.stdout).toContain("planner");
    },
  );
  it("no argument stays exit 2", () => {
    fails();
  });
  // A trailing help flag after a section is a help request, not part of its name (RISA-2287).
  it.each([
    ["planner", "Shape", "--help"],
    ["planner", "Shape", "-h"],
    ["planner", "Sample's", "rules", "--help"],
    ["nosuchrole", "Shape", "--help"],
  ])("%s %s %s prints the usage, not the section, exit 0", (...args) => {
    const out = ok(...args);
    expect(out).toContain("machinery");
    expect(heads(out)).toEqual([]);
    expect(out).not.toContain("Generic shape.");
    expect(out).not.toContain("The sample's own.");
  });
  it("a section without the flag still prints it; an unknown one still exits 2", () => {
    expect(heads(ok("planner", "Shape"))).toEqual(["## Shape", "### Detail"]);
    expect(fails("planner", "no such section")).toContain('"no such section"');
  });
});

describe("roleDoc's other errors", () => {
  const empty = mkdtempSync(join(tmp, "generic-"));
  it("refuses additions without a generic doc", () => {
    const config = { roles: { planner: { additions: "handbook/roles/planner.md" } } };
    expect(() => roleDoc("planner", { config, root: repo, genericDir: empty })).toThrow(DocError);
  });

  it("refuses a role naming both", () => {
    const config = { roles: { loop: { additions: "a.md", replacement: "b.md" } } };
    expect(() => roleDoc("loop", { config, root: repo, genericDir: empty })).toThrow(DocError);
  });

  it("sectionOf finds nothing for a missing heading", () => {
    expect(sectionOf("# A\n\nx\n", "B")).toBeUndefined();
  });

  it("sectionOf closes a fence only on its own marker", () => {
    // A ``` inside a ~~~ fence, and a shorter ``` inside a ```` one, don't close it.
    const doc = "## A\n\n~~~\n```\n## B\n~~~\n\n````\n```\n## C\n````\n\nx\n\n## D\n\ny\n";
    expect(sectionOf(doc, "B")).toBeUndefined();
    expect(sectionOf(doc, "C")).toBeUndefined();
    expect(heads(/** @type {string} */ (sectionOf(doc, "A")))).toEqual(["## A"]);
    expect(heads(/** @type {string} */ (sectionOf(doc, "D")))).toEqual(["## D"]);
  });

  it("sectionOf strips a heading's closing #s and ends at its own level or above", () => {
    const doc = "# Top\n\n## A ##\n\na\n\n### Sub\n\ns\n\n## B\n\nb\n";
    expect(heads(/** @type {string} */ (sectionOf(doc, "A")))).toEqual(["## A", "### Sub"]);
    expect(heads(/** @type {string} */ (sectionOf(doc, "Sub")))).toEqual(["### Sub"]);
    expect(sectionOf("## C#\n\nc\n", "C#")).toBeDefined();
  });
});

describe("what a planner reads as it starts (RISA-5736)", () => {
  const PLANNER =
    "# Planner\n\nIntro.\n\n## From idea to plan\n\nSteps.\n\n## What to ask\n\nScope.\n\n## The plan template\n\nLong.\n";
  const OWN =
    "<!-- mine -->\n\n## What to ask\n\nThe price.\n\n## The plan template\n\nA column more.\n\n## Ovens\n\nOnly two.\n";
  /** The start reading with GENERIC as the core's doc and the project's ENTRY for the role. */
  const start = (
    /** @type {string} */ generic,
    /** @type {Record<string, string>} */ entry = {},
    own = OWN,
  ) => {
    const at = realpathSync(testTempDir("start-doc-"));
    writeFileSync(join(at, "planner.md"), generic);
    writeFileSync(join(at, "own.md"), own);
    const { config } = loadConfig({ path: SAMPLE_CONFIG });
    return startDoc("planner", {
      config: { ...config, roles: { planner: entry } },
      root: at,
      genericDir: at,
    });
  };

  it("is the two sections merged, and the rest of the project's additions, none of the generic's", () => {
    const text = start(PLANNER, { additions: "own.md" });
    expect(heads(text)).toEqual([
      "## From idea to plan",
      "## What to ask",
      "## The plan template",
      "## Ovens",
    ]);
    expect(sectionOf(text, "What to ask")).toMatch(/Scope\.[\s\S]*The price\./);
    expect(sectionOf(text, "The plan template")).toContain("A column more.");
    expect(text).not.toContain("Long.");
    expect(text.match(/The price\./g)).toHaveLength(1);
  });

  it("takes a start section by its own level, and leaves what comes before the additions' headings", () => {
    const text = start(
      PLANNER,
      { additions: "own.md" },
      "Read this first.\n\n## From idea to plan\n\n### What to ask\n\nNested.\n\n```md\n## What to ask\n```\n",
    );
    expect(heads(text).filter((h) => h === "## What to ask")).toHaveLength(1);
    expect(text).toContain("Scope.");
    expect(text).toContain("Read this first.");
    expect(text.match(/Nested\./g)).toHaveLength(1);
  });

  it("is the two sections alone with no additions", () => {
    expect(heads(start(PLANNER))).toEqual(["## From idea to plan", "## What to ask"]);
  });

  it("is the whole doc where the project replaced it, or the generic one lacks a section", () => {
    expect(start(PLANNER, { replacement: "own.md" })).toContain("Only two.");
    expect(start(PLANNER.replace("## What to ask", "## Asking"))).toContain("Long.");
  });

  it("is refused for another role", () => {
    const { config, root } = loadConfig({ path: SAMPLE_CONFIG });
    expect(() => startDoc("builder", { config, root })).toThrow(/planner/);
  });
});

describe("the fixture project's roles", () => {
  const { config, root } = loadConfig({ path: FIXTURE_PROJECT });

  const split = Object.entries(config.roles).filter(([, e]) => e.additions);

  it("its one role is split: generic plus additions, none a replacement", () => {
    expect(Object.values(config.roles).filter((e) => e.replacement)).toEqual([]);
    expect(split.map(([role]) => role)).toEqual(["planner"]);
  });

  it.each(split)("%s prints the core's generic doc with the project's additions merged in", (role, entry) => {
    const generic = readFileSync(join(HERE, "docs", `${role}.md`), "utf8");
    const additions = readFileSync(join(root, entry.additions), "utf8");
    expect(roleDoc(role, { config, root })).toBe(
      fillNames(mergeAdditions(generic, additions.replace(/^<!--.*-->\n\n/, "")), config),
    );
  });

  it.each(["The skeptic pass", "What to ask"])(
    "the fixture's %s additions end that generic section, which stays one heading",
    (heading) => {
      const text = roleDoc("planner", { config, root });
      expect(heads(text).filter((h) => h === `## ${heading}`)).toHaveLength(1);
      const added = /** @type {string} */ (
        sectionOf(readFileSync(join(root, config.roles.planner.additions), "utf8"), heading)
      );
      const body = fillNames(added.slice(added.indexOf("\n")), config).trim();
      expect(body).not.toBe("");
      expect(/** @type {string} */ (sectionOf(text, heading)).trimEnd().endsWith(body)).toBe(true);
    },
  );

  it("the fixture's additions title follows the merged doc", () => {
    const additions = readFileSync(join(root, config.roles.planner.additions), "utf8");
    const title = heads(additions).find((h) => h.startsWith("# "));
    expect(title).toBeDefined();
    expect(heads(roleDoc("planner", { config, root })).at(-1)).toBe(title);
  });

  it("the loop doc's section reference names the config's tool.prd", () => {
    expect(config.tool.prd).toBe("pnpm prd");
    expect(roleDoc("loop", { config, root })).toContain(`pnpm prd doc orchestrator "Rules across PRDs"`);
  });

  it("each merged doc opens with its title and intro, the generic one first", () => {
    const roles = readdirSync(GENERIC_DIR)
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.slice(0, -3));
    for (const role of roles) expect(roleDoc(role, { config, root }), role).toMatch(/^# .+\n\n[^#\n-].+\n/);
  });

  it.each([
    ["loop", "Loop rules"],
    ["orchestrator", "Models"],
    ["orchestrator", "Recovery"],
    ["planner", "What to ask"],
    ["planner", "The skeptic pass"],
    ["backlog", "Deciding what's next"],
    ["machinery", "Worktrees and leases"],
  ])("%s's %s section, which prompts and docs name, is in the merged text", (role, heading) => {
    const part = roleDoc(role, { config, root, section: heading });
    expect(heads(part)[0]).toMatch(new RegExp(`^#+ ${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
  });

  it("no core file outside the tests names a docs/agents/ path", () => {
    /** @param {string} dir @returns {string[]} */
    const walk = (dir) =>
      readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    const naming = walk(HERE)
      .filter((p) => !p.endsWith(".test.mjs") && !p.endsWith("golden.txt"))
      .filter((p) => readFileSync(p, "utf8").includes("docs/agents/"))
      .map((p) => relative(HERE, p));
    expect(naming).toEqual([]);
  });
});

describe("validateDocs", () => {
  it("names an entry's missing file, a doc that can't be put together, and a doc no role names", () => {
    const root = join(tmp, "docs-check");
    mkdirSync(join(root, "handbook"), { recursive: true });
    for (const f of ["taste.md", "planner.md", "stray.md"])
      writeFileSync(join(root, "handbook", f), "## Harbour\n\nSeals.\n");
    const planner = { additions: "handbook/planner.md" };
    const preferences = "handbook/taste.md";
    const lines = (/** @type {any} */ roles, /** @type {string | undefined} */ prefs) =>
      validateDocs({ config: { roles }, root, preferences: prefs }).map((l) => l.split(":")[0]);
    expect(lines({ planner }, undefined)).toEqual([]);
    expect(lines({ planner }, preferences)).toEqual(["handbook/stray.md"]);
    expect(lines({ planner: { additions: "gone.md" } }, undefined)).toEqual(["gone.md"]);
    expect(lines({ check: { replacement: "handbook/planner.md" } }, undefined)).toEqual([
      "handbook/planner.md",
    ]);
  });
});

describe("the principles doc", () => {
  const RISA = fileURLToPath(new URL("../..", import.meta.url));
  const generic = readFileSync(join(GENERIC_DIR, "principles.md"), "utf8");

  it("knownRoles lists it, and with no additions it prints the global doc alone", () => {
    expect(knownRoles({})).toContain("principles");
    const text = roleDoc("principles", { config: { roles: {} }, root: RISA });
    expect(text).toBe(fillNames(generic, {}));
    expect(heads(text)).toEqual(expect.arrayContaining(["## Global code", "## Global planning"]));
  });

  it("with Risa's additions it prints the global doc, then the Risa section", () => {
    const config = { roles: { principles: { additions: "docs/principles.md" } } };
    const text = roleDoc("principles", { config, root: RISA });
    expect(text.startsWith(fillNames(generic, config))).toBe(true);
    expect(heads(text)).toEqual([...heads(generic), "# Risa's principles additions", "## Risa"]);
  });
});

describe("a denied command in the loop and orchestrator docs (RISA-1702)", () => {
  const read = (/** @type {string} */ name) => readFileSync(join(GENERIC_DIR, name), "utf8");

  it.each([
    ["loop.md", "Reads and turns"],
    ["orchestrator.md", "Starting and steering"],
  ])("%s has the denied-command rule under %s", (name, heading) => {
    const part = sectionOf(read(name), heading);
    expect(part, `${name} has no "${heading}" section`).toBeDefined();
    const leads = /** @type {string} */ (part)
      .split("\n")
      .flatMap((l) => /^- \*\*([^*]+)\*\*/.exec(l)?.[1] ?? []);
    expect(leads).toContain("A denied command ends that line of work:");
  });

  it("both docs stay within their budgets and keep their last headings", () => {
    expect(overBudget(GENERIC_DIR).filter((l) => ENFORCED.some((name) => l.includes(`/${name}:`)))).toEqual(
      [],
    );
    for (const name of ENFORCED)
      expect(lastHeading(read(name)), name).toBe(
        LAST_HEADINGS[/** @type {keyof typeof LAST_HEADINGS} */ (name)],
      );
  });
});

describe("the slice rules doc, append-only (RISA-2117)", () => {
  const generic = readFileSync(join(GENERIC_DIR, "slice-rules.md"), "utf8");
  const additionsFile = (/** @type {string} */ name, /** @type {string} */ text) => {
    writeFileSync(join(repo, name), text);
    return { roles: { "slice-rules": { additions: name } } };
  };

  it("a project's line under ## No-go areas follows the generic lines, in that section", () => {
    const config = additionsFile(
      "rules-nogo.md",
      "# The sample's slice rules\n\n## No-go areas\n\n- the ledger.\n",
    );
    const part = roleDoc("slice-rules", { config, root: repo, section: "No-go areas" });
    const genericPart = /** @type {string} */ (sectionOf(generic, "No-go areas"));
    expect(heads(part)).toEqual(heads(genericPart));
    expect(part.startsWith(genericPart.trimEnd())).toBe(true);
    expect(part.indexOf("- the ledger.")).toBeGreaterThan(genericPart.trimEnd().length);
    expect(roleDoc("slice-rules", { config, root: repo, section: "Done referees" })).toBe(
      sectionOf(generic, "Done referees"),
    );
  });

  it("refuses a replacement as additions only; another role's replacement still prints", () => {
    writeFileSync(join(repo, "rules-whole.md"), "# Mine\n\nNo rules.\n");
    const config = { roles: { "slice-rules": { replacement: "rules-whole.md" } } };
    expect(() => roleDoc("slice-rules", { config, root: repo })).toThrow(DocError);
    const other = { roles: { machinery: { replacement: "rules-whole.md" } } };
    expect(roleDoc("machinery", { config: other, root: repo })).toBe(
      readFileSync(join(repo, "rules-whole.md"), "utf8"),
    );
  });

  it("a section under a new heading follows the generic doc under the project's title", () => {
    const config = additionsFile(
      "rules-new.md",
      "# The sample's slice rules\n\n## No-go areas\n\n- the ledger.\n\n## Pilot areas\n\n- i18n sweeps.\n",
    );
    const text = roleDoc("slice-rules", { config, root: repo });
    expect(heads(text)).toEqual([...heads(generic), "# The sample's slice rules", "## Pilot areas"]);
    for (const heading of ["Sonnet's four tests", "Done referees", "Code checks"])
      expect(sectionOf(text, heading), heading).toBe(sectionOf(generic, heading));
  });
});

describe("the coordinator doc (RISA-2111)", () => {
  const RISA = fileURLToPath(new URL("../..", import.meta.url));
  const WORDS = fileURLToPath(new URL("./words", import.meta.url));
  const names = { tool: { prd: "risa", backlog: "risa backlog" } };

  it("prints with every placeholder filled, and a project's additions merge into it", () => {
    const plain = roleDoc("coordinator", { config: { roles: {}, ...names }, root: tmp });
    expect(heads(plain)[0]).toBe("# Coordinator");
    expect(plain).not.toContain("{{");
    writeFileSync(
      join(tmp, "coordinator-additions.md"),
      "# The sample's coordinator\n\n## Its limits\n\n- never the ledger.\n\n## Its own\n\nMore.\n",
    );
    const config = { roles: { coordinator: { additions: "coordinator-additions.md" } }, ...names };
    const text = roleDoc("coordinator", { config, root: tmp });
    expect(sectionOf(text, "Its limits")?.trimEnd().endsWith("- never the ledger.")).toBe(true);
    expect(heads(text).slice(-2)).toEqual(["# The sample's coordinator", "## Its own"]);
  });

  it("every role with a prompt that Risa's config or knownRoles names has a generic doc", () => {
    const { config } = loadConfig({ path: join(RISA, "risa.json") });
    const prompted = knownRoles(config).filter((role) => existsSync(join(WORDS, `${role}.md`)));
    expect(prompted).toContain("coordinator");
    expect(prompted.filter((role) => !existsSync(join(GENERIC_DIR, `${role}.md`)))).toEqual([]);
  });
});
