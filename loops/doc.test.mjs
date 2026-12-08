// pnpm prd doc <role> [section] (doc.mjs): on the sample project (generic alone,
// generic then additions, a replacement, a section, each error), and on the fixture
// project's config (fixture-project/): its role is split, printing the core's generic
// doc with its additions merged in (a ## section naming a generic one at its end), and the sections the prompts and docs name in the
// generic docs (loops/docs/) are in the merged text. This repo's own role
// docs are the project-data check's (project-check.mjs) and its own tests'.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "./config.mjs";
import { overBudget } from "./docs-budget.mjs";
import { LAST_HEADINGS, lastHeading } from "./docs-headings.mjs";
import {
  DocError,
  GENERIC_DIR,
  dropPointer,
  fillNames,
  knownRoles,
  mergeAdditions,
  roleDoc,
  sectionOf,
} from "./doc.mjs";
import { SAMPLE_CONFIG, makeRepo } from "./sample-project/repo.mjs";
import { tempDir, removeTemp } from "./test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const FIXTURE_PROJECT = fileURLToPath(new URL("./fixture-project/risa.json", import.meta.url));
const tmp = realpathSync(tempDir("doc-"));
afterAll(() => removeTemp(tmp));

const GENERIC_PLANNER =
  "# Planner\n\nGeneric intro.\n\n## Shape\n\nGeneric shape.\n\n### Detail\n\nDeep.\n\n## Fields\n\nGeneric fields.\n";
const ADDITIONS = "## Sample's rules\n\nThe sample's own.\n\n```sh\n# not a heading\n```\n";
const MACHINERY = "# Machinery\n\nThe generic machinery.\n";
const SLICE = "# Slice\n\nThe sample's slice doc, whole.\n";

const repo = join(tmp, "sample");
makeRepo(repo, {
  files: {
    "loops/docs/planner.md": GENERIC_PLANNER,
    "loops/docs/machinery.md": MACHINERY,
    "handbook/roles/planner.md": ADDITIONS,
    "handbook/roles/slice.md": SLICE,
  },
});

