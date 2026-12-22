// Which role a prompt's text belongs to (opening.ts), on the words transcripts already hold: a
// prompt that opens otherwise one day must not lose the sessions before it.
import { expect, it } from "vitest";
import { roleOfPrompt } from "./opening.ts";

it("tells a builder's prompt from an orchestrator's, a brief before it or not, and no other", () => {
  const builder = 'You are the builder for "lamp": one session builds it.';
  expect(roleOfPrompt(builder)).toBe("builder");
  expect(roleOfPrompt(`# Where it stands\n\nPart 2 is next.\n\n${builder}`)).toBe("builder");
  expect(roleOfPrompt('You are the PRD orchestrator for "lamp".')).toBe("orchestrator");
  expect(roleOfPrompt("You are a skeptic.")).toBeNull();
  expect(roleOfPrompt(`The prompt began: ${builder}`)).toBeNull();
  expect(roleOfPrompt(undefined)).toBeNull();
});
