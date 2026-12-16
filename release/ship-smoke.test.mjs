// Risa's smoke and notify hooks (release/ship.ts). The tags come from a throwaway
// clone of this checkout's HEAD, tagged there, so an install's bin/risa is this
// checkout's code at that commit; the shipping repo the hooks run in is a sample
// project (makeRepo) holding those tags, so smoke's backlog list reads the sample's
// backlog, never this checkout's. HOME, the machine config and every asks folder are
// temp paths, and osascript is a stub; nothing here pushes, tags this repo or writes
// the real ~/.risa.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  symlinkSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { storeFor } from "../backlog/inbox-store-write.ts";
import { HOMES_FILE } from "../loops/fleet/home.ts";
import { MAX_QUEUED } from "../loops/asks/messages.ts";
import { entries, outboxDir, put } from "../loops/asks/outbox.ts";
import { MARKER_FILE, markerText } from "../loops/store/live-backend.ts";
import { SAMPLE_CONFIG, makeRepo, sampleData } from "../loops/sample-project/repo.mjs";
import { unnoticed } from "../loops/test-support/hub-notice.ts";
import { childEnv } from "../loops/test-support/test-env.mjs";
import { NOTIFY_TOPIC, installDir, releaseMessage } from "./ship.ts";

const SCRIPT = fileURLToPath(new URL("./ship.ts", import.meta.url));
const HERE = fileURLToPath(new URL("..", import.meta.url));
const VERSION = "9.9.9";
const BROKEN = "9.9.8";
const NOISY = "9.9.7";
const BACKLOG = "# Backlog\n\n## Topics\n\n## Items\n\n### SAM-1 · bug · A sample item\n\n- status: ready\n";

let root = "",
  clone = "",
  repo = "",
  home = "";
const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const git = (/** @type {string[]} */ ...a) => gitIn(repo, ...a);

/** The environment with none of the running test's RISA_* variables. */
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));

/** A sample project at DIR whose config pins PIN (null: no pin), named NAME. */
const sample = (/** @type {string} */ dir, /** @type {string} */ name, /** @type {string | null} */ pin) => {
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

const machine = (/** @type {string[]} */ ...paths) =>
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: paths.map((path) => ({ path })) }));

