// The skeptic-run section (codex-adapter slice 5): the plan, orchestrator and hotfix prompts choose it
// on a machine whose skeptic role runs on Codex, and not otherwise. Sections only, no words.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { renderSections } from "./prompt-render.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";

const root = tempDir("skeptic-run-");
afterAll(() => removeTemp(root));

// Each case renders six prompts, each a shell starting about six node children: they share one
// compile cache across the file's renders, and a case gets twice the unit limit, scaled for the
// machine's load (RISA-4528, RISA-4529: 20 s timeouts in CI).
const compileCache = useCompileCache();
const LIMIT = scaledWait(40_000);

const CASES = [
  ["plan", "T"],
  ["plan", "T", "--auto"],
  ["orchestrator", "T"],
  ["orchestrator", "T", "--auto"],
  ["orchestrator", "fixes-x"],
  ["hotfix", "T"],
];

/** A machine config naming AGENTS, written under the temp root. */
function machine(name, agents) {
  const path = join(root, `${name}.json`);
  writeFileSync(path, JSON.stringify({ repos: [], ...(agents ? { agents } : {}) }));
  return path;
}

describe.each([
  ["no agents key", undefined, false],
  ["a Claude skeptic", { skeptic: { cli: "claude" } }, false],
  ["a Codex skeptic", { skeptic: { cli: "codex", model: "model-x" } }, true],
])("with %s", (name, agents, run) => {
  it(
    `${run ? "chooses" : "leaves out"} skeptic-run and renders without a fault`,
    () => {
      const env = { RISA_MACHINE_CONFIG: machine(name.replaceAll(" ", "-"), agents) };
      for (const [i, r] of renderSections(SAMPLE_CONFIG, { cases: CASES, env, compileCache }).entries()) {
        expect(r.text, `${CASES[i].join(" ")}: ${r.stderr}`).toMatch(/^===== .* \(exit 0\)\n/);
        expect(r.sections.includes("skeptic-run"), CASES[i].join(" ")).toBe(run);
      }
    },
    LIMIT,
  );
});
