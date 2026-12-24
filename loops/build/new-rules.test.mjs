// new's rules on literal facts (./new-rules.ts): each refusal's line, each choice, as loops/commands/new.sh
// made them. No repository, stack or session is on disk: a fact a rule reads late is a function here.
import { describe, expect, it } from "vitest";
import * as rules from "./new-rules.ts";

describe("a start's words", () => {
  it("takes a topic of lowercase letters, digits and dashes that starts with a letter or digit", () => {
    for (const topic of ["shelf", "9lives", "a-b-2", "a"]) expect(rules.topicRefusal(topic)).toBe("");
  });

  it("refuses any other topic, naming it", () => {
    for (const topic of ["--help", "Shelf", "-a", "a_b", "a/b", "a b", "", "shelf\n"])
      expect(rules.topicRefusal(topic)).toBe(
        `refused: topic "${topic}": lowercase letters, digits and dashes, starting with a letter or digit`,
      );
  });

  it("keeps --restart and --continue for a slice", () => {
    const line = "--restart and --continue are a slice's";
    expect(rules.sliceOnlyRefusal({ kind: "prd", restart: true, continuing: false })).toBe(line);
    expect(rules.sliceOnlyRefusal({ kind: "hotfix", restart: false, continuing: true })).toBe(line);
    expect(rules.sliceOnlyRefusal({ kind: "slice", restart: true, continuing: true })).toBe("");
    expect(rules.sliceOnlyRefusal({ kind: "plan", restart: false, continuing: false })).toBe("");
  });
});
