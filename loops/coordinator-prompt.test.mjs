// The coordinator's prompt (prompt.sh coordinator, prompts/coordinator.md) against a
// throwaway repo with the scripts copied in, on the fixture project's config
// (RISA_CONFIG, from the test setup), on one with tool.self set, and on the sample
// project's with roles.coordinator.additions set. It checks which blocks the prompt
// chose (prompt.sh's RISA_PROMPT_SECTIONS) and the data it carries by value, never its
// words (RISA-2879). Nothing here starts a session.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { tempDir } from "./test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
let root, main;
let runs = 0;
// The prompt's text, exit and the sections it chose, in order.
const prompt = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) => {
  const file = join(root, `sections-${++runs}`);
  const r = spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: { ...process.env, ...env, RISA_PROMPT_SECTIONS: file },
  });
  const sections = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  return { ...r, sections };
};

beforeAll(() => {
  root = realpathSync(tempDir("coordinator-prompt-"));
  main = join(root, "main");
  mkdirSync(join(main, "loops"), { recursive: true });
  copyLoops(main, {
    roots: [
      "loops/config/config.mjs",
      "loops/shared/is-main.mjs",
      "loops/landing/cross.ts",
      "loops/config/machine.mjs",
      "loops/prompts/flavor-line.ts",
    ],
    extra: ["prompt.sh", "shared/lib.sh"],
  });
  cpSync(join(HERE, "prompts"), join(main, "loops/prompts"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  execFileSync("git", ["-C", main, "add", "."]);
  execFileSync("git", [
    "-C",
    main,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--no-verify",
    "-m",
    "init",
  ]);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("prompt.sh coordinator", () => {
  const rendered = (/** @type {Record<string, string>} */ env = {}) => {
    const r = prompt(["coordinator"], env);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return { out: r.stdout, sections: r.sections };
  };
  // The fixture's config edited, written to a file of the test's own.
  const configWith = (
    /** @type {string} */ name,
    /** @type {string} */ from,
    /** @type {(c: any) => void} */ edit,
  ) => {
    const config = JSON.parse(readFileSync(from, "utf8"));
    edit(config);
    const file = join(root, `${name}.json`);
    writeFileSync(file, JSON.stringify(config, null, 2));
    return file;
  };

  it("runs in the main checkout and sends a Risa fault up, with no additions", () => {
    const { out, sections } = rendered();
    expect(sections).toEqual(["coordinator", "reports-risa", "prefs-start"]);
    expect(out).toContain(`(${main})`);
  });

  it("in Risa's own repository (tool.self) files a Risa fault here", () => {
    const file = configWith(
      "self",
      process.env.RISA_CONFIG ?? "",
      (c) => (c.tool = { ...c.tool, self: true }),
    );
    const { sections } = rendered({ RISA_CONFIG: file });
    expect(sections).toContain("reports-self");
    expect(sections).not.toContain("reports-risa");
  });

  it("points at the additions file the config sets, in its own commands", () => {
    const file = configWith("additions", SAMPLE_CONFIG, (c) => {
      c.roles.coordinator = { additions: "handbook/roles/coordinator.md" };
    });
    const { out, sections } = rendered({ RISA_CONFIG: file });
    expect(sections).toContain("additions");
    expect(out).toContain("handbook/roles/coordinator.md");
    expect(out).toContain("`risa coordinator --notes`");
  });

  it("takes no arguments", () => {
    const r = prompt(["coordinator", "extra"]);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
  });
});
