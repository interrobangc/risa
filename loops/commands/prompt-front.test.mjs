// `risa prompt` as a command (./prompt-front.ts through loops/prompt.sh, RISA-4803), on a throwaway
// repo: a fault prints nothing and exits 1, for an opener passes "$(prompt.sh …)" as an argument,
// where the shell drops the exit code and an empty prompt opens a session with no orders
// (RISA-3557); and a text that can't be written whole is never an exit 0 (RISA-3563).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeRepo, sampleData } from "../sample-project/repo.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { lineWith } from "../test-support/line-with.ts";

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../../backlog/test-backlog-inproc.mjs");
const PROMPT = new URL("./prompt-front.ts", import.meta.url).pathname;
const compileCache = useCompileCache();

/** @type {string} */ let root;
/** @type {string} */ let main;
beforeAll(() => {
  root = tempDir("prompt-front-");
  main = join(root, "main");
  makeRepo(main);
  copyBacklog(main); // as an install has it: the fleet's command reads the ranks through its door
});
afterAll(() => removeTemp(root));

const env = (extra = {}) =>
  childEnv({
    ...compileCache(root),
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    RISA_MACHINE_CONFIG: "",
    RISA_CONFIG: "",
    ...extra,
  });
/** prompt.sh with ARGS; BEFORE: shell run first, AFTER: what follows the command. */
const run = (/** @type {string} */ args, { before = "", after = "", extra = {} } = {}) => {
  const r = runGroup("bash", ["-c", `${before}\nbash "${main}/loops/prompt.sh" ${args} ${after}`], {
    cwd: main,
    encoding: "utf8",
    env: env(extra),
  });
  return { code: r.status, out: String(r.stdout), err: String(r.stderr) };
};
/** RUN with FILE (from the repo) holding EDIT's text, put back after. @template T */
const edited = (
  /** @type {string} */ file,
  /** @type {(t: string) => string} */ edit,
  /** @type {() => T} */ go,
) => {
  const at = join(main, file);
  const was = readFileSync(at, "utf8");
  writeFileSync(at, edit(was));
  try {
    return go();
  } finally {
    writeFileSync(at, was);
  }
};

describe("a fault", () => {
  const TIDY = "loops/roles/words/tidy.md";

  it.each([
    ["a value not given", "Fine.\n{{lamp}}\n", "2: {{lamp}} has no value"],
    ["a section never closed", "{{#night}}\nTwo\n", "1: {{#night}} is never closed"],
    ["an unknown shared rule", "Fine.\n{{> cake}}\n", "2: no shared rule is called cake"],
  ])("%s: nothing on stdout, the file and the name on stderr, exit 1", (_, text, fault) => {
    expect(
      edited(
        TIDY,
        () => text,
        () => run("tidy"),
      ),
    ).toEqual({
      code: 1,
      out: "",
      err: `prompt: ${TIDY}:${fault}\n`,
    });
  });

  it("refuses what a kind doesn't take, with no prompt and no sections", async () => {
    // In this process: that a fault ends the command with nothing printed is the cases' above.
    const sections = join(root, "refused");
    for (const args of [
      "tender extra",
      "coordinator extra",
      "inbox T",
      "backlog --bogus",
      "hotfix",
      "orchestrator",
      "orchestrator T --bogus",
      "plan T nope",
      "slice T one",
      "bogus T",
      "",
    ]) {
      const over = { RISA_MAIN: main, RISA_CONFIG: join(main, "risa.json"), RISA_PROMPT_SECTIONS: sections };
      const r = await runInProc(PROMPT, args.split(" ").filter(Boolean), { cwd: main, env: env(over) });
      expect(r, args).toMatchObject({ status: 1, out: "" });
      // One line of the command's own, never a trace.
      expect(r.err, args).toMatch(/^prompt: [^\n]+$/);
    }
    expect(() => readFileSync(sections)).toThrow("ENOENT");
  });
});

