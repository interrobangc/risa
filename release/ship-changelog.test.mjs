// The ship's changelog draft's pure parts (release/ship.mjs draftPrompt, placeDraft) and
// the print run's model (loops/fleet-brief.mjs writerArgs). Fictional commits and
// changelog text; no Claude run.
import { describe, expect, it } from "vitest";

import { writerArgs } from "../loops/fleet-brief.mjs";
import { testTempDir } from "../loops/test-temp.mjs";
import { ACT_ON, OTHER, Refusal, draftPrompt, placeDraft } from "./ship.mjs";

const CHANGELOG =
  "# Changelog\n\nIntro line.\n\n## Unreleased\n\n## v0.3.0\n\n### Other changes\n\n- **Old:** kept (SAM-1).\n";

describe("draftPrompt", () => {
  it("names every commit's subject and body and asks for the act-on subsection first", () => {
    const p = draftPrompt(
      [
        { subject: "feat(widgets)!: drop the frob key (SAM-7)", body: "BREAKING CHANGE: frob is gone." },
        { subject: "fix(widgets): the gizmo counts right (SAM-6)", body: "It counted twice." },
      ],
      "v0.3.0",
    );
    for (const s of [
      "feat(widgets)!: drop the frob key (SAM-7)",
      "BREAKING CHANGE: frob is gone.",
      "fix(widgets): the gizmo counts right (SAM-6)",
      "It counted twice.",
      "v0.3.0",
    ])
      expect(p).toContain(s);
    expect(p.indexOf(ACT_ON)).toBeGreaterThan(-1);
    expect(p.indexOf(ACT_ON)).toBeLessThan(p.indexOf(OTHER));
  });
});

describe("placeDraft", () => {
  const draft = `${ACT_ON}\n\n- **Frob gone:** drop the key (SAM-7).\n\n${OTHER}\n\n- **Gizmo:** counts right (SAM-6).\n`;

  it("puts the draft under an empty Unreleased, every other byte unchanged", () => {
    const out = placeDraft(CHANGELOG, draft);
    const head = "# Changelog\n\nIntro line.\n\n## Unreleased\n\n";
    const rest = "\n\n## v0.3.0\n\n### Other changes\n\n- **Old:** kept (SAM-1).\n";
    expect(out).toBe(`${head}${draft.trim()}${rest}`);
    // An Unreleased last in the file.
    expect(placeDraft("# Changelog\n\n## Unreleased\n", "- **A:** b (SAM-2).")).toBe(
      "# Changelog\n\n## Unreleased\n\n- **A:** b (SAM-2).\n",
    );
  });

  it("drops a preamble line", () => {
    expect(placeDraft(CHANGELOG, `Here is the changelog:\n\n${draft}`)).toBe(placeDraft(CHANGELOG, draft));
  });

  it("refuses a draft with no list line, or with a ## heading", () => {
    expect(() => placeDraft(CHANGELOG, "Here is the changelog:\n\nNothing changed.")).toThrow(Refusal);
    expect(() => placeDraft(CHANGELOG, `## v0.4.0\n\n${draft}`)).toThrow(Refusal);
  });

  it("refuses a filled Unreleased, keeping it as written", () => {
    const filled = CHANGELOG.replace("## Unreleased\n", "## Unreleased\n\n- **Mine:** by hand.\n");
    expect(() => placeDraft(filled, draft)).toThrow(Refusal);
  });
});

describe("writerArgs's model", () => {
  it("names the model given after --model, opus by default", () => {
    const env = { CLAUDE_CONFIG_DIR: testTempDir("ship-changelog-claude-") };
    const after = (/** @type {string[]} */ a) => a[a.indexOf("--model") + 1];
    expect(after(writerArgs(env, "sonnet"))).toBe("sonnet");
    expect(after(writerArgs(env))).toBe("opus");
  });
});
