// `risa upgrade`'s `clean` step (RISA-3369): a main checkout off its trunk (another branch or
// a detached HEAD) or a trunk ahead of origin refuses with exit 2 before `risa install`. A
// fake `run` answers git; the project (a sample config in a temp folder) is fictional.
import { readFileSync, realpathSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { upgrade } from "./upgrade.ts";

/**
 * upgrade() over a fake git: HEAD is the branch BRANCH (null: detached), AHEAD and BEHIND
 * count the trunk's commits against origin. Install fails, so a run past clean stops there.
 * @param {{ branch?: string | null, ahead?: number, behind?: number }} git
 */
const attempt = async ({ branch, ahead = 0, behind = 0 }) => {
  const cwd = realpathSync(testTempDir("upgrade-clean-"));
  const trunk = JSON.parse(readFileSync(sampleFoldersConfig(cwd), "utf8")).branches.trunk;
  /** @type {string[]} */
  const calls = [];
  const code = await upgrade({
    cwd,
    version: "1.2.3",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, RISA_BIN_LINK: "" },
    out: () => {},
    err: () => {},
    peers: () => [],
    run: (cmd, args) => {
      calls.push(`${cmd} ${args.join(" ")}`);
      const ok = (/** @type {string} */ out) => ({ ok: true, code: 0, out });
      if (cmd !== "git") return { ok: false, code: 1, out: "install failed" };
      if (args[0] === "symbolic-ref") {
        const head = branch === undefined ? trunk : branch;
        return head ? ok(`${head}\n`) : { ok: false, code: 1, out: "" };
      }
      if (args[0] === "rev-list") return ok(`${args[2] === `${trunk}..origin/${trunk}` ? behind : ahead}\n`);
      return ok("");
    },
  });
  return { code, installed: calls.includes("risa install 1.2.3") };
};

describe("upgrade's clean step", () => {
  it("refuses another branch, a detached HEAD and a trunk ahead of origin with exit 2, before install", async () => {
    for (const git of [{ branch: "feature/scones" }, { branch: null }, { ahead: 2 }]) {
      const { code, installed } = await attempt(git);
      expect({ git, code, installed }).toEqual({ git, code: 2, installed: false });
    }
  });

  it("goes on to install on the trunk, level with origin", async () => {
    const { installed } = await attempt({});
    expect(installed).toBe(true);
  });
});
