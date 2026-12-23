// The plan's hash (RISA-5024): rows of every release hold it, so a text's digest stays the one the two
// functions it replaced gave. The texts are fictional.
import { expect, it } from "vitest";
import { planHash } from "./plan-hash.ts";

it.each([
  ["", "e3b0c44298fc"],
  ["# The harbour plan\n", "5532d4c9bbee"],
  ["Zwölf Möwen — a plan\r\n", "77e125613526"],
])("hashes %j as every release did", (text, digest) => {
  expect(planHash(text)).toBe(digest);
});
