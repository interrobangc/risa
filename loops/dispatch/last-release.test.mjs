// The last release's dispatch code beside this one's, ./index.ts's names first (RISA-5075): a dispatcher, a
// watchdog and a tender of two releases meet on every machine, and older releases import loops/dispatch.mjs.
// What each says is compared, never a stored copy (last-release.ts).
import { describe, expect, it } from "vitest";
import { besideRelease } from "../test-support/last-release.ts";

const OLD = "v0.45.0";
/** Ended with the offers behind scheduling's door (RISA-5063): no release took it from there. */
const ENDED = ["optionalImport"];

/** Its argv: the release's loops/sessions folder, a folder of files both write in, then what the test hands on. */
const HEAD = `
  const { join } = require("node:path");
  const [code, base, ...rest] = process.argv.slice(1);
  const from = (f) => import(join(code, "..", f));
`;

describe(`beside ${OLD}`, () => {
  const { both } = besideRelease(OLD, HEAD);

  it("exports from loops/dispatch.mjs every name that release's does, but those ended", () => {
    const [before, now] = both(`return Object.keys(await from("dispatch.mjs"));`);
    expect(before).toContain("tick");
    expect(before.filter((/** @type {string} */ name) => !now.includes(name))).toEqual(ENDED);
  });
});
