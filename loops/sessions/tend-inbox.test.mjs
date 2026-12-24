// inboxPending: the inbox store lines an ingest would still file. A temp bare repo stands
// in for the private store and another for the project's origin, as
// backlog/inbox/inbox-ingest.test.mjs makes them; the store's clones and the machine config are
// the test's own, never ~/.risa. Then the tender's own box: `tend --done`, and its read failures.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { pathsOf } from "../dispatch/door.ts";
import { storeFor } from "../store/private-store-write.ts";
import { createMessage, markDone, sessionMailbox } from "../messaging/messages.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { gather, tendPaths } from "./tend-facts.ts";
import { inboxPending } from "./tend-inbox.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const BACKLOG = new URL("../commands/backlog-front.ts", import.meta.url).pathname;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const BASE_BACKLOG =
  "# Backlog\n\n## Items\n\n### B-1 · bug · Sign-in can be submitted twice\n\n- status: triaged\n- prd:\n- owner:\n- commit:\n";
const THREE =
  "# Inbox\n\n## Bugs\n\n- The export button does nothing\n  seen on the reports page\n\n## Features\n\n- Dark mode for the dashboard\n- Export to CSV\n";
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** @type {string} */ let root;
/** @type {string} */ let storeRemote;
/** @type {Record<string, string | undefined>} */ let saved;
const ENV_KEYS = [
  "RISA_INBOX_STORE",
  "RISA_INBOX_STORE_BACKOFF_MS",
  "RISA_MACHINE_CONFIG",
  "PATH",
  ...Object.keys(IDENTITY),
];

