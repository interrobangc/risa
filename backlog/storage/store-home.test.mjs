// The backlog command with `inbox.planning`: the backlog and archive are the inbox
// store's `sample/backlog.md` and `sample/backlog-archive.md`, so every write is a store
// commit and the project's trunk gets none (but ci-file's quarantine list). Temp bare
// repos stand in for the private store and the project's origin; the clones, the
// machine config and the project are the test's own, never ~/.risa or this checkout's. Tests ./store-home.ts
// through the command.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../../loops/test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../../loops/test-support/config-fixture.mjs";
import { parse, render } from "../items.ts";
import { newInboxEntries } from "../inbox/inbox-format.ts";
import { BRANCH } from "../../loops/store/private-store-read.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import { FORM } from "../test-form.mjs";

const BACKLOG = new URL("../../loops/commands/backlog-front.ts", import.meta.url).pathname;
const STORE_BACKLOG = "sample/backlog.md";
const STORE_ARCHIVE = "sample/backlog-archive.md";
const STORE_INBOX = "sample.md";
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const BASE_BACKLOG = `# Backlog

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`fixes-x\` | — | — | — | standing fixes |

## Items

### B-1 · bug · Sign-in can be submitted twice

- status: triaged
- prd: fixes-x
- owner:
- commit:
`;
const INBOX = "# Inbox\n\n## Bugs\n\n- The export button does nothing\n";
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** @type {string} */ let root;
/** @type {string} */ let storeRemote;
/** @type {string} */ let dir;
/** @type {string} */ let origin;
/** @type {Record<string, string | undefined>} */ let env;

/** `backlog …` in the project, from the clones folder CLONES (a machine of its own). */
const backlog = (args, { clones = "clones", input = "" } = {}) => {
  const r = spawnSync("node", [BACKLOG, ...args], {
    cwd: dir,
    encoding: "utf8",
    input,
    env: { ...env, RISA_CONFIG: join(dir, "risa.json"), RISA_INBOX_STORE: join(root, clones) },
  });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
/** The store as another machine sees it (its own clone). */
const elsewhere = () => storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(root, "clones-other") } });
const storeFile = (file) => elsewhere().read(file) ?? "";
const storeCommits = () => Number(git(storeRemote, "rev-list", "--count", BRANCH));
/** The files the store's last commit changed. */
const storeTouched = () =>
  git(storeRemote, "diff-tree", "--root", "--no-commit-id", "--name-only", "-r", BRANCH).split("\n").sort();
