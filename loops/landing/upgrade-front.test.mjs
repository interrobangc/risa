// `risa upgrade`'s front (loops/landing/upgrade.ts) run by its path: its usage, and the trunk backlog's own
// files it hands fleet's upgrade, on a git repo with an origin. `risa` is a stub on the PATH whose install
// fails, so a run past the clean step ends there. The project is fictional.
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";

const FRONT = join(import.meta.dirname, "upgrade.ts");

/** A project one commit ahead of its origin, the commit changing FILE (given the backlog's); its upgrade's run. */
function upgraded(/** @type {(backlog: string) => string} */ file, args = ["9.9.9"]) {
  const root = realpathSync(testTempDir("upgrade-front-"));
  const main = join(root, "main");
  const bin = join(root, "bin");
  for (const d of [main, bin]) mkdirSync(d);
  const config = sampleFoldersConfig(main);
  const sample = JSON.parse(readFileSync(config, "utf8"));
  if (config !== join(main, "risa.json")) writeFileSync(join(main, "risa.json"), JSON.stringify(sample));
  const asked = join(root, "asked");
  writeFileSync(join(bin, "risa"), `#!/bin/sh\necho "$*" >> "${asked}"\nexit 1\n`);
  chmodSync(join(bin, "risa"), 0o755);
  const env = childEnv({ PATH: `${bin}:${process.env.PATH}`, HOME: root, RISA_BIN_LINK: "" });
  const git = (/** @type {string[]} */ ...a) => {
    const id = ["-c", "user.name=Baker", "-c", "user.email=baker@example.test"];
    const r = runShort("git", [...id, ...a], { cwd: main, env, encoding: "utf8" });
    expect(r.status, String(r.stderr)).toBe(0);
  };
  const trunk = sample.branches.trunk;
  git("init", "-q", "-b", trunk);
  git("add", "-A");
  git("commit", "-qm", "chore: the bakery");
  git("clone", "-q", "--bare", ".", join(root, "origin.git"));
  git("remote", "add", "origin", join(root, "origin.git"));
  const changed = join(main, file([sample.paths.backlog].flat()[0]));
  mkdirSync(dirname(changed), { recursive: true });
  appendFileSync(changed, "a new loaf\n");
  git("add", "-A");
  git("commit", "-qm", "chore: a new loaf");
  const r = runGroup(process.execPath, [FRONT, ...args], { cwd: main, env, encoding: "utf8", limit: 60 });
  const calls = existsSync(asked) ? readFileSync(asked, "utf8").split("\n") : [];
  return { status: r.status, said: `${r.stdout}${r.stderr}`, installed: calls.includes("install 9.9.9") };
}

it("lets a trunk ahead by a commit to the backlog's own files on to the install, whose failure exits 1", () => {
  const { status, said, installed } = upgraded((backlog) => backlog);
  expect({ status, installed }, said).toEqual({ status: 1, installed: true });
  expect(said).toContain("upgrade=failed step=install");
});

it("refuses a trunk ahead by any other commit, exit 2, before the install", () => {
  const { status, said, installed } = upgraded(() => "src/oven.js");
  expect({ status, installed }, said).toEqual({ status: 2, installed: false });
  expect(said).toContain("ahead of origin");
});

it("refuses no version, two of them or an option with its usage, exit 2", () => {
  for (const args of [[], ["1.2.3", "1.2.4"], ["--help"]]) {
    const r = runGroup(process.execPath, [FRONT, ...args], {
      cwd: testTempDir("upgrade-front-usage-"),
      env: childEnv({ PATH: process.env.PATH }),
      encoding: "utf8",
      limit: 30,
    });
    expect([r.status, r.stderr]).toEqual([2, "usage: risa upgrade <version>\n"]);
  }
});
