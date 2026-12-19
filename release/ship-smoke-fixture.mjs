// The shared setup of the ship hooks' tests (ship-smoke.test.mjs, ship-notify.test.mjs):
// a throwaway clone of this checkout's HEAD, tagged there, so an install's bin/risa is this
// checkout's code at that commit; the shipping repo the hooks run in is a sample
// project (makeRepo) holding those tags, so smoke's backlog list reads the sample's
// backlog, never this checkout's. HOME, the machine config and every asks folder are
// temp paths, and osascript is a stub; nothing here pushes, tags this repo or writes
// the real ~/.risa. Importing this file registers the hooks that build and remove them.
// The clone and the shipping repo borrow this checkout's git objects (alternates) instead of
// copying them, which took most of the setup on a busy machine (RISA-4527).
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach } from "vitest";

import { SAMPLE_CONFIG, makeRepo, sampleData } from "../loops/sample-project/repo.mjs";
import { BASE, scaledWait } from "../loops/test-support/test-limits.mjs";
import { removeTemp, runGroup, runShort, tempDir } from "../loops/test-support/test-temp.mjs";
import { installDir } from "./ship.ts";

const SCRIPT = fileURLToPath(new URL("./ship.ts", import.meta.url));
const HERE = fileURLToPath(new URL("..", import.meta.url));
export const VERSION = "9.9.9";
export const BROKEN = "9.9.8";
export const NOISY = "9.9.7";
export const BACKLOG =
  "# Backlog\n\n## Topics\n\n## Items\n\n### SAM-1 · bug · A sample item\n\n- status: ready\n";

/** A ship test's time limit: each runs the hooks, dozens of git and node starts. */
export const SHIP_LIMIT = scaledWait(3 * BASE.testTimeout);
/** One child's limit in seconds, at the load when it starts. */
const childLimit = () => Math.ceil(scaledWait(3 * BASE.testTimeout) / 1000);

/** makeRepo's git identity, for the amended commit. */
const IDENT = ["-c", "user.name=t", "-c", "user.email=t@t"];

export let root = "",
  clone = "",
  repo = "",
  home = "";
/** R's stdout; throws with its stderr unless it exited 0. */
const ok = (/** @type {ReturnType<typeof runShort>} */ r, /** @type {string} */ what) => {
  if (r.status !== 0)
    throw new Error(`${what} failed (${r.error?.message ?? `exit ${r.status ?? r.signal}`}): ${r.stderr}`);
  return String(r.stdout);
};
export const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ ...a) =>
  ok(
    runShort("git", ["-C", dir, ...a], { encoding: "utf8", limit: childLimit() }),
    `git ${a.join(" ")}`,
  ).trim();
export const git = (/** @type {string[]} */ ...a) => gitIn(repo, ...a);

/** The environment with none of the running test's RISA_* variables. */
export const clean = () =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));

/** The one built sample project, which each sample() copies: makeRepo is slow on a busy machine. */
const template = () => {
  const dir = join(root, "template");
  if (!existsSync(dir)) makeRepo(dir, { files: { ...sampleData(), "work/backlog.md": BACKLOG } });
  return dir;
};

/** A sample project at DIR whose config pins PIN (null: no pin), named NAME. */
export const sample = (
  /** @type {string} */ dir,
  /** @type {string} */ name,
  /** @type {string | null} */ pin,
) => {
  const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  config.name = name;
  if (pin) config.risaVersion = pin;
  cpSync(template(), dir, { recursive: true });
  writeFileSync(join(dir, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
  gitIn(dir, "add", "risa.json");
  gitIn(dir, ...IDENT, "commit", "-q", "--no-verify", "--amend", "-m", "chore: init");
  return dir;
};

export const machine = (/** @type {string[]} */ ...paths) =>
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: paths.map((path) => ({ path })) }));

export const hook = (/** @type {string} */ verb, /** @type {string} */ version, extra = {}) => {
  const r = runGroup(process.execPath, [SCRIPT, verb, version], {
    cwd: repo,
    limit: childLimit(),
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
  return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
};
export const smoke = (/** @type {string} */ version) => hook("smoke", version);

/** The open asks in DIR's repo, read through the install's `risa asks --json` (never DIR's pin). */
export const asksIn = (/** @type {string} */ dir) =>
  JSON.parse(
    ok(
      runGroup(join(installDir(VERSION, home), "bin", "risa"), ["asks", "--json"], {
        cwd: dir,
        limit: childLimit(),
        encoding: "utf8",
        env: {
          ...clean(),
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          HOME: home,
          RISA_MACHINE_CONFIG: join(root, "machine.json"),
          RISA_NO_PIN: "1",
        },
      }),
      "risa asks --json",
    ),
  );

beforeAll(() => {
  root = realpathSync(tempDir("release-smoke-"));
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
  gitIn(root, "clone", "-q", "--no-checkout", "--shared", HERE, clone);
  // The clone's origin is this checkout: drop it, so nothing can reach it.
  c("remote", "remove", "origin");
  c("config", "user.email", "t@example.com");
  c("config", "user.name", "T");
  c("config", "core.hooksPath", "/dev/null");
  // As makeRepo's repos have: no background maintenance in a repo whose objects another borrows.
  c("config", "gc.auto", "0");
  c("config", "maintenance.auto", "false");
  c("tag", "-a", `v${VERSION}`, "-m", `v${VERSION}`, head);
  /** Tags release V: HEAD with its bin/risa TEXT, made in git's objects alone (no checkout). */
  const release = (/** @type {string} */ v, /** @type {string} */ text) => {
    writeFileSync(join(root, "risa-text"), text);
    const blob = c("hash-object", "-w", join(root, "risa-text"));
    c("read-tree", head);
    c("update-index", "--cacheinfo", `100755,${blob},bin/risa`);
    const commit = c("commit-tree", c("write-tree"), "-p", head, "-m", `chore: v${v}'s broken risa`);
    c("tag", "-a", `v${v}`, "-m", `v${v}`, commit);
  };
  // A release whose bin/risa can't start.
  release(BROKEN, "#!/usr/bin/env bash\necho 'risa: broken' >&2\nexit 3\n");
  // A release whose bin/risa prints six account link notes before its cause (RISA-1534).
  const notes = [1, 2, 3, 4, 5, 6]
    .map((n) => `echo 'accounts: work: unknown  /tmp/x/stray-${n}: not an entry setup knows; left alone' >&2`)
    .join("\n");
  release(NOISY, `#!/usr/bin/env bash\n${notes}\necho 'risa: the real cause' >&2\nexit 3\n`);
  // The shipping repo: a sample project with no pin, holding the clone's tags.
  repo = sample(join(root, "ship"), "sample-ship", null);
  // It reads the clone's objects in place, so the fetch only writes the tags.
  writeFileSync(join(repo, ".git", "objects", "info", "alternates"), `${join(clone, ".git", "objects")}\n`);
  git("fetch", "-q", clone, "refs/tags/*:refs/tags/*");
  sample(join(root, "old"), "sample-old", "0.1.0");
  sample(join(root, "current"), "sample-current", VERSION);
}, scaledWait(BASE.hookTimeout));
afterAll(() => {
  if (root) removeTemp(root);
});
beforeEach(() => {
  home = join(root, `home-${Math.random().toString(36).slice(2)}`);
  mkdirSync(home);
  machine(repo, join(root, "old"));
});
