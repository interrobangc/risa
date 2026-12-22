// Risa's notify hook (release/ship.ts), on the shared fixture (ship-smoke-fixture.mjs):
// its tags, sample projects and temp HOME. The smoke hook's tests are in ship-smoke.test.mjs.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { storeFor } from "../loops/store/private-store-write.ts";
import { HOMES_FILE } from "../loops/fleet/home.ts";
import { MAX_QUEUED } from "../loops/asks/messages.ts";
import { entries, outboxDir, put } from "../loops/asks/outbox.ts";
import { MARKER_FILE, markerText } from "../loops/store/live-backend.ts";
import { unnoticed } from "../loops/test-support/hub-notice.ts";
import { NOTIFY_TOPIC, installDir, releaseMessage } from "./ship.ts";
import {
  SHIP_LIMIT,
  VERSION,
  asksIn,
  clone,
  git,
  gitIn,
  home,
  hook,
  machine,
  repo,
  root,
  sample,
  smoke,
} from "./ship-smoke-fixture.mjs";

// A maintenance run in the background makes and removes .git/objects/maintenance.lock, which fails
// a copy of the repo under way (RISA-4599).
it("keeps automatic gc and maintenance off in the copied template, its copies and the clone", () => {
  for (const dir of [join(root, "template"), repo, join(root, "old"), clone]) {
    expect(gitIn(dir, "config", "--local", "gc.auto"), dir).toBe("0");
    expect(gitIn(dir, "config", "--local", "maintenance.auto"), dir).toBe("false");
  }
});

describe("notify", () => {
  it(
    "files one report in each project pinned below the version, none in the shipping repo's asks",
    () => {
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
    },
    SHIP_LIMIT,
  );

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
    gitIn(root, "init", "-q", "--bare", "-b", "main", remote);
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

  it(
    "messages each store project with no checkout here, and files the local checkout's report",
    () => {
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
    },
    SHIP_LIMIT,
  );

  it(
    "sends no store message to a checkout here whose config doesn't validate (RISA-1111)",
    () => {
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
    },
    SHIP_LIMIT,
  );

  it(
    "says once that a checkout here whose config isn't JSON may be messaged as well",
    () => {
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
    },
    SHIP_LIMIT,
  );

  it(
    "fails the phase when a send fails, after filing the local report",
    () => {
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
    },
    SHIP_LIMIT,
  );

  /** A fake older release v<VERSION> in HOME whose bin/risa fails on any call. */
  const failingRelease = (/** @type {string} */ version) => {
    const dir = installDir(version, home);
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "risa"), "#!/bin/sh\necho 'risa: unknown key hub' >&2\nexit 1\n");
    chmodSync(join(dir, "bin", "risa"), 0o755);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version }));
  };

  it(
    "files the report with the shipped release in a peer whose pinned release is installed and fails (RISA-1362)",
    () => {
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
    },
    SHIP_LIMIT,
  );

  it(
    "names the peer and fails when its report can't be filed (RISA-1362)",
    () => {
      expect(smoke(VERSION).status).toBe(0);
      failingRelease("0.1.0");
      // A file where the peer's .loops folder goes: its asks folder can't be made.
      const peer = sample(
        join(root, `stuck-${Math.random().toString(36).slice(2)}`),
        "sample-stuck",
        "0.1.0",
      );
      writeFileSync(join(peer, ".loops"), "");
      machine(repo, peer);
      const r = hook("notify", VERSION);
      expect(r.status).toBe(1);
      expect(r.out).not.toMatch("notified=");
      expect(r.err).toMatch("ship notify: filing sample-stuck's report failed: ");
      expect(r.err).toMatch("ship notify: no report or message reached sample-stuck");
      git("worktree", "remove", "--force", installDir(VERSION, home));
    },
    SHIP_LIMIT,
  );

  it(
    "prints only elsewhere= with no other repo",
    () => {
      expect(smoke(VERSION).status).toBe(0);
      machine(repo);
      const r = hook("notify", VERSION);
      expect(r.status).toBe(0);
      expect(r.out).toBe("elsewhere=none\n");
      git("worktree", "remove", "--force", installDir(VERSION, home));
    },
    SHIP_LIMIT,
  );

  it("refuses without an install", () => {
    const r = hook("notify", VERSION);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/no install at .*the smoke phase makes it/);
  });
});
