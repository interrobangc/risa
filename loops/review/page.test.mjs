// Review against its page (PAGE.md, RISA-5024): the door exports what seal.json lists and no more, it
// loads with require() on any config and never reaches the hub's operations module, its seal lets in only
// the base and three doors, and nobody else names the records' folder or its variable but the listed.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import { loadedModules } from "../test-support/loaded-modules.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
const ROOT = resolve(HERE, "../..");
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], temporary: Record<string, string>, leaving: Record<string, string>, entering: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
const page = readFileSync(join(HERE, "PAGE.md"), "utf8");
const FOLDER = seal.door.replace(/door\.ts$/, "");
const modules = readdirSync(HERE).filter((f) => /\.ts$/.test(f) && !/fixture/.test(f));

/** TEXT without its comment lines. @param {string} text */
const codeIn = (text) => text.replace(/^\s*(?:\/\/|\*|\/\*|#).*$/gm, "");

/** The seal's word on FROM importing TO, what a later part ends left out. @param {string} from @param {string} fromContext @param {string} to @param {string} toContext */
const importing = (from, fromContext, to, toContext) =>
  brokenSeals(
    {
      edges: [{ from, to, fromContext, toContext }],
      fromShared: [],
      required: [],
      unmapped: [],
      missing: [],
      twice: [],
      unknownContext: [],
    },
    { review: { ...seal, leaving: {}, entering: {} } },
  );

/** Every module and script outside this folder, tests left out, by its path from the root. */
const outside = ["loops", "backlog", "ci", "release", "bin"]
  .flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name).slice(ROOT.length + 1)),
  )
  .filter((f) => /\.(?:ts|mjs|sh)$|^bin\//.test(f) && !/\.test\.mjs$/.test(f))
  .filter((f) => !f.startsWith(FOLDER) && !f.includes("node_modules"));

/** The records' folder in a path, or its variable read; not the words of a refusal that it isn't set. */
const NAMED = /["'`/]\.skeptic\b|\bRISA_SKEPTIC_DIR\b(?! isn't set)|\bSKEPTIC_(?:DIR_VAR|FOLDER)\b/;

/** Who else names the folder or the variable, and why. */
const NAMED_ELSEWHERE = {
  "loops/commands/arms.ts": "the front door hands the folder to the commands it starts",
  "loops/commands/code-review-front.ts": "hands the folder on to the skeptic's command, which it starts",
  "loops/commands/routes.ts": "the route table's default, handed on as RISA_SKEPTIC_DIR",
  "loops/commands/usage.ts": "the help's words",
  "loops/dispatch/lander-review-fixture.ts": "a test's folder",
  "loops/test-support/test-env.mjs": "the variables a test's process is started without",
};

/** A slice's branch or command, a worktree's list, or another area's program or module. */
const WORK =
  /slice\/(?=\$)|--redo\b|\bworktree["', ]+(?:list|add|remove)\b|\b(?:backlog|build|commands|dispatch|landing|planning|sessions)\/(?!door\.ts)[\w-]+\.(?:ts|mjs|sh)\b/;

/** Which module here names work all the same, and until when. */
const WORK_HERE = {
  "findings.ts": "the --redo line a blockers record prints: build's round",
  "slice-subjects.ts": "how a slice's merge is worded: build's or landing's round",
};

describe("review's page", () => {
  it("lists every name the door exports, and none it doesn't, each on the page", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
    expect(listed.filter((name) => !page.includes(`\`${name}\``))).toEqual([]);
  });

  it("has a door that loads with require(), with a missing and a broken config", () => {
    const cwd = testTempDir("review-door-");
    const broken = join(cwd, "risa.json");
    writeFileSync(broken, "{");
    const code = `console.log(typeof require(${JSON.stringify(join(HERE, "door.ts"))}).getRecord)`;
    for (const config of [broken, join(cwd, "none.json")]) {
      const env = childEnv({ RISA_CONFIG: config });
      const r = runGroup(process.execPath, ["-e", code], { cwd, encoding: "utf8", env });
      expect([r.status, r.stdout.trim()], r.stderr).toEqual([0, "function"]);
    }
  });

  it("never reaches the module that serves the hub, and loads the briefs, the runs and the move on a call", () => {
    const all = Array.from(loadedModules(join(HERE, "door.ts"), HERE));
    const atOnce = Array.from(loadedModules(join(HERE, "door.ts")));
    for (const f of [
      "skeptic-briefs",
      "code-brief",
      "record-answer",
      "skeptic-run",
      "ask-skeptic",
      "code-review",
      "skeptic-move",
    ]) {
      expect(all).toContain(join(HERE, `${f}.ts`));
      expect(atOnce).not.toContain(join(HERE, `${f}.ts`));
    }
    expect(all).not.toContain(resolve(HERE, "../store/hub-ops.ts"));
    expect(all).not.toContain(join(HERE, "hub-skeptics.ts"));
  });

  it("has no module that runs as a process but the listed ones, which the door never loads", () => {
    const run = modules.filter((f) => /\bisMain\(|^await /m.test(readFileSync(join(HERE, f), "utf8")));
    expect(run.map((f) => `${FOLDER}${f}`)).toEqual(seal.entries);
    // A reviewer's run takes its agents from skeptic-agents.ts, whose program is one word of it.
    const loaded = Array.from(loadedModules(join(HERE, "door.ts"), HERE));
    expect(run.filter((f) => loaded.includes(join(HERE, f)))).toEqual(["skeptic-agents.ts"]);
  });

  it("refuses an import of another area or an unlisted store module, and one past the door", () => {
    const own = `${FOLDER}records.ts`;
    for (const [to, context] of [
      ["loops/sessions/agent-cli.ts", "sessions"],
      ["loops/landing/check-answer.ts", "landing"],
      ["loops/commands/card-facts.ts", "commands"],
      ["backlog/door.ts", "backlog"],
      ["loops/attention/door.ts", "attention"],
      ["loops/store/hub-ops.ts", "store"],
    ])
      expect(importing(own, "review", to, context), to).toHaveLength(1);
    expect(importing(own, "review", "loops/store/hub-db.ts", "store")).toEqual([]);
    expect(importing("loops/landing/x.ts", "landing", own, "review")).toHaveLength(1);
    expect(importing("loops/landing/x.ts", "landing", seal.door, "review")).toEqual([]);
  });

  it("knows a line that names the records' folder or its variable, and not the words of a refusal", () => {
    for (const line of [
      'join(main, ".loops", ".skeptic")',
      "const dir = process.env.RISA_SKEPTIC_DIR;",
      "const { RISA_SKEPTIC_DIR: dir } = env;",
      "env[SKEPTIC_DIR_VAR]",
      '"$main/.loops/.skeptic/$id.json"',
      "const dir = `${main}/.loops/.skeptic`;",
      'dir="${DIR:-$main/.loops/.skeptic}"',
    ])
      expect(NAMED.test(line), line).toBe(true);
    for (const line of [
      "ask.skeptic?.verdict",
      "`${opts?.skeptic}`",
      "fail(`RISA_SKEPTIC_DIR isn't set (run this through risa)`)",
    ])
      expect(NAMED.test(line), line).toBe(false);
  });

  it("names no slice's branch or command, no worktree's list and no program of another area, but the listed", () => {
    for (const line of [
      "`slice/${topic}/${n}`",
      'gitOut(repo, "worktree", "list", "--porcelain")',
      'join(import.meta.dirname, "../planning/builder-topic.ts")',
      'import { runningTopics } from "../commands/card-facts.ts";',
    ])
      expect(WORK.test(line), line).toBe(true);
    expect(WORK.test('import { readCard } from "../planning/door.ts";')).toBe(false);
    const found = modules.filter((f) => WORK.test(codeIn(readFileSync(join(HERE, f), "utf8"))));
    expect(found).toEqual(Object.keys(WORK_HERE));
    expect(Object.keys(seal.leaving)).toEqual([]);
  });

  it("spells the folder in skeptic-dir.ts alone", () => {
    const spelled = modules.filter((f) =>
      /["'`/]\.skeptic["'`/]/.test(codeIn(readFileSync(join(HERE, f), "utf8"))),
    );
    expect(spelled).toEqual(["skeptic-dir.ts"]);
  });

  it("alone names its records' folder and variable, but those listed with a reason", () => {
    const found = outside.filter((f) => NAMED.test(codeIn(readFileSync(join(ROOT, f), "utf8"))));
    expect(found.sort()).toEqual(Object.keys(NAMED_ELSEWHERE).sort());
  });
});
