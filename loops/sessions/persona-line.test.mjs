// The process prompt.sh asks for a persona's line (persona-line.ts): on the machine's flavor, and
// past the names other live sessions wear.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { flavorLine, personaFor } from "../roles/door.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { processOf } from "../shared/processes.ts";
import { writeRecord } from "./sessions.ts";

const root = tempDir("persona-line-");
afterAll(() => removeTemp(root));

let files = 0;
/** Run the process with ARGS; MACHINE: a machine config's text. */
const run = (/** @type {string[]} */ args, /** @type {string | undefined} */ machine = undefined) => {
  let config = "";
  if (machine !== undefined) {
    config = join(root, `machine-${files++}.json`);
    writeFileSync(config, machine);
  }
  return runGroup("node", [join(import.meta.dirname, "persona-line.ts"), ...args], {
    encoding: "utf8",
    env: childEnv({ PATH: process.env.PATH, HOME: process.env.HOME, RISA_MACHINE_CONFIG: config }),
  });
};
const lineOf = (/** @type {string} */ role, /** @type {string} */ name, /** @type {string[]} */ held = []) =>
  `${flavorLine(role, personaFor(role, name, "starfleet", held))}\n`;

describe("persona-line.ts", () => {
  it("prints the role's line; nothing under none, or for a role with no persona", () => {
    expect(run(["hotfix", "hotfix-login"])).toMatchObject({
      status: 0,
      stdout: lineOf("hotfix", "hotfix-login"),
    });
    const none = JSON.stringify({ flavor: "none", repos: [] });
    expect(run(["hotfix", "hotfix-login"], none)).toMatchObject({ status: 0, stdout: "" });
    expect(run(["tender", "tender"])).toMatchObject({ status: 0, stdout: "" });
  });

  it("reads a machine config that doesn't load as the default flavor", () => {
    expect(run(["hotfix", "hotfix-login"], "{ not json").stdout).toBe(lineOf("hotfix", "hotfix-login"));
  });

  it("steps past the name another live session wears", () => {
    const worn = personaFor("hotfix", "hotfix-login")?.name ?? "";
    const repo = join(root, "repo");
    writeRecord(join(repo, ".loops/.sessions"), "hotfix-other", {
      kind: "hotfix",
      persona: worn,
      pid: process.pid,
      started: new Date(processOf(process.pid)?.startedMs ?? Date.now()).toISOString(),
    });
    const machine = JSON.stringify({ repos: [{ path: repo }] });
    expect(run(["hotfix", "hotfix-login"], machine).stdout).toBe(lineOf("hotfix", "hotfix-login", [worn]));
  });

  it("refuses a call with no name", () => {
    expect(run(["hotfix"]).status).toBe(2);
  });
});