const hook = (/** @type {string} */ verb, /** @type {string} */ version, extra = {}) => {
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
const smoke = (/** @type {string} */ version) => hook("smoke", version);

/** The open asks in DIR's repo, read through the install's `risa asks --json` (never DIR's pin). */
const asksIn = (/** @type {string} */ dir) =>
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

describe("smoke", () => {
  it("installs the tag, tries it, and reuses the install when run again", () => {
    const dir = installDir(VERSION, home);
    const r = smoke(VERSION);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    // No hub URL here: the migrate step says it skipped (fleet-state-2).
    expect(r.out).toMatch(/^migrate: no hub URL on this machine .*skipped.*\n/);
    expect(r.out.slice(r.out.indexOf("\n") + 1)).toBe(
      `install=${dir}\nlink=ln -sf ${dir}/bin/risa ~/.local/bin/risa\n`,
    );
    expect(execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()).toBe(
      git("rev-parse", `v${VERSION}^{commit}`),
    );
    expect(existsSync(join(home, ".local"))).toBe(false);

    const again = smoke(VERSION);
    expect(again.status).toBe(0);
    expect(again.out).toBe(`${dir} is already at v${VERSION}: reusing it\n${r.out}`);
    expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
  }, 60_000);

  it("refuses an install at another commit", () => {
    const dir = installDir(VERSION, home);
    git("worktree", "add", "-q", "--detach", dir, `v${VERSION}~1`);
    const r = smoke(VERSION);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(new RegExp(`${dir} is at \\w+, not v${VERSION} \\(\\w+\\): move it aside`));
    expect(r.out).not.toMatch(/install=/);
    git("worktree", "remove", "--force", dir);
  }, 60_000);

  it("names the step when the install's bin/risa --root fails", () => {
    const r = smoke(BROKEN);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(`v${BROKEN}'s bin/risa --root failed (exit 3): risa: broken`);
    expect(r.out).not.toMatch(/install=/);
    git("worktree", "remove", "--force", installDir(BROKEN, home));
  }, 60_000);

  it("shows a failed step's cause, not the account link notes before it (RISA-1534)", () => {
    const r = smoke(NOISY);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(`v${NOISY}'s bin/risa --root failed (exit 3): risa: the real cause`);
    expect(r.err).not.toMatch(/stray-|left alone/);
    git("worktree", "remove", "--force", installDir(NOISY, home));
  }, 60_000);

  /** The machine config with ACCOUNTS (and the shipping repo), as JSON. */
  const withAccounts = (/** @type {unknown[]} */ accounts) =>
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: repo }], accounts }));

  it("passes an install that stops only on this machine's account links, naming the problem (RISA-1521)", () => {
    const main = join(home, ".claude");
    const backup = join(home, ".claude-personal");
    mkdirSync(join(main, "projects", "-x", "memory"), { recursive: true });
    writeFileSync(join(main, "projects", "-x", "memory", "MEMORY.md"), "- a fictional memory\n");
    // A real memory folder where the link goes: a skip, which the machine check fails on.
    mkdirSync(join(backup, "projects", "-x", "memory"), { recursive: true });
    writeFileSync(join(backup, "projects", "-x", "memory", "MEMORY.md"), "- its own fictional memory\n");
    writeFileSync(join(backup, "daemon.log"), "");
    withAccounts([
      { name: "main", dir: main },
      { name: "personal", dir: backup },
    ]);
    const dir = installDir(VERSION, home);
    const r = smoke(VERSION);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    const notes = r.out.split("\n").filter((l) => l.startsWith("note: "));
    expect(notes).toEqual([
      expect.stringMatching(
        /^note: this machine's account links, not the release's: accounts: personal: skip {2}.*\/projects\/-x\/memory: a real folder, not replaced/,
      ),
    ]);
    expect(r.out).toContain(`install=${dir}\n`);
    git("worktree", "remove", "--force", dir);
  }, 60_000);

  it("still fails on a machine check failure other than account links", () => {
    withAccounts([{ name: "not a name!", dir: join(home, ".claude") }]);
    const r = smoke(VERSION);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(`v${VERSION}'s loops/landing/install.ts install failed (exit 2)`);
    expect(r.out).not.toMatch(/install=|note: /);
    git("worktree", "remove", "--force", installDir(VERSION, home));
  }, 60_000);
});

