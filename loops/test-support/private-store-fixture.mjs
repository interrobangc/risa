// Tests only: the inbox store's fixture (private-store.test.mjs, private-store-write.test.mjs and
// private-store-notes.test.mjs). A temp bare repo stands in for the private one, and each clone's
// folder is the test's own (RISA_INBOX_STORE), never ~/.risa.
//
// useStoreFixture() registers the file's hooks: before each test a fresh temp root and bare
// remote (root and remote, live bindings), the commit identity set; after it both are gone.
// Each remote is made by makeRemote: no git process outlives a push into it (RISA-4165).
import { execFileSync } from "node:child_process";
import { realpathSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import { removeTemp, tempDir } from "./test-temp.mjs";
import { BRANCH, TRACKING } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
export const FILE = "sample.md";
export const HEAD = "# Inbox\n";

/** @type {string} */ export let root;
/** @type {string} */ export let remote;
const saved = { ...process.env };
export const quiet = () => {};
/** No wait between refused pushes. */
export const fast = { log: quiet, sleep: () => {} };

/** A store with its clone in its own folder (a machine of its own). */
export const store = (name = "a") =>
  storeFor(remote, { env: { RISA_INBOX_STORE: join(root, `clones-${name}`) } });
/** A line added at the end of the file (a new file: the heading first). */
export const add = (line) => (text) => `${text ?? HEAD}- ${line}\n`;
export const onRemote = (...args) =>
  execFileSync("git", ["-C", remote, ...args], { encoding: "utf8" }).trim();
export const commits = () => Number(onRemote("rev-list", "--count", BRANCH));

/**
 * A fresh bare remote at PATH, its receive-pack starting no auto maintenance: by default each
 * push leaves a detached `git maintenance run --auto` in the remote, still running when a
 * test removes the remote or makes a new one in its place (RISA-4165). Only the remote's own
 * config stops it: git drops GIT_CONFIG_* from receive-pack's environment.
 */
export const makeRemote = (path) => {
  execFileSync("git", ["init", "-q", "--bare", path]);
  execFileSync("git", ["-C", path, "config", "receive.autogc", "false"]);
};

/** Registers the calling test file's hooks: a fresh root and bare remote per test. */
export const useStoreFixture = () => {
  beforeEach(() => {
    Object.assign(process.env, IDENTITY);
    root = realpathSync(tempDir("inbox-store-"));
    remote = join(root, "store.git");
    makeRemote(remote);
  });
  afterEach(() => {
    for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
    removeTemp(root);
  });
};

/** Sets the time CLONE's tip was last known to be the store's to AT: its last fetch's, and its last fetch's or push's that moved the branch. */
export function ageClone(/** @type {string} */ clone, /** @type {Date} */ at) {
  for (const file of ["FETCH_HEAD", TRACKING]) utimesSync(join(clone, file), at, at);
}
