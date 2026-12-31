// The look at GitHub's copy of a landing's branch (pushed-copy.ts), on a throwaway repo: a copy that can't be read is
// said with git's reason, and a git that never answers is ended.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { alive, runShort, testTempDir } from "../test-support/test-temp.mjs";
import { Groups } from "./check-groups.ts";
import { pushedAhead } from "./pushed-copy.ts";

/** @type {string} */ let at;
/** @type {string} */ let repo;
/** @type {string[]} */ let said;
/** @type {NodeJS.ProcessEnv} */ let env;

const git = (/** @type {string[]} */ ...args) => {
  const r = runShort("git", ["-C", repo, ...args], { encoding: "utf8" });
  expect(r.status, String(r.stderr)).toBe(0);
  return String(r.stdout).trim();
};
const look = (/** @type {number=} */ limitMs) =>
  pushedAhead(
    {
      dir: repo,
      home: repo,
      env,
      groups: new Groups(scaledWait(200)),
      branch: "prd/t",
      file: (name) => join(at, name),
      out: (line) => said.push(line),
      git,
    },
    limitMs,
  );
/** `git COMMAND` as SCRIPT, every other one git's own. */
const stub = (/** @type {string} */ command, /** @type {string} */ script) => {
  const own = String(runShort("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout).trim();
  mkdirSync(join(at, "bin"));
  writeFileSync(
    join(at, "bin/git"),
    `#!/usr/bin/env bash\nif [[ $1 == ${command} ]]; then\n${script}\nfi\nexec '${own}' "$@"\n`,
  );
  chmodSync(join(at, "bin/git"), 0o755);
  env.PATH = `${join(at, "bin")}:${env.PATH}`;
};

beforeEach(() => {
  at = testTempDir("pushed-copy-");
  repo = join(at, "repo");
  said = [];
  env = { ...process.env };
  mkdirSync(repo);
  git("init", "-q", "-b", "prd/t");
  git(
    "-c",
    "user.name=Ada",
    "-c",
    "user.email=ada@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "one",
  );
  git("remote", "add", "origin", join(at, "origin.git"));
});

it("a copy that can't be read holds nothing up, and git's reason is told (RISA-6221)", async () => {
  expect(await look()).toBeNull();
  expect(said).toHaveLength(1);
  expect(said[0]).toMatch(/copy of prd\/t can't be read \(.*origin\.git.*\)/);
});

it("a fetch that fails is told with its own reason", async () => {
  runShort("git", ["init", "-q", "--bare", join(at, "origin.git")]);
  stub("ls-remote", `echo "${"a".repeat(40)} refs/heads/prd/t"; exit 0`);
  expect(await look()).toBeNull();
  expect(said.join("\n")).toMatch(/can't be read \(.*refs\/heads\/prd\/t.*\)/);
});

it("a git that never answers is ended at the limit, what it started too, and can't have asked for a password (RISA-6220, RISA-6227)", async () => {
  // The operator's own ssh command would be kept as it is, whichever of git's three places holds it.
  delete env.GIT_SSH_COMMAND;
  delete env.GIT_SSH;
  Object.assign(env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" });
  stub(
    "ls-remote",
    `printf '%s\\n' "prompt $GIT_TERMINAL_PROMPT" "ssh $GIT_SSH_COMMAND" > '${at}/asked'; sleep 600 & echo $! > '${at}/kid'; wait`,
  );
  expect(await look(scaledWait(500))).toBeNull();
  expect(said.join("\n")).toMatch(/can't be read \(no answer in [\d.]+ s\)/);
  const asked = readFileSync(join(at, "asked"), "utf8");
  expect(asked).toContain("prompt 0\n");
  expect(asked).toMatch(/^ssh .*BatchMode=yes.*ConnectTimeout=\d+/m);
  const kid = Number(readFileSync(join(at, "kid"), "utf8"));
  await vi.waitFor(() => expect(alive(kid)).toBe(false), { timeout: scaledWait(5000), interval: 20 });
});
