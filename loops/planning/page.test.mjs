// Planning against its page (PAGE.md, RISA-4925): the door exports what seal.json lists and no more
// and loads with require() beside no backlog/ and on a broken config, the seal stops an import it doesn't list, and no
// module here names what planning must never know.
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));

/** The names of an ask's, a landing's and a skeptic's modules in TEXT, by path, and a skeptic by any name. @param {string} text */
const neverNames = (text) =>
  text.match(/\b(?:asks|landing)\/[\w-]+|\b(?:card-gate|landed)\.(?:ts|mjs)\b|skeptic\w*/gi) ?? [];

/** What the seal says of an import from FROM (its context) to TO. */
const imported = (
  /** @type {[string, string]} */ [from, fromContext],
  /** @type {[string, string]} */ [to, toContext],
) =>
  brokenSeals(
    /** @type {any} */ ({ edges: [{ from, to, fromContext, toContext }], fromShared: [], required: [] }),
    { planning: /** @type {any} */ ({ ...seal, leaving: {} }) },
  );

const ROOT = join(HERE, "../..");
/** The code outside planning, tests and their helpers aside: each file's lines, its comments' left out. */
const outside = () =>
  ["loops", "backlog", "ci", "release", "bin"].flatMap((top) =>
    readdirSync(join(ROOT, top), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && (/\.(?:ts|mjs|sh)$/.test(f.name) || top === "bin"))
      .map((f) => relative(ROOT, join(f.parentPath, f.name)))
      .filter((f) => !/^loops\/(?:planning|test-support)\/|\/node_modules\/|\.test\.mjs$|-fixture\./.test(f))
      .map((file) => ({ file, lines: codeLines(readFileSync(join(ROOT, file), "utf8")) })),
  );
