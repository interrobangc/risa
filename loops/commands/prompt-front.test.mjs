// `risa prompt` as a command (./prompt-front.ts through loops/prompt.sh, RISA-4803), on a throwaway
// repo: a fault prints nothing and exits 1, for an opener passes "$(prompt.sh …)" as an argument,
// where the shell drops the exit code and an empty prompt opens a session with no orders
// (RISA-3557); and a text that can't be written whole is never an exit 0 (RISA-3563).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeRepo } from "../sample-project/repo.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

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

  it("refuses what a kind doesn't take, with no prompt and no sections", () => {
    const sections = join(root, "refused");
    for (const args of ["tender extra", "coordinator extra", "inbox T", "backlog --bogus", "hotfix"]) {
      const r = run(args, { extra: { RISA_PROMPT_SECTIONS: sections } });
      expect(r, args).toMatchObject({ code: 1, out: "" });
      expect(r.err, args).not.toBe("");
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
    const cut = run("backlog", { before: 'trap "" XFSZ\nulimit -f 8', after: `>"${file}"` });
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
  const FLEET = "loops/fleet/fleet.ts";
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
    const failed = withFleet(
      'console.error("the hub is down"); console.log("half"); process.exit(3);',
      "fleet-off",
    );
    expect(failed).toMatchObject({ code: 0, err: "prompt: the fleet can't be read: the hub is down\n" });
    expect(failed.sections).not.toContain("fleet");
    expect(failed.out).not.toContain("half");
  });
});
