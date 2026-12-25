// The no-agent-tool section (codex-adapter-later-2 slice 6): the orchestrator and planner prompts choose it
// when the launch sets RISA_AGENT_CLI to codex, and not otherwise. Sections and the command named, no
// rendered prompt against a stored copy.
import { describe, expect, it } from "vitest";
import { renderSections } from "./prompt-render.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { useCompileCache } from "./compile-cache.ts";

const compileCache = useCompileCache();

const CASES = [
  ["plan", "T"],
  ["plan", "T", "--auto"],
  ["orchestrator", "T"],
  ["orchestrator", "T", "--auto"],
];

describe.each([
  ["codex", { RISA_AGENT_CLI: "codex" }, true],
  ["claude", { RISA_AGENT_CLI: "claude" }, false],
  ["unset", {}, false],
])("with RISA_AGENT_CLI %s", (_name, env, codex) => {
  it(`${codex ? "chooses" : "leaves out"} no-agent-tool`, () => {
    for (const [i, r] of renderSections(SAMPLE_CONFIG, { cases: CASES, env, compileCache }).entries()) {
      const at = `${CASES[i].join(" ")}: ${r.stderr}`;
      expect(r.text, at).toMatch(/^===== .* \(exit 0\)\n/);
      expect(r.sections.includes("no-agent-tool"), at).toBe(codex);
      expect(r.text.includes("You run on Codex"), at).toBe(codex);
      // A skeptic is a run of the command on every program.
      expect(r.text.includes("skeptic run"), at).toBe(true);
    }
  });
});
