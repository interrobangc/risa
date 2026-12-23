// `risa upgrade`'s `clean` step (RISA-3369): a main checkout off its trunk (another branch or
// a detached HEAD) or a trunk ahead of origin refuses with exit 2 before `risa install`. A
// fake `run` answers git; the project (a sample config in a temp folder) is fictional. The env
// is hermeticEnv's with a test home of its own, so a child's send never reaches the real ~/.risa.
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cacheDir } from "../store/live-backend.ts";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { hermeticEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { upgrade } from "./upgrade.ts";

/**
 * upgrade() over a fake git: HEAD is the branch BRANCH (null: detached), AHEAD and BEHIND
 * count the trunk's commits against origin; DIFF names the paths they change (null: the diff
 * fails). Install fails, so a run past clean stops there.
 * @param {{ branch?: string | null, ahead?: number, behind?: number, diff?: ((backlog: string) => string[]) | null }} git
 */
const attempt = async ({ branch, ahead = 0, behind = 0, diff = () => ["src/app.js"] }) => {
  const cwd = realpathSync(testTempDir("upgrade-clean-"));
  const sample = JSON.parse(readFileSync(sampleFoldersConfig(cwd), "utf8"));
  const trunk = sample.branches.trunk;
  const home = testTempDir("upgrade-clean-home-");
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} where each child's ~/.risa writes (its outbox, its outage marks) would land */
  const caches = [];
  const code = await upgrade({
    cwd,
    version: "1.2.3",
    env: hermeticEnv(process.env, { home }),
    out: () => {},
    err: () => {},
    peers: () => [],
    busy: () => null,
    backlogFiles: () => sample.paths.backlog,
    run: (cmd, args, { env }) => {
      calls.push(`${cmd} ${args.join(" ")}`);
      caches.push(cacheDir(env));
      const ok = (/** @type {string} */ out) => ({ ok: true, code: 0, out });
      if (cmd !== "git") return { ok: false, code: 1, out: "install failed" };
      if (args[0] === "symbolic-ref") {
        const head = branch === undefined ? trunk : branch;
        return head ? ok(`${head}\n`) : { ok: false, code: 1, out: "" };
      }
      if (args[0] === "diff")
        return diff
          ? ok(`${diff(sample.paths.backlog).join("\n")}\n`)
          : { ok: false, code: 128, out: "bad revision" };
      if (args[0] === "rev-list") return ok(`${args[2] === `${trunk}..origin/${trunk}` ? behind : ahead}\n`);
      return ok("");
    },
  });
  return { code, installed: calls.includes("risa install 1.2.3"), home, caches };
};

describe("upgrade's clean step", () => {
  it("refuses another branch, a detached HEAD and a trunk ahead of origin with exit 2, before install", async () => {
    for (const git of [{ branch: "feature/scones" }, { branch: null }, { ahead: 2 }]) {
      const { code, installed } = await attempt(git);
      expect({ git, code, installed }).toEqual({ git, code: 2, installed: false });
    }
  });

  it("lets a trunk ahead of origin by the backlog's own commits alone on to install (RISA-3711)", async () => {
    const { code, installed } = await attempt({ ahead: 1, diff: (backlog) => [backlog] });
    expect({ code, installed }).toEqual({ code: 1, installed: true });
  });

  it("refuses a trunk ahead by a backlog commit and a source file, or whose diff fails, before install", async () => {
    for (const diff of [(/** @type {string} */ backlog) => [backlog, "src/app.js"], null]) {
      const { code, installed } = await attempt({ ahead: 1, diff });
      expect({ code, installed }).toEqual({ code: 2, installed: false });
    }
  });

  it("goes on to install on the trunk, level with origin", async () => {
    const { installed } = await attempt({});
    expect(installed).toBe(true);
  });

  it("gives every child a ~/.risa under the test home, never the real one (RISA-3607)", async () => {
    const { home, caches } = await attempt({});
    expect(caches.length).toBeGreaterThan(0);
    for (const dir of caches) expect(dir.startsWith(join(home, "/"))).toBe(true);
  });
});