/** A project's main checkout at root/NAME on dev, pushed to its own bare origin. */
function project(name, extra = {}) {
  const dir = join(root, name);
  const origin = join(root, `${name}-origin.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "dev", origin]);
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  git(dir, "remote", "add", "origin", origin);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...fixture, name, ...extra }, null, 2));
  mkdirSync(join(dir, "plans"));
  writeFileSync(join(dir, "plans/backlog.md"), BASE_BACKLOG);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "push", "-q", "origin", "dev");
  return dir;
}

/** The store as another machine writes it (its own clone). */
const elsewhere = () => storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(root, "clones-other") } });
const seed = (edit) => elsewhere().write("sample.md", edit, "seed", { log: () => {} });

/** `backlog ingest` in the project, its origin kept behind by a commit of the user's own. */
function ingestOffOrigin(dir) {
  writeFileSync(join(dir, "README.md"), "# Sample\n");
  git(dir, "add", "README.md");
  git(dir, "commit", "-q", "-m", "docs: a readme");
  const r = spawnSync("node", [BACKLOG, "ingest"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, BACKLOG_BY: "", BACKLOG_PICKUP: "off", RISA_CONFIG: join(dir, "risa.json") },
  });
  expect(r.status).toBe(0);
  expect(r.stdout).toContain("filed 3");
}

/** A `git` on PATH that logs its arguments to the returned file, then runs the real git. */
function gitShim() {
  const bin = join(root, "bin");
  const log = join(root, "git.log");
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  writeFileSync(log, "");
  process.env.PATH = `${bin}:${process.env.PATH}`;
  return () => readFileSync(log, "utf8").split("\n").filter(Boolean);
}

/** @type {string} */ let sample;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  root = realpathSync(testTempDir("tend-inbox-"));
  storeRemote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", storeRemote]);
  Object.assign(process.env, IDENTITY, {
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_INBOX_STORE_BACKOFF_MS: "0",
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
  });
  sample = project("sample", { inbox: { repo: storeRemote } });
  seed(() => THREE);
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("inboxPending", () => {
  it("counts the new lines, leaves out the ones an ingest filed that the store still holds, and counts one more", async () => {
    expect(await inboxPending(sample, { fetch: true })).toBe(3);
    ingestOffOrigin(sample);
    expect(elsewhere().read("sample.md")).toBe(THREE);
    expect(await inboxPending(sample, { fetch: true })).toBe(0);
    seed((t) => `${t}- Keyboard shortcuts for search\n`);
    expect(await inboxPending(sample)).toBe(0);
    expect(await inboxPending(sample, { fetch: true })).toBe(1);
  });

  it("gives 0 for a project with no inbox store", async () => {
    expect(await inboxPending(project("plain"), { fetch: true })).toBe(0);
  });

  it("gives 0 when the store can't be read or reached", async () => {
    const gone = project("gone", { inbox: { repo: join(root, "missing.git"), file: "sample.md" } });
    expect(await inboxPending(gone, { fetch: true })).toBe(0);
    process.env.RISA_INBOX_STORE = join(root, "not-a-folder");
    writeFileSync(join(root, "not-a-folder"), "");
    expect(await inboxPending(sample, { fetch: true })).toBe(0);
    expect(await inboxPending(sample)).toBe(0);
  });

  it("is silent on a main with no project config, and says a broken one once across polls (RISA-3657)", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const bare = join(root, "bare");
      mkdirSync(bare);
      expect(await inboxPending(bare)).toBe(0);
      expect(await inboxPending(bare)).toBe(0);
      expect(said).not.toHaveBeenCalled();
      const broken = project("broken");
      writeFileSync(join(broken, "risa.json"), "{ not json");
      expect(await inboxPending(broken)).toBe(0);
      expect(await inboxPending(broken)).toBe(0);
      expect(said).toHaveBeenCalledTimes(1);
      expect(String(said.mock.calls[0]?.[0])).toContain(join(broken, "risa.json"));
    } finally {
      said.mockRestore();
    }
  });

  it("fetches the store only with fetch: true", async () => {
    expect(await inboxPending(sample, { fetch: true })).toBe(3);
    const calls = gitShim();
    expect(await inboxPending(sample)).toBe(3);
    expect(calls().filter((c) => / fetch /.test(` ${c} `))).toEqual([]);
    expect(await inboxPending(sample, { fetch: true })).toBe(3);
    expect(calls().filter((c) => / fetch /.test(` ${c} `))).toHaveLength(1);
  });
});

describe("the tender's own box", () => {
  /** A main checkout with its mailboxes in files. */
  const checkout = () => {
    const main = join(root, "main");
    const asks = join(main, ".loops", ".asks");
    mkdirSync(asks, { recursive: true });
    mkdirSync(join(main, ".loops", ".sessions"));
    const env = {
      ...process.env,
      RISA_ASKS_DIR: asks,
      RISA_SESSIONS_DIR: join(main, ".loops", ".sessions"),
      RISA_MESSAGES_DIR: join(main, ".loops", ".messages"),
    };
    return { main, asks, env, box: sessionMailbox(main, "tender", env) };
  };

  it("tend --done succeeds on a message a reply already marked done, and refuses an unknown id (RISA-4539)", () => {
    const { env, box } = checkout();
    const from = { project: "sample", machine: "studio", session: "coordinator" };
    const { id } = createMessage(box, { from, to: "sample", text: "Check the lanes" });
    markDone(box, id);
    const tend = new URL("./tend.ts", import.meta.url).pathname;
    const done = (which) => runGroup(process.execPath, [tend, "--done", which], { encoding: "utf8", env });
    const again = done(id);
    expect(again.status, again.stderr).toBe(0);
    expect(done("m99").status).toBe(1);
  });

  it("a dispatcher's lock that can't be read is no dispatcher, and is not said", async () => {
    const { asks, env } = checkout();
    const p = tendPaths(asks, env);
    mkdirSync(pathsOf(p.main).lock, { recursive: true }); // there, and no file to read
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => said.mockRestore());
    await gather(p, env);
    expect(said).not.toHaveBeenCalled();
  });

  it("a read failure is told once over the polls, and again only after a good read (RISA-4524)", async () => {
    const { asks, env, box } = checkout();
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => said.mockRestore());
    const poll = () => gather(tendPaths(asks, env), env);
    const breakBox = () => writeFileSync(box, "not a folder");
    mkdirSync(join(box, ".."), { recursive: true });
    breakBox();
    for (let i = 0; i < 3; i++) expect((await poll()).own).toBeNull();
    expect(said).toHaveBeenCalledTimes(1);
    rmSync(box);
    expect((await poll()).own).not.toBeNull();
    expect(said).toHaveBeenCalledTimes(1);
    breakBox();
    await poll();
    await poll();
    expect(said).toHaveBeenCalledTimes(2);
  });
});