const doc = (/** @type {string[]} */ ...args) => {
  const env = { ...process.env };
  delete env.RISA_CONFIG;
  return spawnSync(process.execPath, [join(repo, "loops/doc.mjs"), ...args], {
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
    expect(ok("machinery")).toBe(MACHINERY);
  });

  it("prints the generic doc, then the additions", () => {
    expect(ok("planner")).toBe(`${GENERIC_PLANNER}\n${ADDITIONS}`);
  });

  it("leaves out an additions file's opening comment, a pointer for its direct reader", () => {
    const config = { roles: { planner: { additions: "pointed.md" } } };
    writeFileSync(join(repo, "pointed.md"), `<!-- Read it whole: risa doc planner. -->\n\n${ADDITIONS}`);
    expect(roleDoc("planner", { config, root: repo, genericDir: join(repo, "loops/docs") })).toBe(
      `${GENERIC_PLANNER}\n${ADDITIONS}`,
    );
  });

  it("leaves out an additions file's pointer back to this command, keeping its title", () => {
    const config = { roles: { planner: { additions: "pointer.md" } } };
    writeFileSync(
      join(repo, "pointer.md"),
      "# The sample's planner additions\n\nRead after the generic planner doc (`risa doc planner`).\n\n## Fields\n\nThe sample's fields.\n",
    );
    const text = roleDoc("planner", { config, root: repo, genericDir: join(repo, "loops/docs") });
    expect(text).not.toMatch(/Read after/);
    expect(text).toMatch(/The sample's fields\.\n\n# The sample's planner additions\n$/);
    // A paragraph naming another role's doc, or more than a line, is the reader's: it stays.
    const other = "# T\n\nSee `risa doc loop` too.\n\n## A\n";
    expect(dropPointer(other, "planner")).toBe(other);
    expect(dropPointer(other, "loop")).toBe("# T\n\n## A\n");
    const long = "# T\n\nRead after `risa doc loop`,\nthen act.\n";
    expect(dropPointer(long, "loop")).toBe(long);
  });

  it("puts an additions ## section at the end of the generic section it names; the rest follow the doc", () => {
    const config = { roles: { planner: { additions: "targeted.md" } } };
    writeFileSync(
      join(repo, "targeted.md"),
      "Headless first.\n\n## Fields\n\nThe sample's fields.\n\n## Nowhere\n\nUnmatched.\n\n## Shape\n\nThe sample's shape.\n\n```sh\n## Fields\n```\n",
    );
    expect(roleDoc("planner", { config, root: repo, genericDir: join(repo, "loops/docs") })).toBe(
      "# Planner\n\nGeneric intro.\n\n## Shape\n\nGeneric shape.\n\n### Detail\n\nDeep.\n\nThe sample's shape.\n\n```sh\n## Fields\n```\n\n" +
        "## Fields\n\nGeneric fields.\n\nThe sample's fields.\n\nHeadless first.\n\n## Nowhere\n\nUnmatched.\n",
    );
    expect(
      roleDoc("planner", { config, root: repo, genericDir: join(repo, "loops/docs"), section: "Shape" }),
    ).toMatch(/^## Shape\n[\s\S]*The sample's shape\.[\s\S]*```\n$/);
  });

  it("mergeAdditions leaves the generic doc whole when every part is merged", () => {
    expect(mergeAdditions("# T\n\n## A\n\na\n\n## B\n\nb\n", "## A\n\nmore a\n")).toBe(
      "# T\n\n## A\n\na\n\nmore a\n\n## B\n\nb\n",
    );
    expect(mergeAdditions("# T\n\n## A\n\na\n", "## B\n\nb\n")).toBe("# T\n\n## A\n\na\n\n## B\n\nb\n");
  });

  it("prints a replacement alone, byte for byte", () => {
    expect(ok("loop")).toBe(SLICE);
  });

  it("prints one section of the merged doc, its subsections with it", () => {
    expect(ok("planner", "Shape")).toBe("## Shape\n\nGeneric shape.\n\n### Detail\n\nDeep.\n");
    expect(ok("planner", "Detail")).toBe("### Detail\n\nDeep.\n");
    expect(ok("planner", "Sample's rules")).toBe(ADDITIONS);
    expect(ok("planner", "Fields")).toBe("## Fields\n\nGeneric fields.\n");
  });

  it("refuses an unknown role, naming the roles", () => {
    expect(fails("nope")).toMatch(
      /no role "nope" \(the roles: backlog, hotfix, hub, inbox, loop, machinery,/,
    );
  });

  it("refuses an unknown section, and a fenced line is no heading", () => {
    expect(fails("planner", "Nope")).toMatch(/the planner doc has no section "Nope"/);
    expect(fails("planner", "not a heading")).toMatch(/no section/);
  });

  it("refuses a named file that is missing", () => {
    expect(fails("backlog")).toMatch(
      /the backlog role's replacement, handbook\/roles\/backlog.md, is missing/,
    );
  });

  it("with no role, prints the usage and the roles", () => {
    expect(fails()).toMatch(/usage: risa doc <role> \[section\][\s\S]*machinery/);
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
      return spawnSync(process.execPath, [join(renamed, "loops/doc.mjs"), ...args], {
        encoding: "utf8",
        env,
      });
    };
    const usage = run();
    expect(usage.status).toBe(2);
    expect(run("--help").stdout).toMatch(/^usage: samplectl doc <role> \[section\]/);
    expect(usage.stderr).toMatch(/^usage: samplectl doc <role> \[section\]/);
    const unknown = run("nosuchrole");
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toMatch(/^samplectl doc: /);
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
      expect(r.stdout).toMatch(/^usage: .* doc <role> \[section\]\n {2}the roles: .*planner/);
    },
  );
  it("no argument stays exit 2", () => {
    fails();
  });
});