describe("notify", () => {
  it("files one report in each project pinned below the version, none in the shipping repo's asks", () => {
    expect(smoke(VERSION).status).toBe(0);
    machine(repo, join(root, "old"), join(root, "current"));
    const shipAsks = join(root, "ship-asks");
    const config = join(repo, "risa.json");
    const r = hook("notify", VERSION, {
      RISA_ASKS_DIR: shipAsks,
      RISA_SHIPS_DIR: join(root, "ships"),
      RISA_CONFIG: config,
      RISA_CONFIG_FOUND: config,
    });
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toBe(
      `notified=sample-old (0.1.0)\nelsewhere=none\nstep=pinned below v${VERSION}: sample-old (v0.1.0)\n`,
    );
    const old = asksIn(join(root, "old"));
    expect(old).toHaveLength(1);
    expect(old[0]).toMatchObject({ kind: "report", topic: NOTIFY_TOPIC });
    expect(old[0].text).toMatch(`Risa v${VERSION} is out; this project pins 0.1.0`);
    expect(old[0].text).toMatch(`run risa install ${VERSION}, then set risaVersion to ${VERSION}`);
    expect(asksIn(join(root, "current"))).toEqual([]);
    expect(existsSync(shipAsks) ? readdirSync(shipAsks) : []).toEqual([]);
    expect(existsSync(join(repo, ".loops", ".asks"))).toBe(false);
    git("worktree", "remove", "--force", installDir(VERSION, home));
  }, 60_000);

  /** Git's identity for the store's commits (HOME is a temp folder). */
  const ident = {
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  /** A fresh inbox store holding FILES' inboxes, and the clones folder that has its one clone. */
  const store = (/** @type {string[]} */ ...files) => {
    const id = Math.random().toString(36).slice(2);
    const remote = join(root, `store-${id}.git`);
    const clones = join(root, `clones-${id}`);
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const s = storeFor(remote, { env: { ...process.env, RISA_INBOX_STORE: clones } });
    for (const f of files) s.write(f, () => `# ${f}\n`, `seed ${f}`, { log: () => {} });
    return { remote, clones };
  };
  // Nothing listens on port 1: every send queues in the outbox.
  const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
  /**
   * REMOTE's store (through CLONES) with `messages` on the hub and faraway's home on another
   * machine; the env a send then queues its signed envelope in HOME's outbox with.
   */
  const onHub = (/** @type {string} */ remote, /** @type {string} */ clones) => {
    const s = storeFor(remote, { env: { ...process.env, ...ident, RISA_INBOX_STORE: clones } });
    const away = { machine: "mac-far", since: "2026-11-28T10:00:00Z" };
    s.write(HOMES_FILE, () => `${JSON.stringify({ faraway: away })}\n`, "homes", { log: () => {} });
    s.write(MARKER_FILE, () => markerText(["messages"]), "fixture marker", { log: () => {} });
    return {
      ...ident,
      RISA_INBOX_STORE: clones,
      RISA_HUB_URL: DEAD,
      RISA_MACHINE_KEY: join(home, "machine.key"),
    };
  };
  /** The signed envelopes in this test's outbox addressed to PROJECT. */
  const queued = (/** @type {string} */ project) =>
    entries({ dir: outboxDir({ HOME: home }) }).filter((e) => e.to === project);

  it("messages each store project with no checkout here, and files the local checkout's report", () => {
    expect(smoke(VERSION).status).toBe(0);
    // faraway is on another machine; sample-old has a checkout here; sample-ship is this one.
    const { remote, clones } = store("faraway.md", "sample-old.md", "sample-ship.md");
    const before = asksIn(join(root, "old")).length;
    const r = hook("notify", VERSION, onHub(remote, clones));
    expect(unnoticed(r.err)).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toBe(
      `notified=sample-old (0.1.0)\nelsewhere=faraway\nstep=pinned below v${VERSION}: sample-old (v0.1.0)\n`,
    );
    const [m, ...more] = queued("faraway");
    expect(more).toEqual([]);
    expect(m).toMatchObject({
      to: "faraway",
      text: releaseMessage(VERSION),
      from: { project: "sample-ship" },
    });
    expect(m.text).toMatch("If this project pins a lower risaVersion");
    expect(m.text).toMatch(`run risa install ${VERSION}, then set risaVersion to ${VERSION}`);
    expect(queued("sample-old")).toEqual([]);
    expect(queued("sample-ship")).toEqual([]);
    expect(asksIn(join(root, "old"))).toHaveLength(before + 1);
    git("worktree", "remove", "--force", installDir(VERSION, home));
  }, 60_000);

  it("sends no store message to a checkout here whose config doesn't validate (RISA-1111)", () => {
    expect(smoke(VERSION).status).toBe(0);
    const bad = sample(join(root, `bad-${Math.random().toString(36).slice(2)}`), "sample-bad", "0.1.0");
    const config = JSON.parse(readFileSync(join(bad, "risa.json"), "utf8"));
    writeFileSync(join(bad, "risa.json"), JSON.stringify({ ...config, risaVersion: 7 }));
    machine(repo, join(root, "old"), bad);
    const { remote, clones } = store("faraway.md", "sample-old.md", "sample-bad.md", "sample-ship.md");
    const r = hook("notify", VERSION, onHub(remote, clones));
    expect(r.status).toBe(0);
    expect(r.out).toBe(
      `notified=sample-old (0.1.0)\nelsewhere=faraway\nstep=pinned below v${VERSION}: sample-old (v0.1.0)\n`,
    );
    expect(r.err).toMatch(`ship notify: ${bad} skipped: `);
    expect(r.err).not.toMatch("may be messaged as well");
    expect(queued("sample-bad")).toEqual([]);
    expect(queued("faraway")).toHaveLength(1);
    git("worktree", "remove", "--force", installDir(VERSION, home));
  }, 60_000);

  it("says once that a checkout here whose config isn't JSON may be messaged as well", () => {
    expect(smoke(VERSION).status).toBe(0);
    const bad = sample(join(root, `junk-${Math.random().toString(36).slice(2)}`), "sample-junk", "0.1.0");
    writeFileSync(join(bad, "risa.json"), "{ not json");
    machine(repo, join(root, "old"), bad);
    const { clones } = store("faraway.md");
    const r = hook("notify", VERSION, { ...ident, RISA_INBOX_STORE: clones });
    expect(r.status).toBe(0);
    expect(r.out).toBe(
      `notified=sample-old (0.1.0)\nelsewhere=faraway\nstep=pinned below v${VERSION}: sample-old (v0.1.0)\n`,
    );
    const lines = r.err.split("\n").filter(Boolean);
    expect(lines.filter((l) => l.startsWith(`ship notify: ${bad} skipped: `))).toHaveLength(1);
    expect(lines.filter((l) => l.includes("may be messaged as well"))).toEqual([
      `ship notify: ${bad}'s name can't be read, so a store project matching it may be messaged as well`,
    ]);
    git("worktree", "remove", "--force", installDir(VERSION, home));
  }, 60_000);

  it("fails the phase when a send fails, after filing the local report", () => {
    expect(smoke(VERSION).status).toBe(0);
    const { remote, clones } = store("faraway.md");
    const before = asksIn(join(root, "old")).length;
    // An outbox already full for faraway (MAX_QUEUED) refuses the send.
    const dir = outboxDir({ HOME: home });
    const full = Array.from({ length: MAX_QUEUED }, (_, i) => ({
      id: `mac-full-${i}`,
      from: { project: "sample-ship", machine: "mac-full", session: null },
      to: "faraway",
      text: "a fictional queued note",
      sentAt: "2026-12-01T10:00:00Z",
    }));
    for (const e of full) put(e, { dir });
    const r = hook("notify", VERSION, onHub(remote, clones));
    for (const e of full) rmSync(join(dir, `${e.id}.json`), { force: true });
    expect(r.status).toBe(1);
    expect(r.out).toBe(`notified=sample-old (0.1.0)\nstep=pinned below v${VERSION}: sample-old (v0.1.0)\n`);
    expect(r.err).toMatch("ship notify: messaging faraway failed: ");
    expect(r.err).toMatch("ship notify: no report or message reached faraway");
    expect(asksIn(join(root, "old"))).toHaveLength(before + 1);
    git("worktree", "remove", "--force", installDir(VERSION, home));
  }, 60_000);

  /** A fake older release v<VERSION> in HOME whose bin/risa fails on any call. */
  const failingRelease = (/** @type {string} */ version) => {
    const dir = installDir(version, home);
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "risa"), "#!/bin/sh\necho 'risa: unknown key hub' >&2\nexit 1\n");
    chmodSync(join(dir, "bin", "risa"), 0o755);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version }));
  };

  it("files the report with the shipped release in a peer whose pinned release is installed and fails (RISA-1362)", () => {
    expect(smoke(VERSION).status).toBe(0);
    failingRelease("0.1.0");
    const before = asksIn(join(root, "old")).length;
    const r = hook("notify", VERSION);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/^notified=sample-old \(0\.1\.0\)\n/);
    const old = asksIn(join(root, "old"));
    expect(old).toHaveLength(before + 1);
    expect(old.at(-1)).toMatchObject({ kind: "report", topic: NOTIFY_TOPIC });
    git("worktree", "remove", "--force", installDir(VERSION, home));
  }, 60_000);

  it("names the peer and fails when its report can't be filed (RISA-1362)", () => {
    expect(smoke(VERSION).status).toBe(0);
    failingRelease("0.1.0");
    // A file where the peer's .loops folder goes: its asks folder can't be made.
    const peer = sample(join(root, `stuck-${Math.random().toString(36).slice(2)}`), "sample-stuck", "0.1.0");
    writeFileSync(join(peer, ".loops"), "");
    machine(repo, peer);
    const r = hook("notify", VERSION);
    expect(r.status).toBe(1);
    expect(r.out).not.toMatch("notified=");
    expect(r.err).toMatch("ship notify: filing sample-stuck's report failed: ");
    expect(r.err).toMatch("ship notify: no report or message reached sample-stuck");
    git("worktree", "remove", "--force", installDir(VERSION, home));
  }, 60_000);

  it("prints only elsewhere= with no other repo", () => {
    expect(smoke(VERSION).status).toBe(0);
    machine(repo);
    const r = hook("notify", VERSION);
    expect(r.status).toBe(0);
    expect(r.out).toBe("elsewhere=none\n");
    git("worktree", "remove", "--force", installDir(VERSION, home));
  }, 60_000);

  it("refuses without an install", () => {
    const r = hook("notify", VERSION);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/no install at .*the smoke phase makes it/);
  });
});

