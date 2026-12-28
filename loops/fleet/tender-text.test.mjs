// What the tender's log lines may hold (tender-text.ts). Every login here is fictional.
import { expect, it } from "vitest";
import { scrub, toldOnce } from "./tender-text.ts";

it.each([
  ["postgres://fleet:s3cret@10.0.0.9:5432/fleet", "postgres://fleet:***@10.0.0.9:5432/fleet"],
  ["postgresql://fleet:a@b'c\"d@host/fleet", "postgresql://fleet:***@host/fleet"],
  ["https://baker:o'brien@example.invalid/store.git", "https://***@example.invalid/store.git"],
  ["https://token@example.invalid/store.git", "https://***@example.invalid/store.git"],
  ["ssh://git@example.invalid/store.git", "ssh://***@example.invalid/store.git"],
  ["https://example.invalid/store.git", "https://example.invalid/store.git"],
])("masks what %s holds before its host", (url, masked) => {
  expect(scrub(`the store (${url}): gone, ask baker@example.invalid`)).toBe(
    `the store (${masked}): gone, ask baker@example.invalid`,
  );
});

it("tells a round's lines, masked, each only when the round before didn't have it", () => {
  /** @type {string[]} */
  const said = [];
  const tell = toldOnce((line) => said.push(line));
  for (const lines of [["a", "b"], ["b", "a"], ["b"], ["a", "https://t@h"], []]) tell(lines);
  expect(said).toEqual(["a", "b", "a", "https://***@h"]);
});
