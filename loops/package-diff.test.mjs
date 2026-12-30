// Which changed Markdown is a prompt's words, so it asks for tests (package-diff.ts isPromptText),
// and which is a doc.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { GUARD_TESTS } from "./check-plan.ts";
import { isMarkdownDoc, isPromptText, readPackages } from "./package-diff.ts";
import { runGroup } from "./test-support/test-temp.mjs";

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
