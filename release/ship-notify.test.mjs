// Risa's notify hook (release/ship.ts), on the shared fixture (ship-smoke-fixture.mjs):
// its tags, sample projects and temp HOME. The smoke hook's tests, and notify's relink and
// autostart steps, are in ship-smoke.test.mjs.
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { storeFor } from "../loops/store/private-store-write.ts";
import { HOMES_FILE } from "../loops/fleet/home.ts";
import { entries, outboxDir } from "../loops/messaging/outbox.ts";
import { MARKER_FILE, markerText } from "../loops/store/live-backend.ts";
import { installDir } from "./ship.ts";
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
    "tells no other project: not one pinned below the version here, nor one the store alone knows (RISA-4221)",
    () => {
      expect(smoke(VERSION).status).toBe(0);
      machine(repo, join(root, "old"), join(root, "current"));
      const before = asksIn(join(root, "old"));
      // faraway lives on another machine, with messages on a hub that is down: a send would queue.
      const remote = join(root, "store.git");
      const clones = join(root, "store-clones");
      const ident = {
        GIT_AUTHOR_NAME: "T",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "T",
        GIT_COMMITTER_EMAIL: "t@example.com",
      };
      gitIn(root, "init", "-q", "--bare", "-b", "main", remote);
      const s = storeFor(remote, { env: { ...process.env, ...ident, RISA_INBOX_STORE: clones } });
      const log = { log: () => {} };
      const away = { machine: "mac-far", since: "2026-11-28T10:00:00Z" };
      s.write("faraway.md", () => "# faraway\n", "seed", log);
      s.write(HOMES_FILE, () => `${JSON.stringify({ faraway: away })}\n`, "homes", log);
      s.write(MARKER_FILE, () => markerText(["messages"]), "marker", log);

      const r = hook("notify", VERSION, {
        ...ident,
        RISA_INBOX_STORE: clones,
        RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
        RISA_MACHINE_KEY: join(home, "machine.key"),
      });
      expect(r.status, r.err).toBe(0);
      // The user's own report still names who is behind.
      expect(r.out).toBe(`step=pinned below v${VERSION}: sample-old (v0.1.0)\n`);
      expect(asksIn(join(root, "old"))).toEqual(before);
      expect(entries({ dir: outboxDir({ HOME: home }) })).toEqual([]);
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
