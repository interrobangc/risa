// A store write whose fetch loses the tracking ref's lock to another fetch on the same
// clone (RISA-1351): a held `refs/remotes/origin/main.lock` stands in for the other
// fetch, a temp bare repo for the store, and each clone's folder is the test's own.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { BRANCH, FETCH_BACKOFF_MS, FETCH_TRIES, StoreError, refLockLost } from "./private-store-read.ts";
import { storeFor } from "./private-store-write.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const FILE = "sample.md";
const add = (line) => (text) => `${text ?? "# Inbox\n"}- ${line}\n`;

/** @type {string} */ let root;
/** @type {string} */ let remote;
const saved = { ...process.env };

const store = (name) => storeFor(remote, { env: { RISA_INBOX_STORE: join(root, `clones-${name}`) } });
const onRemote = (...args) => execFileSync("git", ["-C", remote, ...args], { encoding: "utf8" }).trim();

/**
 * A clone that has fetched the branch, then the remote moved on (another machine's
 * write) and another fetch holds the clone's tracking-ref lock.
 */
const racedClone = () => {
  const a = store("a");
  a.write(FILE, add("first"), "first", { log: () => {}, sleep: () => {} });
  store("b").write(FILE, add("second"), "second", { log: () => {}, sleep: () => {} });
  const lock = join(a.dir, "refs", "remotes", "origin", `${BRANCH}.lock`);
  writeFileSync(lock, "");
  return { a, lock };
};

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  root = realpathSync(tempDir("inbox-store-fetch-race-"));
  remote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
});
afterEach(() => {
  for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
  removeTemp(root);
});

describe("a store write's fetch that loses a ref-lock race", () => {
  it("is tried again after a short wait, and the write goes through", () => {
    const { a, lock } = racedClone();
    /** @type {number[]} */ const waits = [];
    const commit = a.write(FILE, add("third"), "third", {
      log: () => {},
      sleep: (ms) => {
        waits.push(ms);
        rmSync(lock, { force: true }); // the other fetch finishes
      },
    });
    expect(commit).toBe(onRemote("rev-parse", BRANCH));
    expect(waits).toEqual([FETCH_BACKOFF_MS]);
    expect(onRemote("show", `${BRANCH}:${FILE}`)).toBe("# Inbox\n- first\n- second\n- third");
  });

  it("gives up with today's 'nothing was written' error when every try loses the lock", () => {
    const { a } = racedClone();
    const before = onRemote("rev-parse", BRANCH);
    /** @type {number[]} */ const waits = [];
    const write = () =>
      a.write(FILE, add("third"), "third", { log: () => {}, sleep: (ms) => waits.push(ms) });
    expect(write).toThrow(StoreError);
    expect(write).toThrow(/couldn't fetch the inbox store .*cannot lock ref.*; nothing was written/);
    expect(waits.slice(0, FETCH_TRIES - 1)).toEqual(
      Array.from({ length: FETCH_TRIES - 1 }, (_, i) => FETCH_BACKOFF_MS * 2 ** i),
    );
    expect(onRemote("rev-parse", BRANCH)).toBe(before);
  });

  it("is the only failed fetch tried again: a remote that can't be reached fails at once", () => {
    const a = store("a");
    a.write(FILE, add("first"), "first", { log: () => {}, sleep: () => {} });
    execFileSync("git", ["-C", a.dir, "remote", "set-url", "origin", join(root, "gone.git")]);
    /** @type {number[]} */ const waits = [];
    expect(() =>
      a.write(FILE, add("second"), "second", { log: () => {}, sleep: (ms) => waits.push(ms) }),
    ).toThrow(/couldn't fetch the inbox store .*; nothing was written/);
    expect(waits).toEqual([]);
  });

  it("fetches a branch born between its failed fetch and ls-remote (RISA-1441)", () => {
    // A git on PATH whose first fetch fails on the empty remote, then (another writer's
    // first push) the branch is born before the store asks ls-remote.
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const bin = join(root, "bin");
    mkdirSync(bin);
    const marker = join(root, "fetched-once");
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh
case " $* " in
  *" fetch "*)
    if [ ! -e ${JSON.stringify(marker)} ]; then
      : > ${JSON.stringify(marker)}
      ${JSON.stringify(realGit)} "$@"; s=$?
      PATH=${JSON.stringify(process.env.PATH ?? "")} RISA_INBOX_STORE=${JSON.stringify(join(root, "clones-other"))} ${JSON.stringify(process.execPath)} --input-type=module -e ${JSON.stringify(`import { storeFor } from ${JSON.stringify(new URL("./private-store-write.ts", import.meta.url).pathname)}; storeFor(${JSON.stringify(remote)}).write(${JSON.stringify(FILE)}, (t) => (t ?? "# Inbox\n") + "- born\n", "born", { log: () => {} });`)}
      exit $s
    fi;;
esac
exec ${JSON.stringify(realGit)} "$@"
`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const a = store("a");
    process.env.PATH = `${bin}:${saved.PATH ?? ""}`;
    try {
      a.write(FILE, add("second"), "second", { log: () => {}, sleep: () => {} });
    } finally {
      process.env.PATH = saved.PATH;
    }
    expect(existsSync(marker)).toBe(true);
    expect(onRemote("show", `${BRANCH}:${FILE}`)).toBe("# Inbox\n- born\n- second");
  });

  it("knows a lost ref lock by git's words", () => {
    expect(
      refLockLost({
        stderr: "error: cannot lock ref 'refs/remotes/origin/main': is at 1a2b3c but expected 4d5e6f\n",
      }),
    ).toBe(true);
    expect(refLockLost({ stderr: "fatal: 'gone.git' does not appear to be a git repository\n" })).toBe(false);
  });
});