describe("the link step (RISA-1316)", () => {
  /** HOME's ~/.local/bin/risa, linked to TARGET. */
  const link = (/** @type {string} */ target) => {
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    symlinkSync(target, join(home, ".local", "bin", "risa"));
  };
  /** An older release's install in HOME: its bin/risa and its package.json's version. */
  const older = (/** @type {string} */ version) => {
    const dir = installDir(version, home);
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "risa"), "#!/bin/sh\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version }));
    return dir;
  };
  const lines = (/** @type {string} */ out) => out.trimEnd().split("\n");

  /** HOME's ~/.local/bin/risa, as the hook's link. */
  const withLink = () => ({ RISA_BIN_LINK: join(home, ".local", "bin", "risa") });

  it("relinks a link to an older release and ends with the step saying so (RISA-1456)", () => {
    expect(smoke(VERSION).status).toBe(0);
    const dir = installDir(VERSION, home);
    link(join(older("9.9.0"), "bin", "risa"));
    const r = hook("notify", VERSION, withLink());
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(lines(r.out).at(-1)).toBe(`step=relinked ~/.local/bin/risa: v9.9.0 → v${VERSION}`);
    expect(realpathSync(join(home, ".local", "bin", "risa"))).toBe(realpathSync(join(dir, "bin", "risa")));
    git("worktree", "remove", "--force", dir);
  }, 60_000);

  it("with --no-link ends with the step to link the shipped install while the link runs an older one", () => {
    expect(smoke(VERSION).status).toBe(0);
    const dir = installDir(VERSION, home);
    link(join(older("9.9.0"), "bin", "risa"));
    const r = hook("notify", VERSION, { ...withLink(), RISA_NO_LINK: "1" });
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(lines(r.out).at(-1)).toBe(
      `step=this machine still runs v9.9.0: ask the user to link v${VERSION}: ln -sf ${dir}/bin/risa ~/.local/bin/risa`,
    );
    // The repo pinned below is named, on its one line.
    expect(lines(r.out).at(-2)).toBe(`step=pinned below v${VERSION}: sample-old (v0.1.0)`);
    git("worktree", "remove", "--force", dir);
  }, 60_000);

  /**
   * A fake launchd host in ROOT: its LaunchAgents folder, a launchctl that does nothing, and what autostart install needs,
   * with a risa on PATH recording its argv to `calls` (the install starts the dispatcher service: `risa dispatch --restart`, this config's prd command).
   */
  const launchdHost = () => {
    const id = Math.random().toString(36).slice(2);
    const agents = join(root, `agents-${id}`);
    const sbin = join(root, `sbin-${id}`);
    mkdirSync(sbin, { recursive: true });
    writeFileSync(join(sbin, "launchctl"), "#!/bin/sh\ncase $1 in print) exit 1;; esac\nexit 0\n");
    chmodSync(join(sbin, "launchctl"), 0o755);
    const calls = join(root, `risa-calls-${id}`);
    writeFileSync(join(sbin, "risa"), `#!/bin/sh\necho "$*" >> '${calls}'\nexit 0\n`);
    chmodSync(join(sbin, "risa"), 0o755);
    mkdirSync(join(root, `iTerm-${id}.app`), { recursive: true });
    const main = join(root, `job-main-${id}`);
    mkdirSync(join(main, ".loops"), { recursive: true });
    return {
      main,
      file: join(agents, "com.sample-ship.prd-watchdog.plist"),
      calls,
      env: childEnv({
        PATH: `${sbin}:${join(root, "bin")}:${process.env.PATH}`,
        RISA_SERVICES_DIR: join(root, `services-${id}`),
        RISA_HOST_AUTOSTART: "launchd",
        RISA_LAUNCH_AGENTS_DIR: agents,
        RISA_LAUNCHCTL: join(sbin, "launchctl"),
        RISA_HOST_TABS: "iterm",
        RISA_ITERM_APP: join(root, `iTerm-${id}.app`),
        RISA_NODE_BIN: process.execPath,
      }),
    };
  };
  /** A job in HOST's agents folder running TOOL's prd.sh in its main (the install's own plist text). */
  const job = async (/** @type {ReturnType<typeof launchdHost>} */ host, /** @type {string} */ tool) => {
    const { plist } = await import("../loops/dispatch/autostart.ts");
    mkdirSync(join(host.file, ".."), { recursive: true });
    writeFileSync(
      host.file,
      plist({ main: host.main, path: "/usr/bin", label: "com.sample-ship.prd-watchdog", tool }),
    );
  };

  it("after a relink, moves an autostart job on an older release to the shipped one (RISA-1463)", async () => {
    expect(smoke(VERSION).status).toBe(0);
    const dir = installDir(VERSION, home);
    const old = older("9.9.0");
    link(join(old, "bin", "risa"));
    const host = launchdHost();
    await job(host, join(old, "loops"));
    const r = hook("notify", VERSION, { ...withLink(), ...host.env });
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(lines(r.out).slice(-2)).toEqual([
      `step=relinked ~/.local/bin/risa: v9.9.0 → v${VERSION}`,
      `step=autostart job now runs v${VERSION}`,
    ]);
    const text = readFileSync(host.file, "utf8");
    expect(text).toContain(`<string>${join(dir, "bin", "risa")}</string>`);
    expect(text).not.toContain(`${old}/`);
    expect(text).toMatch(new RegExp(`<key>WorkingDirectory</key>\\s*<string>${host.main}</string>`));
    expect(readFileSync(host.calls, "utf8").trim().split("\n")).toEqual(["dispatch --restart"]);
    git("worktree", "remove", "--force", dir);
  }, 60_000);

  it("after a relink, says nothing of autostart with no job installed, and leaves a job on this release alone", async () => {
    expect(smoke(VERSION).status).toBe(0);
    const dir = installDir(VERSION, home);
    link(join(older("9.9.0"), "bin", "risa"));
    const host = launchdHost();
    const none = hook("notify", VERSION, { ...withLink(), ...host.env });
    expect(none.err).toBe("");
    expect(none.status).toBe(0);
    expect(lines(none.out).at(-1)).toBe(`step=relinked ~/.local/bin/risa: v9.9.0 → v${VERSION}`);
    expect(none.out).not.toMatch(/autostart/);
    expect(existsSync(host.file)).toBe(false);

    rmSync(join(home, ".local", "bin", "risa"));
    link(join(installDir("9.9.0", home), "bin", "risa"));
    await job(host, join(dir, "loops"));
    const before = readFileSync(host.file, "utf8");
    const same = hook("notify", VERSION, { ...withLink(), ...host.env });
    expect(same.status).toBe(0);
    expect(lines(same.out).at(-1)).toBe(`step=relinked ~/.local/bin/risa: v9.9.0 → v${VERSION}`);
    expect(same.out).not.toMatch(/autostart/);
    expect(readFileSync(host.file, "utf8")).toBe(before);
    git("worktree", "remove", "--force", dir);
  }, 60_000);

  it("says nothing of the link once it runs the shipped install", () => {
    expect(smoke(VERSION).status).toBe(0);
    const dir = installDir(VERSION, home);
    link(join(dir, "bin", "risa"));
    machine(repo, join(root, "current"));
    const r = hook("notify", VERSION, withLink());
    expect(r.status).toBe(0);
    expect(r.out).toBe("elsewhere=none\n");
    git("worktree", "remove", "--force", dir);
  }, 60_000);
});
