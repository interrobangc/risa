// What `risa hotfix` refuses before it reads anything, and who it takes to have started one given no
// --by. Run in-process (RISA-3507); what it starts and writes is arms-hotfix.test.mjs's.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prefixesOf } from "./here.ts";
import { hotfixArms } from "./hotfix-arm.ts";
import { defaultStarter } from "./hotfix-options.ts";
import { SAMPLE } from "../test-support/arms-record.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

// The refusals before the command reads anything (names, --by, options, the fix as more than one
// argument), in-process: a door's child adds nothing to them. Nothing starts and the code is 1.
describe("risa hotfix's refused arguments", () => {
  it("each ends with 1, starting nothing", () => {
    const root = testTempDir("arms-hotfix-args-");
    const loops = join(root, ".loops");
    /** @type {import("./here.ts").Here} */
    const h = {
      main: root,
      loops,
      dir: root,
      env: /** @type {Record<string, string>} */ (childEnv({ PATH: process.env.PATH ?? "" })),
      config: SAMPLE,
      prefixes: prefixesOf(SAMPLE),
    };
    /** @type {import("./commands.ts").Start} */
    const start = (file) => {
      throw new Error(`started ${file}`);
    };
    const run = hotfixArms[0][1];
    for (const args of [
      [],
      ["x", "--by", "boss"],
      ["x", "--interactive", "--by", "user"],
      ["x", "--item"],
      ["x", "--item", "--open"],
      ["x", "--model"],
      ["x", "--model="],
      // A model no program runs, refused where it is named.
      ["x", "--model", "warble-3", "Fix it"],
      ["x", "Fix it", "now"],
    ])
      expect(run("hotfix", args, h, start), args.join(" ")).toBe(1);
    // A session never says the user started it but by the mark they ask for (RISA-5728).
    const inSession = { ...h, env: { ...h.env, CLAUDECODE: "1" } };
    expect(run("hotfix", ["x", "--by", "user", "Fix it"], inSession, start)).toBe(1);
    // One on another program has Risa's name for it alone.
    const named = { ...h, env: { ...h.env, RISA_SESSION_NAME: "backlog" } };
    expect(run("hotfix", ["x", "--by", "user", "Fix it"], named, start)).toBe(1);
    expect(existsSync(loops), "the .loops folder").toBe(false);
  });
});

describe("who started a hotfix given no --by", () => {
  it("is the user only from a terminal outside a session", () => {
    expect(defaultStarter(true, true, {})).toBe("user");
    expect(defaultStarter(true, true, { CLAUDECODE: "1" })).toBe("agent");
    expect(defaultStarter(true, true, { RISA_SESSION_NAME: "backlog" })).toBe("agent");
    expect(defaultStarter(false, true, {})).toBe("agent");
    expect(defaultStarter(true, false, {})).toBe("agent");
  });
});
