// Which role a prompt's text belongs to (opening.ts), on the words transcripts already hold: a
// prompt that opens otherwise one day must not lose the sessions before it.
import { expect, it } from "vitest";
import { namesTopic, roleOfPrompt, sliceOfPrompt } from "./opening.ts";

it("tells a builder's prompt from an orchestrator's, a brief before it or not, and no other", () => {
  const builder = 'You are the builder for "lamp": one session builds it.';
  expect(roleOfPrompt(builder)).toBe("builder");
  expect(roleOfPrompt(`# Where it stands\n\nPart 2 is next.\n\n${builder}`)).toBe("builder");
  expect(roleOfPrompt('You are the PRD orchestrator for "lamp".')).toBe("orchestrator");
  expect(roleOfPrompt("You are a skeptic.")).toBeNull();
  expect(roleOfPrompt(`The prompt began: ${builder}`)).toBeNull();
  expect(roleOfPrompt(undefined)).toBeNull();
});

it("tells which slice of a topic a prompt is for, by its worktree only when asked", () => {
  expect(sliceOfPrompt('You are the agent for slice 12 of the "lamp" PRD.', "lamp")).toBe(12);
  expect(sliceOfPrompt("Run `risa prompt slice lamp 3` and follow it.", "lamp")).toBe(3);
  expect(sliceOfPrompt('You are the agent for slice 2 of the "lamp-post" PRD.', "lamp")).toBeNull();
  const helper = "Review it. Your worktree is /srv/shop/.loops/lamp-4, read only.";
  expect(sliceOfPrompt(helper, "lamp")).toBeNull();
  expect(sliceOfPrompt(helper, "lamp", true)).toBe(4);
});

it("tells whether a prompt written by hand names a topic's work, and not a longer-named topic's (RISA-3186)", () => {
  expect(namesTopic('Finish the "lamp" PRD\'s second part.', "lamp")).toBe(true);
  expect(namesTopic("Work in /srv/shop/.loops/lamp-4.", "lamp")).toBe(true);
  expect(namesTopic("Work in /srv/shop/.loops/lamp-post-4.", "lamp")).toBe(false);
});
