// Tests only: the inbox store's fixture (inbox-store.test.mjs, inbox-store-write.test.mjs and
// inbox-store-notes.test.mjs). A temp bare repo stands in for the private one, and each clone's
// folder is the test's own (RISA_INBOX_STORE), never ~/.risa.
//
// useStoreFixture() registers the file's hooks: before each test a fresh temp root and bare
// remote (root and remote, live bindings), the commit identity set; after it both are gone.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import { removeTemp, tempDir } from "../loops/test-support/test-temp.mjs";
import { BRANCH } from "./inbox-store-read.ts";
import { storeFor } from "./inbox-store-write.ts";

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

/** Registers the calling test file's hooks: a fresh root and bare remote per test. */
export const useStoreFixture = () => {
  beforeEach(() => {
    Object.assign(process.env, IDENTITY);
    root = realpathSync(tempDir("inbox-store-"));
    remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
  });
  afterEach(() => {
    for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
    removeTemp(root);
  });
};
