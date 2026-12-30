// Which changed Markdown is a prompt's words, so it asks for tests (package-diff.ts isPromptText),
// and which is a doc; and the tests a change to those words needs (checks/prompt-run.ts).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { GUARD_TESTS } from "./check-plan.ts";
import { promptRun, promptTests } from "./checks/prompt-run.ts";
import { isMarkdownDoc, isPromptText, readPackages } from "./package-diff.ts";
import { runGroup, runShort, testTempDir } from "./test-support/test-temp.mjs";

const ROOT = join(import.meta.dirname, "..");

it("a session's words are prompt text wherever they live, and a doc is not", () => {
  for (const file of [
    "loops/roles/words/plan.md",
    "loops/roles/words/tidy.md",
    "loops/roles/persona.md",
    "loops/sessions/words.md",
    "release/words.md",
  ]) {
    expect(existsSync(join(ROOT, file)), file).toBe(true);
    expect([isPromptText(file), isMarkdownDoc(file)], file).toEqual([true, false]);
  }
  for (const file of ["loops/roles/PAGE.md", "loops/docs/planner.md", "docs/check.md", "AGENTS.md"])
    expect([isPromptText(file), isMarkdownDoc(file)], file).toEqual([false, true]);
});

// The formatter leaves the same files alone: it would change their words (RISA-2659).
it("the formatter skips exactly the prompt texts", () => {
  const git = (/** @type {string[]} */ ...args) =>
    String(runGroup("git", ["-C", ROOT, ...args], { encoding: "utf8" }).stdout)
      .split("\n")
      .filter(Boolean);
  const files = git("ls-files", "-co", "--exclude-standard", "*.md").filter(isPromptText);
  const rules = `core.excludesFile=${join(ROOT, ".prettierignore")}`;
  expect(files.length).toBeGreaterThan(10);
  expect(git("-c", rules, "check-ignore", "--no-index", ...files).sort()).toEqual(files.sort());
});

it("a changed word file selects the tests that read it", () => {
  const picked = GUARD_TESTS.filter((g) => !g.always && g.reads.test("loops/roles/words/tidy.md")).map(
    (g) => g.test,
  );
  expect(picked).toEqual(
    expect.arrayContaining([
      "loops/shared/prompt-text.test.mjs",
      "loops/roles/doc-sections.test.mjs",
      "loops/roles/prompt.test.mjs",
    ]),
  );
});

it("says a base git doesn't know, and nothing of a file the base lacks (RISA-3653)", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const said = () => error.mock.calls.filter(([l]) => String(l).startsWith("package-diff:")).length;
  try {
    const lacking = "no-such-folder/package.json";
    expect(readPackages([lacking], { repo: ROOT, base: "HEAD" }).get(lacking)).toEqual({ base: null, head: null }); // prettier-ignore
    expect(said()).toBe(0);
    vi.stubEnv("LC_ALL", "fr_FR.UTF-8"); // git translates its errors where it has the language
    readPackages([lacking], { repo: ROOT, base: "HEAD" });
    expect(said()).toBe(0);
    expect(readPackages(["package.json"], { repo: ROOT, base: "no-such-ref" }).get("package.json")?.base).toBeNull(); // prettier-ignore
    expect(said()).toBe(1);
    // Git calls this one a missing path.
    readPackages(["package.json"], { repo: ROOT, base: "1".repeat(40) });
    expect(said()).toBe(2);
  } finally {
    error.mockRestore();
    vi.unstubAllEnvs();
  }
});

describe("the short run of prompts' words (RISA-6000)", () => {
  const PROMPT = "loops/roles/words/tidy.md";
  const GUARD = "loops/shared/prompt-text.test.mjs";

  it("is the tests that read the words: the guards, those naming the file and those of a prompt", () => {
    const tests = [
      { file: GUARD, text: "" },
      { file: "loops/sessions/role-prompts.test.mjs", text: "" },
      { file: "loops/a.test.mjs", text: 'readFileSync(join(LOOPS, "roles/words/tidy.md"))' },
      { file: "loops/b.test.mjs", text: "" },
      { file: "loops/review/code-brief.test.mjs", text: "" },
    ];
    // Never written whole: this very test would read as one that renders the briefs.
    const helper = ["brief", "renders.ts"].join("-");
    const READER = 'wordsAt(new URL("./words.md", import.meta.url))';
    const modules = [
      { file: "release/ship.ts", text: READER },
      { file: "loops/review/brief-words.ts", text: READER },
      { file: `loops/test-support/${helper}`, text: "" },
    ];
    const ship = { file: "release/ship-changelog.test.mjs", text: 'import { draft } from "./ship.ts";' };
    const picked = (...changed) => promptTests(changed, [...tests, ship], modules);
    // One that judges every rendered brief, whichever area's words changed.
    const judge = { file: "loops/z.test.mjs", text: `import { r } from "./test-support/${helper}";` };
    expect(promptTests(["loops/fleet/words.md"], [judge], modules)).toEqual([judge.file]);
    expect(picked("loops/review/words.md")).toContain("loops/review/code-brief.test.mjs");
    expect(picked("loops/review/words.md")).not.toContain(ship.file);
    expect(picked("release/words.md")).toContain(ship.file);
    expect(picked(PROMPT)).toEqual(["loops/a.test.mjs", "loops/sessions/role-prompts.test.mjs", GUARD]);
    // The docs beside the words bring their own guards; docs alone need none of this run.
    const docs = { file: "loops/roles/docs.test.mjs", text: "" };
    expect(promptTests([PROMPT, "loops/docs/loop.md"], [docs], [])).toEqual([docs.file]);
    expect(picked("docs/x.md")).toEqual([]);
  });

  it("is for a diff of words and docs alone, in a repo git can list", () => {
    const repo = testTempDir("prompt-run-");
    runShort("git", ["init", "-q", repo]);
    mkdirSync(join(repo, "loops/shared"), { recursive: true });
    writeFileSync(join(repo, GUARD), "");
    runShort("git", ["-C", repo, "add", "-A"]);
    expect(promptRun([PROMPT, "docs/x.md"], repo)).toEqual([GUARD]);
    expect(promptRun([PROMPT, "loops/a.ts"], repo)).toBe(null);
    expect(promptRun(["docs/x.md"], repo)).toBe(null);
  });
});