describe("a text that can't be written whole", () => {
  it("is exit 1 on a disk with no room, all of it or part", () => {
    const file = join(root, "cut");
    // With no room at all the shell stops before the prompt is composed; with some, the write is cut.
    const none = run("backlog", { before: 'trap "" XFSZ\nulimit -f 0', after: `>"${file}"` });
    expect(none.code).toBe(1);
    const cut = run("backlog", { before: 'trap "" XFSZ\nulimit -f 2', after: `>"${file}"` });
    expect(cut.code).toBe(1);
    expect(cut.err).toMatch(/^prompt: the text can't be written \(EFBIG.*\)\n$/);
  });

  it("is no exit 0 when the reader has gone, or stdout is closed", () => {
    // The reader closes its end at once, long before the first word is written.
    expect(run("backlog", { before: "set -o pipefail", after: "| exec 0<&-" }).code).not.toBe(0);
    expect(run("tidy", { after: ">&-" }).code).not.toBe(0);
  });
});

describe("the backlog's reads of the fleet", () => {
  const FLEET = "loops/commands/fleet-front.ts";
  /** The backlog prompt with SCRIPT as the fleet's command, and the sections it chose. */
  const withFleet = (/** @type {string} */ script, /** @type {string} */ name) => {
    const file = join(root, name);
    const r = edited(
      FLEET,
      () => script,
      () => run("backlog", { extra: { RISA_PROMPT_SECTIONS: file } }),
    );
    return { ...r, sections: readFileSync(file, "utf8").split("\n").filter(Boolean) };
  };

  it("carries what `prompt-lines` prints for the main checkout, and says so and goes on without it when it fails", () => {
    const said = withFleet(
      'console.log(`- **The fleet:** ${process.argv.slice(2).join(" ")}\\n`);',
      "fleet-on",
    );
    expect(said).toMatchObject({ code: 0, err: "" });
    expect(said.sections).toContain("fleet");
    expect(said.out).toContain("- **The fleet:** prompt-lines --main ");
    // A crash: Node prints the source line, the error, its stack and its own version (RISA-4886).
    const failed = withFleet(
      'console.log("half");\nthrow new TypeError("the store is broken");\n',
      "fleet-off",
    );
    expect(failed).toMatchObject({
      code: 0,
      err: "prompt: the fleet can't be read: TypeError: the store is broken\n",
    });
    const refused = withFleet('console.error("the hub is down"); process.exit(3);', "fleet-refused");
    expect(refused.err).toEqual(lineWith(/^prompt: .*fleet/, "the hub is down"));
    expect(failed.sections).not.toContain("fleet");
    expect(failed.out).not.toContain("half");
  });
});

// Openers name the file (`"$(loops/prompt.sh …)"`), from the project's own checkout or from the package a
// project installs, where Node strips no types of its own.
describe("an opener running prompt.sh by its path", () => {
  const PLAN = "# Plan: T\n\n## Slice 1: A\n\nStack: no · Reads: none · Tests: unit\n";
  const opened = (/** @type {string} */ prompt, /** @type {string} */ kind) => {
    const r = runGroup("bash", ["-c", `set -- "$("${prompt}" ${kind})"; printf %s "$1"`], {
      cwd: main,
      encoding: "utf8",
      env: env(),
    });
    expect(String(r.stderr)).toBe("");
    return String(r.stdout);
  };

  it("has each kind of prompt, the same from a checkout and from under node_modules", () => {
    mkdirSync(join(main, "work/plans"), { recursive: true });
    writeFileSync(join(main, "work/plans/T-plan.md"), PLAN);
    const data = sampleData();
    for (const f of ["handbook/taste.md", "handbook/roles/planner.md", "work/plans/fixes-rules.md"]) {
      mkdirSync(join(main, f, ".."), { recursive: true });
      writeFileSync(join(main, f), data[f]);
    }
    writeFileSync(join(main, "work/backlog.md"), "# Backlog\n\n## PRDs\n\n## Items\n");
    copyBacklog(main);
    const installed = join(main, "node_modules/risa");
    copyBacklog(installed);
    copyLoops(installed, {
      roots: ["loops/commands/prompt-front.ts"],
      extra: ["prompt.sh", "docs/planner.md", "docs/slice-rules.md"],
    });
    writeFileSync(join(installed, "package.json"), '{ "name": "risa", "type": "module" }\n');
    for (const [kind, opens] of [
      ["orchestrator T --auto", 'You are the PRD orchestrator for "T"'],
      ["plan T", "T"],
      ["slice T 1", 'You are the agent for slice 1 of the "T" PRD'],
      ["tidy", ""],
    ]) {
      const own = opened("loops/prompt.sh", kind);
      expect(own, kind).toContain(opens);
      expect(opened("node_modules/risa/loops/prompt.sh", kind).replaceAll(installed, main), kind).toBe(own);
    }
  });
});