const codeLines = (/** @type {string} */ text) =>
  text.split("\n").filter((l) => !/^\s*(?:\/\/|\/?\*|#(?!#))/.test(l));

/** Whether LINE looks for a plan's _Status_: its heading, in a pattern or a string, or its name handed to a section reader. */
const findsStatus = (/** @type {string} */ line) =>
  /##(?:\s|\\s|\[[^\]]*\])[+*]?\s*Status\b|\bsection\w*\(.*["']Status["']/i.test(line);

/** Whether LINE builds a plan's path: a topic's name before a plan file's ending, not a link's target. */
const buildsPlanPath = (/** @type {string} */ line) =>
  /\$(?:\w+|\{[^}]*\})-(?:(?:plan|prd|history)|\$\{?(?:\w*kind\w*|1)\}?)\.md|-plan\\\.md\$?\/\.exec/i.test(
    line,
  );

/** Who builds a plan's path outside planning, and why. */
const PATHS_ELSEWHERE = {
  "backlog/topic-facts.ts": "backlog's, sealed: it lists the plan names on the trunk",
  "loops/check-hook.sh": "a shell hook on every edit; its own round",
  "loops/commands/new.sh": "a shell script; its own round",
  "loops/commands/rm.sh": "a shell script; its own round",
  "loops/landing/land.sh": "a shell script; landing's round",
  "loops/sessions/rotate.sh": "a shell script; its own round",
};

/** Whether LINE names the card's section: its heading, in a pattern or a string, or its title compared. */
const namesCard = (/** @type {string} */ line) =>
  /##(?:\s|\\s|\[[^\]]*\])[+*]?\s*Card\b|\b(?:text|title|heading)\)? === "card"/i.test(line);

/** Who names the card's section outside planning, and why. */
const CARD_ELSEWHERE = {
  "loops/asks/card-gate.ts": "a refusal's words name the section; attention's round",
  "loops/build/slice-brief.ts": "quotes the section whole beside the PRD's cited ones; build's round",
  "loops/commands/usage.ts": "the help of `risa card`",
};

describe("planning's page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("names the files run by path", () => {
    for (const entry of seal.entries) expect(existsSync(join(HERE, "../..", entry)), entry).toBe(true);
  });

  it("exports neither of the programs that are only run by path (RISA-4937)", () => {
    const text = readFileSync(join(HERE, "door.ts"), "utf8");
    expect(text.match(/"\.\/(?:plan-sync|status-trim)\.ts"/g)).toBeNull();
  });

  it("has a door that loads with require(), with no backlog/ beside loops/ and a broken config", () => {
    const root = testTempDir("planning-door-");
    copyLoops(root, { roots: ["loops/planning/door.ts"] });
    rmSync(join(root, "backlog"), { recursive: true, force: true });
    const code = `require(${JSON.stringify(join(root, "loops/planning/door.ts"))})`;
    const broken = join(root, "risa.json");
    writeFileSync(broken, "{");
    const env = { ...process.env, RISA_CONFIG: broken };
    const r = runGroup(process.execPath, ["-e", code], { cwd: root, encoding: "utf8", env });
    expect(r.stderr).not.toMatch(/Error/);
    expect(r.status).toBe(0);
  });

  it("imports what its seal lists alone, and is imported by its door alone", () => {
    const own = /** @type {[string, string]} */ (["loops/planning/plan-home.ts", "planning"]);
    const other = /** @type {[string, string]} */ (["loops/landing/landed.ts", "landing"]);
    expect(imported(own, ["loops/config/config.ts", "config"])).toEqual([]);
    expect(imported(own, other)).toHaveLength(1);
    expect(imported(other, own)).toHaveLength(1);
    expect(imported(other, [seal.door, "planning"])).toEqual([]);
  });

  it("finds an ask's, a landing's and a skeptic's module by name, and not in prose", () => {
    expect(neverNames('import x from "../asks/card-gate.ts"; // landed.ts, skepticDir')).toEqual([
      "asks/card-gate",
      "landed.ts",
      "skepticDir",
    ]);
    expect(neverNames("a landing asks for the row; it has landed. Then stop")).toEqual([]);
  });

  it("is kept by every module: none names what planning must never know", () => {
    const modules = readdirSync(HERE).filter((f) => !/\.test\.mjs$|\.md$|-fixture\.ts$/.test(f));
    const found = modules.flatMap((f) =>
      neverNames(readFileSync(join(HERE, f), "utf8")).map((w) => `${f}: ${w}`),
    );
    expect(modules).toContain("plan-home.ts");
    expect(found).toEqual([]);
  });

  it("knows a line that looks for a _Status_ heading", () => {
    for (const line of [
      "const m = /^## Status[ \\t]*\\n/m.exec(text);",
      "lines.findIndex((l) => /^##\\s+Status\\s*$/.test(l));",
      'const at = text.indexOf("## Status");',
      'section(lines, "Status")',
      "awk '/^## Status/{p=1}' \"$plan\"",
    ])
      expect(findsStatus(line), line).toBe(true);
    expect(findsStatus('part("Status", ["no Status section"]);')).toBe(false);
  });

  it("is kept outside: no other file looks for a _Status_ heading", () => {
    const found = outside().flatMap(({ file, lines }) =>
      lines.filter(findsStatus).map((l) => `${file}: ${l.trim()}`),
    );
    expect(found).toEqual([]);
  });

  it("knows a line that builds a plan's path", () => {
    for (const line of [
      "const plan = join(dir, 'plans', `${topic}-plan.md`);",
      "const f = `${config.paths.plans}/${row.topic}-${kind}.md`;",
      "plan=plans/$topic-plan.md",
      '"$top/$plans/${rest%/*}-history.md"',
    ])
      expect(buildsPlanPath(line), line).toBe(true);
    expect(buildsPlanPath("/^(.+)-plan\\.md$/.exec(name)")).toBe(true);
    expect(buildsPlanPath('planFile(config, topic, "plan")')).toBe(false);
  });

  it("is kept outside: no other file builds a plan's path, but those listed with a reason", () => {
    const found = outside().filter(({ lines }) => lines.some(buildsPlanPath));
    expect(found.map((f) => f.file).sort()).toEqual(Object.keys(PATHS_ELSEWHERE).sort());
  });

  it("is kept outside: no other file names the card's section, but those listed with a reason", () => {
    for (const line of [
      "/^## Card\\s*$/m.test(prd)",
      'const HEADING = "## Card";',
      '(s) => s.title === "Card"',
    ])
      expect(namesCard(line), line).toBe(true);
    expect(namesCard('import type { Card } from "../planning/door.ts";')).toBe(false);
    const found = outside().filter(({ lines }) => lines.some(namesCard));
    expect(found.map((f) => f.file).sort()).toEqual(Object.keys(CARD_ELSEWHERE).sort());
  });

  it("names on its page every name the door exports", () => {
    const page = readFileSync(join(HERE, "PAGE.md"), "utf8");
    expect(seal.exports.filter((name) => !page.includes(`\`${name}\``))).toEqual([]);
  });
});