describe("roleDoc's other errors", () => {
  const empty = mkdtempSync(join(tmp, "generic-"));
  it("refuses additions without a generic doc", () => {
    const config = { roles: { planner: { additions: "handbook/roles/planner.md" } } };
    expect(() => roleDoc("planner", { config, root: repo, genericDir: empty })).toThrow(
      /the planner role's generic doc is missing/,
    );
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
    expect(sectionOf(doc, "A")).toBe(doc.slice(0, doc.indexOf("## D")).replace(/\n*$/, "\n"));
    expect(sectionOf(doc, "D")).toBe("## D\n\ny\n");
  });

  it("sectionOf strips a heading's closing #s and ends at its own level or above", () => {
    const doc = "# Top\n\n## A ##\n\na\n\n### Sub\n\ns\n\n## B\n\nb\n";
    expect(sectionOf(doc, "A")).toBe("## A ##\n\na\n\n### Sub\n\ns\n");
    expect(sectionOf(doc, "Sub")).toBe("### Sub\n\ns\n");
    expect(sectionOf("## C#\n\nc\n", "C#")).toBe("## C#\n\nc\n");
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

  it("the fixture's skeptic-pass and what-to-ask additions end the generic sections; its title follows the doc", () => {
    const text = roleDoc("planner", { config, root });
    expect(roleDoc("planner", { config, root, section: "The skeptic pass" })).toMatch(
      /\*\*Redesign\*\*[\s\S]*A skeptic reads the plan and its items cold before anything lands\.\n$/,
    );
    expect(text.match(/^## The skeptic pass$/gm)).toHaveLength(1);
    expect(text.match(/^## What to ask$/gm)).toHaveLength(1);
    expect(roleDoc("planner", { config, root, section: "What to ask" })).toMatch(
      /^## What to ask\n\nOnly what is costly[\s\S]*\*\*Unattended\*\* runs take the recommendation\.\n$/,
    );
    expect(text).toMatch(/\n# The fixture project's planner additions\n$/);
  });

  it("the loop doc's rules-across-PRDs reference names the config's tool.prd", () => {
    expect(config.tool.prd).toBe("pnpm prd");
    expect(roleDoc("loop", { config, root })).toContain(
      `(migrations, seeds, registries, hot files; \`pnpm prd doc orchestrator "Rules across PRDs"\`)`,
    );
  });

  it("each merged doc opens with its title and intro, the generic one first", () => {
    const roles = readdirSync(GENERIC_DIR)
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.slice(0, -3));
    for (const role of roles) expect(roleDoc(role, { config, root }), role).toMatch(/^# .+\n\n[^#\n-].+\n/);
  });

  it.each([
    ["loop", "Loop rules", /- \*\*A fix request is only:\*\*/],
    ["loop", "Hand-off", /^## Hand-off\n\nYour final message:/],
    ["orchestrator", "Models", /^## Models\n\n\*\*Coding goes to opus/],
    ["orchestrator", "Recovery", /\*\*Resuming as orchestrator:\*\*/],
    ["planner", "What to ask", /^## What to ask\n[\s\S]*\*\*Unattended\*\*/],
    ["planner", "The skeptic pass", /^## The skeptic pass\n[\s\S]*\*\*Redesign\*\*/],
    ["backlog", "Deciding what's next", /Orchestrators check in with it/],
    ["machinery", "Worktrees and leases", /\*\*`pnpm prd tidy`\*\*/],
  ])("%s's %s section, which prompts and docs name, is in the merged text", (role, heading, want) => {
    expect(roleDoc(role, { config, root, section: heading })).toMatch(want);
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

describe("the principles doc", () => {
  const RISA = fileURLToPath(new URL("..", import.meta.url));
  const generic = readFileSync(join(GENERIC_DIR, "principles.md"), "utf8");
  /** Each numbered rule in a section: its bold name and its Why line. @param {string} text */
  const rules = (text) => [...text.matchAll(/^\d+\. \*\*[^*]+\*\* .+\n {3}Why: .+$/gm)];

  it("knownRoles lists it, and with no additions it prints the global doc alone", () => {
    expect(knownRoles({})).toContain("principles");
    const text = roleDoc("principles", { config: { roles: {} }, root: RISA });
    expect(text).toBe(fillNames(generic, {}));
    expect(rules(sectionOf(text, "Global code") ?? "")).toHaveLength(9);
    expect(rules(sectionOf(text, "Global planning") ?? "")).toHaveLength(3);
  });

  it("with Risa's additions it prints the global doc, then the Risa section, its pointer left out", () => {
    const config = { roles: { principles: { additions: "docs/principles.md" } } };
    const text = roleDoc("principles", { config, root: RISA });
    expect(text.startsWith(fillNames(generic, config))).toBe(true);
    expect(rules(sectionOf(text, "Risa") ?? "")).toHaveLength(4);
    expect(text).not.toMatch(/Read after/);
  });
});

describe("a denied command in the loop and orchestrator docs (RISA-1702)", () => {
  const read = (/** @type {string} */ name) => readFileSync(join(GENERIC_DIR, name), "utf8");

  it.each([
    ["loop.md", /hand-off or orchestrator/],
    ["orchestrator.md", /to the coordinator or user[\s\S]*Brief slice agents the same\./],
  ])(
    "%s says a denied command ends that line of work, is reported and never reached another way",
    (name, reportTo) => {
      const rule = read(name)
        .split("\n")
        .find((l) => l.startsWith("- **A denied command ends that line of work:**"));
      expect(rule, name).toBeDefined();
      expect(rule).toMatch(reportTo);
      expect(rule).toMatch(/report it/);
      expect(rule).toMatch(
        /never reach it another way \(another tool or command, an exact path after a denied wildcard\)/,
      );
      expect(rule).toMatch(/only a refused chain is split/i);
    },
  );

  it("loop.md no longer gives 'never loosen a permission' as the whole rule", () => {
    expect(read("loop.md")).not.toContain("never loosen a permission");
  });

  it("both docs stay within their budgets and keep their last headings", () => {
    expect(overBudget(GENERIC_DIR).filter((l) => /\/(loop|orchestrator)\.md:/.test(l))).toEqual([]);
    for (const name of ["loop.md", "orchestrator.md"])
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
    expect(part).toBe(`${genericPart.replace(/\n*$/, "")}\n\n- the ledger.\n`);
    expect(roleDoc("slice-rules", { config, root: repo, section: "Done referees" })).toBe(
      sectionOf(generic, "Done referees"),
    );
  });

  it("refuses a replacement as additions only; another role's replacement still prints", () => {
    writeFileSync(join(repo, "rules-whole.md"), "# Mine\n\nNo rules.\n");
    const config = { roles: { "slice-rules": { replacement: "rules-whole.md" } } };
    expect(() => roleDoc("slice-rules", { config, root: repo })).toThrow(DocError);
    expect(() => roleDoc("slice-rules", { config, root: repo })).toThrow(/slice-rules.*additions only/);
    const other = { roles: { machinery: { replacement: "rules-whole.md" } } };
    expect(roleDoc("machinery", { config: other, root: repo })).toBe("# Mine\n\nNo rules.\n");
  });

  it("a section under a new heading follows the generic doc under the project's title", () => {
    const config = additionsFile(
      "rules-new.md",
      "# The sample's slice rules\n\n## No-go areas\n\n- the ledger.\n\n## Pilot areas\n\n- i18n sweeps.\n",
    );
    const text = roleDoc("slice-rules", { config, root: repo });
    expect(text).toMatch(/\n# The sample's slice rules\n\n## Pilot areas\n\n- i18n sweeps\.\n$/);
    for (const heading of ["Sonnet's four tests", "Done referees", "Code checks"])
      expect(sectionOf(text, heading), heading).toBe(sectionOf(generic, heading));
  });
});
