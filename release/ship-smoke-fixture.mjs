// The shared setup of the ship hooks' tests (ship-smoke.test.mjs, ship-notify.test.mjs):
// a throwaway clone of this checkout's HEAD, tagged there, so an install's bin/risa is this
// checkout's code at that commit; the shipping repo the hooks run in is a sample
// project (makeRepo) holding those tags, so smoke's backlog list reads the sample's
// backlog, never this checkout's. HOME, the machine config and every asks folder are
// temp paths, and osascript is a stub; nothing here pushes, tags this repo or writes
// the real ~/.risa. Importing this file registers the hooks that build and remove them.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach } from "vitest";

import { SAMPLE_CONFIG, makeRepo, sampleData } from "../loops/sample-project/repo.mjs";
import { installDir } from "./ship.ts";

const SCRIPT = fileURLToPath(new URL("./ship.ts", import.meta.url));
const HERE = fileURLToPath(new URL("..", import.meta.url));
export const VERSION = "9.9.9";
export const BROKEN = "9.9.8";
export const NOISY = "9.9.7";
export const BACKLOG =
  "# Backlog\n\n## Topics\n\n## Items\n\n### SAM-1 · bug · A sample item\n\n- status: ready\n";

export let root = "",
  clone = "",
  repo = "",
  home = "";
export const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
export const git = (/** @type {string[]} */ ...a) => gitIn(repo, ...a);

/** The environment with none of the running test's RISA_* variables. */
export const clean = () =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));

/** A sample project at DIR whose config pins PIN (null: no pin), named NAME. */
export const sample = (
  /** @type {string} */ dir,
  /** @type {string} */ name,
  /** @type {string | null} */ pin,
) => {
  const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  config.name = name;
  if (pin) config.risaVersion = pin;
  makeRepo(dir, {
    files: {
      ...sampleData(),
      "work/backlog.md": BACKLOG,
      "risa.json": `${JSON.stringify(config, null, 2)}\n`,
    },
  });
  return dir;
};

export const machine = (/** @type {string[]} */ ...paths) =>
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: paths.map((path) => ({ path })) }));

export const hook = (/** @type {string} */ verb, /** @type {string} */ version, extra = {}) => {
  const r = spawnSync(process.execPath, [SCRIPT, verb, version], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...clean(),
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      HOME: home,
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      // As a ship's hook inherits them: the shipping repo's config, found.
      RISA_CONFIG: join(repo, "risa.json"),
      RISA_CONFIG_FOUND: join(repo, "risa.json"),
      // No `risa` link unless a test names one (notify relinks it, RISA-1456).
      RISA_BIN_LINK: "",
      ...extra,
    },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
export const smoke = (/** @type {string} */ version) => hook("smoke", version);

/** The open asks in DIR's repo, read through the install's `risa asks --json` (never DIR's pin). */
export const asksIn = (/** @type {string} */ dir) =>
  JSON.parse(
    execFileSync(join(installDir(VERSION, home), "bin", "risa"), ["asks", "--json"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...clean(),
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        HOME: home,
        RISA_MACHINE_CONFIG: join(root, "machine.json"),
        RISA_NO_PIN: "1",
      },
    }),
  );

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "release-smoke-")));
  clone = join(root, "clone");
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "osascript"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(root, "bin", "osascript"), 0o755);
  // npm, as the release's own install runs it (RISA-1347): it leaves each named peer behind.
  writeFileSync(
    join(root, "bin", "npm"),
    '#!/bin/sh\nfor a in "$@"; do case "$a" in *@[0-9]*) mkdir -p "loops/node_modules/${a%@*}";; esac; done\n',
  );
  chmodSync(join(root, "bin", "npm"), 0o755);
  const c = (/** @type {string[]} */ ...a) => gitIn(clone, ...a);
  const head = gitIn(HERE, "rev-parse", "HEAD");
  execFileSync("git", ["clone", "-q", "--no-checkout", HERE, clone]);
  // The clone's origin is this checkout: drop it, so nothing can reach it.
  c("remote", "remove", "origin");
  c("checkout", "-q", "-B", "main", head);
  c("config", "user.email", "t@example.com");
  c("config", "user.name", "T");
  c("config", "core.hooksPath", "/dev/null");
  c("tag", "-a", `v${VERSION}`, "-m", `v${VERSION}`);
  // A release whose bin/risa can't start, on a side branch.
  c("checkout", "-q", "-b", "broken");
  writeFileSync(join(clone, "bin", "risa"), "#!/usr/bin/env bash\necho 'risa: broken' >&2\nexit 3\n");
  c("commit", "-qam", "chore: a broken risa");
  c("tag", "-a", `v${BROKEN}`, "-m", `v${BROKEN}`);
  // A release whose bin/risa prints six account link notes before its cause (RISA-1534).
  c("checkout", "-q", "-B", "noisy", "main");
  const notes = [1, 2, 3, 4, 5, 6]
    .map((n) => `echo 'accounts: work: unknown  /tmp/x/stray-${n}: not an entry setup knows; left alone' >&2`)
    .join("\n");
  writeFileSync(
    join(clone, "bin", "risa"),
    `#!/usr/bin/env bash\n${notes}\necho 'risa: the real cause' >&2\nexit 3\n`,
  );
  c("commit", "-qam", "chore: a noisy broken risa");
  c("tag", "-a", `v${NOISY}`, "-m", `v${NOISY}`);
  // The shipping repo: a sample project with no pin, holding the clone's tags.
  repo = sample(join(root, "ship"), "sample-ship", null);
  git("fetch", "-q", clone, "refs/tags/*:refs/tags/*");
  sample(join(root, "old"), "sample-old", "0.1.0");
  sample(join(root, "current"), "sample-current", VERSION);
}, 60_000);
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  home = join(root, `home-${Math.random().toString(36).slice(2)}`);
  mkdirSync(home);
  machine(repo, join(root, "old"));
});