const trunkCommits = () => Number(git(dir, "rev-list", "--count", "dev"));
const ids = (text) => [...text.matchAll(/^### (B-\d+) /gm)].map((m) => m[1]);

beforeEach(() => {
  root = realpathSync(tempDir("backlog-store-"));
  storeRemote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", storeRemote]);
  env = {
    ...process.env,
    ...IDENTITY,
    BACKLOG_BY: "",
    BACKLOG_PICKUP: "off",
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
  };
  Object.assign(process.env, IDENTITY);
  // The project: its trunk holds no backlog (the move took it to the store).
  dir = join(root, "sample");
  origin = join(root, "sample-origin.git");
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
  writeFileSync(
    join(dir, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: storeRemote, planning: true } }, null, 2),
  );
  writeFileSync(join(dir, "quarantine.txt"), "# the quarantine\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "push", "-q", "origin", "dev");
  elsewhere().writeFiles(
    [STORE_BACKLOG, STORE_INBOX],
    () => ({ [STORE_BACKLOG]: render(FORM, parse(FORM, BASE_BACKLOG)), [STORE_INBOX]: INBOX }),
    "seed",
    { log: () => {} },
  );
});
afterEach(() => removeTemp(root));

describe("the backlog command with inbox.planning", () => {
  it("writes an item, its status and a PRD row to the store, and makes no trunk commit", () => {
    const before = trunkCommits();
    expect(backlog(["add", "feature", "Dark mode for the dashboard"])).toMatchObject({
      status: 0,
      out: "added B-2",
    });
    expect(backlog(["set", "B-2", "status=triaged"]).status).toBe(0);
    expect(backlog(["prd", "add", "t"])).toMatchObject({ status: 0, out: "added t" });

    const text = storeFile(STORE_BACKLOG);
    expect(ids(text)).toEqual(["B-1", "B-2"]);
    expect(parse(FORM, text).items.find((i) => i.id === "B-2")?.status).toBe("triaged");
    expect(text).toMatch(/^\| `t` \|/m);
    const message = git(storeRemote, "log", "-1", "--format=%B", BRANCH);
    expect(message).toMatch(/^chore\(backlog\): prd add t\n\nBy: /);
    expect(message).toMatch(/Backlog-Tool: prd add/);

    expect(backlog(["list"]).out).toMatch(/^B-2 +feature +triaged .*Dark mode for the dashboard$/m);
    expect(backlog(["prd", "list"]).out).toMatch(/^t +/m);
    expect(trunkCommits()).toBe(before);
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("keeps two machines' writes, and archives a finished item in the same store commit", () => {
    expect(backlog(["list"], { clones: "clones-b" }).status).toBe(0); // b's copy, soon stale
    expect(backlog(["add", "feature", "Dark mode for the dashboard"], { clones: "clones-a" }).out).toBe(
      "added B-2",
    );
    expect(backlog(["add", "bug", "Timeline jumps on scroll"], { clones: "clones-b" }).out).toBe("added B-3");
    expect(ids(storeFile(STORE_BACKLOG))).toEqual(["B-1", "B-2", "B-3"]);

    expect(backlog(["set", "B-1", "status=dropped"]).status).toBe(0);
    const commits = storeCommits();
    expect(backlog(["archive"]).out).toBe(`archived 1 to ${storeRemote} ${STORE_ARCHIVE}: B-1`);
    expect(storeCommits()).toBe(commits + 1);
    expect(storeTouched()).toEqual([STORE_ARCHIVE, STORE_BACKLOG]);
    expect(ids(storeFile(STORE_BACKLOG))).toEqual(["B-2", "B-3"]);
    expect(ids(storeFile(STORE_ARCHIVE))).toEqual(["B-1"]);
    expect(backlog(["show", "B-1"]).out).toContain(`(archived in ${storeRemote} ${STORE_ARCHIVE})`);
  });

  it("ingests a store inbox line and drops it in one store commit; commit has nothing to do", () => {
    const before = trunkCommits();
    const commits = storeCommits();
    const r = backlog(["ingest"]);
    expect(r).toMatchObject({ status: 0, out: "B-2  bug       The export button does nothing\nfiled 1" });
    expect(storeCommits()).toBe(commits + 1);
    expect(storeTouched()).toEqual([STORE_INBOX, STORE_BACKLOG].sort());
    expect(newInboxEntries(FORM, storeFile(STORE_INBOX))).toEqual([]);
    expect(storeFile(STORE_BACKLOG)).toMatch(/From the inbox \(inbox key [0-9a-f]{12}\)/);
    expect(backlog(["ingest"]).out).toBe("nothing new in the inbox");
    expect(storeCommits()).toBe(commits + 1);

    expect(backlog(["commit"])).toMatchObject({
      status: 0,
      out: `nothing to commit: the backlog is in the inbox store (${storeRemote})`,
    });
    expect(trunkCommits()).toBe(before);
  });

  it("doctor: clean, then --fix drops a filed line left in the store inbox in one store commit", () => {
    expect(backlog(["doctor"])).toMatchObject({ status: 0, out: "backlog ok" });
    expect(backlog(["ingest"]).status).toBe(0);
    // The filed line comes back (another machine's stale write): the doctor names it.
    elsewhere().write(STORE_INBOX, () => INBOX, "the line again", { log: () => {} });
    const found = backlog(["doctor"]);
    expect(found.status).toBe(1);
    expect(found.out).toMatch(
      /^B-2 {2}is filed, but its line \("The export button does nothing"\) is still in the inbox store .*; ingest removes it \(--fix\)$/m,
    );
    const commits = storeCommits();
    const fixed = backlog(["doctor", "--fix"]);
    expect(fixed.out).toContain(`removed 1 filed line from ${storeRemote} ${STORE_INBOX}`);
    expect(fixed.out).toContain("backlog ok");
    expect(storeCommits()).toBe(commits + 1);
    expect(storeTouched()).toEqual([STORE_INBOX]);
    expect(newInboxEntries(FORM, storeFile(STORE_INBOX))).toEqual([]);
  });

  it("prd show finds an archived row in the store's archive", () => {
    expect(backlog(["prd", "add", "old", "flags=done"]).status).toBe(0);
    expect(backlog(["prd", "archive"]).out).toBe(
      `archived 1 done PRD row to ${storeRemote} ${STORE_ARCHIVE}: old`,
    );
    expect(storeFile(STORE_ARCHIVE)).toMatch(/^\| `old` \|/m);
    expect(backlog(["prd", "show", "old"]).out).toMatch(
      new RegExp(`^old · done \\(archived in ${storeRemote} ${STORE_ARCHIVE}\\)`),
    );
  });

  it("ci-file writes the item to the store and the quarantine alone to a pushed trunk commit", () => {
    const flake = {
      key: "k1",
      title: "CI flake: a",
      prd: "fixes-x",
      note: "flaked",
      quarantine: { file: "loops/a.test.mjs", name: "one" },
    };
    const before = trunkCommits();
    const r = backlog(["ci-file", "--push"], { input: JSON.stringify({ findings: [flake] }) });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({
      filed: [{ key: "k1", id: "B-2", created: true }],
      pushed: true,
    });
    expect(ids(storeFile(STORE_BACKLOG))).toEqual(["B-1", "B-2"]);
    expect(trunkCommits()).toBe(before + 1);
    expect(git(dir, "show", "--name-only", "--format=", "HEAD")).toBe("quarantine.txt");
    expect(git(dir, "show", "HEAD:quarantine.txt")).toContain("loops/a.test.mjs\tone\tB-2");
    expect(readFileSync(join(dir, "quarantine.txt"), "utf8")).toContain("B-2");
    expect(git(origin, "rev-parse", "dev")).toBe(git(dir, "rev-parse", "dev"));
    expect(git(dir, "status", "--porcelain")).toBe("");
  });
});
