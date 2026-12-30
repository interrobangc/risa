// `risa db clear <kind>` (loops/store/db-clear.ts, and its verb in db-cli.ts; RISA-1407, RISA-1827): a temp
// bare repo standing in for the inbox store, one hub for the file (freshHub), its rows set by each test, and a
// hub that doesn't answer. The `db` verbs run in process, but for one `risa db clear claims` child (RISA-3640).
// All projects and machines are fictional.
import { execFileSync } from "node:child_process";
import { lineWith } from "../test-support/line-with.ts";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publishFacts } from "../fleet/state-facts.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { freshHub, setClaims } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { CLEAR_KINDS, FIRST_HUB_ONLY_RELEASE, MARKER_FILE, clear, tooOld } from "./db-clear.ts";
import { dbMain } from "./db-cli.ts";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "./hub-db.ts";
import { OPS, recordsSchema } from "./hub-ops.ts";
import { storeFor } from "./private-store-write.ts";

const DB_CLI = fileURLToPath(new URL("./db-cli.ts", import.meta.url));
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T0 = "2026-11-30T09:00:00.000Z";
const NOW = Date.parse(T0);
const HOUR = 3600_000;
/** A stand-in for the first hub-only release: the constant says `unreleased` until a ship stamps it. */
const FIRST = "0.61.0";
const OLDER = "0.60.2";
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

/** Every kind's files in the fixture; no clear reads what one says. @type {Record<string, string[]>} */
const FILES = {
  claims: ["fleet-claims.json"],
  messages: ["bakery.messages.json", "pantry.messages.json"],
  digests: ["bakery.status.json", "pantry.status.json"],
  machines: ["galley.machine.json"],
  answers: ["bakery.answers.json"],
  marker: [MARKER_FILE],
};

const root = realpathSync(tempDir("db-clear-"));
let HUB = "";
let dropHub = async () => {};
beforeAll(async () => {
  ({ url: HUB, drop: dropHub } = await freshHub(join(root, "hub")));
});
afterAll(async () => {
  await dropHub();
  removeTemp(root);
});

const digest = (/** @type {any} */ over = {}) => ({
  v: 1,
  at: T0,
  release: FIRST,
  running: FIRST,
  rows: [],
  ...over,
});

/**
 * The hub's rows set: DIGESTS by project, a machine record per name of TENDERS, whose tender runs its release
 * (undefined: it publishes nothing).
 * @param {Record<string, any>} digests @param {Record<string, string | null | undefined>} tenders
 */
async function hubHolds(digests, tenders) {
  const db = await connect(HUB);
  try {
    await db.query("delete from records");
    await db.query("delete from machine_facts");
    for (const [key, record] of Object.entries(digests))
      await OPS["records.put"](db, { kind: "digest", key, record, at: T0 });
    for (const [machine, release] of Object.entries(tenders)) {
      await OPS["records.put"](db, { kind: "machine", key: machine, record: { v: 1, machine }, at: T0 });
      if (release !== undefined)
        await publishFacts(db, {
          machine,
          facts: [{ kind: "tender", key: "tender", fact: { release } }],
          ttlSec: 3600,
        });
    }
  } finally {
    await db.end();
  }
}
const allNew = () => hubHolds({ bakery: digest(), pantry: digest() }, { galley: FIRST, scullery: "0.62.1" });

let stores = 0;
/** A fresh bare store holding README, the fleet's ranks and every kind's files (WITHOUT some kinds'). */
function newStore({ without = /** @type {string[]} */ ([]) } = {}) {
  const n = ++stores;
  const remote = join(root, `store-${n}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const clones = join(root, `clones-${n}`);
  const store = storeFor(remote, { env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: clones } });
  const names = Object.entries(FILES).flatMap(([kind, files]) => (without.includes(kind) ? [] : files));
  // The marker's text is one no release reads: a clear never asks what it says.
  const texts = Object.fromEntries(["README.md", "fleet-ranks.json", ...names].map((f) => [f, `${f} {\n`]));
  store.writeFiles(Object.keys(texts), () => texts, "fixture", { log: () => {} });
  const git = (/** @type {string[]} */ args) =>
    execFileSync("git", args, { cwd: remote, encoding: "utf8" }).trim();
  return {
    store,
    remote,
    clones,
    head: () => git(["rev-parse", "main"]),
    commits: () => Number(git(["rev-list", "--count", "main"])),
    names: () => git(["ls-tree", "-r", "--name-only", "main"]).split("\n").sort(),
  };
}

/** clear with the file's hub, its output caught. @param {Record<string, any>} opts */
async function run(opts) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = await clear({
    kind: "marker",
    hub: () => connect(HUB),
    now: NOW,
    first: FIRST,
    out: (l) => void out.push(l),
    err: (l) => void err.push(l),
    .../** @type {any} */ (opts),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("tooOld", () => {
  const rows = (/** @type {Record<string, any>} */ by) =>
    Object.entries(by).map(([key, record]) => ({ key, record }));
  const tender = (/** @type {string} */ machine, /** @type {any} */ release) => ({
    machine,
    kind: "tender",
    fact: { release },
  });
  const of = (
    /** @type {any} */ digests,
    /** @type {any} */ machines = {},
    facts = [tender("galley", FIRST)],
  ) => tooOld({ digests: rows(digests), machines: rows(machines), facts }, FIRST, NOW);

  it("names each project whose pin or whose dispatcher's own release is below the first, or is missing", () => {
    const old = of({
      attic: digest({ release: null }),
      bakery: digest(),
      cellar: digest({ running: OLDER, at: new Date(NOW - 5 * HOUR).toISOString() }),
      dairy: digest({ release: "0.62.0", running: null }),
      orchard: digest({ release: "main" }),
      pantry: digest({ release: `v${OLDER}` }),
    });
    expect(old.map((l) => l.split(" ")[0])).toEqual(["attic", "cellar", "dairy", "orchard", "pantry"]);
    expect(old[1]).toMatch(/runs 0\.60\.2.*5 h old/);
    expect(old[4]).toMatch(/pins v0\.60\.2/);
  });

  it("names a digest that doesn't read: a project whose release can't be told", () => {
    expect(of({ bakery: digest(), pantry: { v: 2, release: FIRST, running: FIRST } })).toEqual([
      expect.stringMatching(/^pantry\.status\.json: version 2/),
    ]);
  });

  const checkout = (/** @type {string} */ machine, /** @type {Record<string, any>} */ fact) => ({
    machine,
    kind: "dispatcher",
    fact: {
      project: "bakery",
      store: true,
      pin: FIRST,
      linked: FIRST,
      worktrees: [],
      up: true,
      release: FIRST,
      ...fact,
    },
  });

  it("names a checkout off the lead on an older release, though the lead's digest and its own tender are new", () => {
    const facts = [
      tender("galley", FIRST),
      tender("scullery", FIRST),
      checkout("galley", {}),
      checkout("larder", { up: false, release: null }),
      checkout("scullery", { release: OLDER }),
      checkout("stable", { pin: OLDER, up: false, release: null }),
      checkout("attic", { release: null }),
      checkout("barn", { store: null }),
      checkout("yard", { project: "alone", store: false, release: OLDER }),
    ];
    const old = of({ bakery: digest() }, {}, facts);
    expect(old.map((l) => l.split(" (")[0])).toEqual(
      ["bakery on attic", "bakery on barn", "bakery on scullery", "bakery on stable", "alone on yard"].sort(),
    );
  });

  it("names a checkout whose commands run an older release: a worktree's pin, or with no pin the machine's link", () => {
    const pins = (/** @type {string | null} */ pin) => [{ name: "ovens", pin }];
    const facts = [
      tender("galley", FIRST),
      checkout("attic", { worktrees: pins(OLDER) }),
      checkout("barn", { pin: null, linked: OLDER }),
      checkout("cellar", { pin: null, linked: null }),
      checkout("dairy", { worktrees: pins(null), linked: OLDER }),
      checkout("galley", { pin: null, worktrees: pins(null) }),
      checkout("larder", { linked: OLDER, worktrees: pins(FIRST) }),
      checkout("stable", { worktrees: null }),
      checkout("yard", { linked: null }),
    ];
    const old = of({ bakery: digest() }, {}, facts);
    expect(old.map((l) => l.split(" (")[0])).toEqual(
      ["attic", "barn", "cellar", "dairy", "larder", "stable"].map((m) => `bakery on ${m}`),
    );
    expect(old[0]).toMatch(/worktree ovens pins 0\.60\.2/);
  });

  it("names a machine whose tender last scanned it long ago: its facts are of then", () => {
    const facts = [
      { ...tender("galley", FIRST), fact: { release: FIRST, scanAgeMs: 4_000 } },
      { ...tender("larder", FIRST), fact: { release: FIRST, scanAgeMs: 40 * 60_000 } },
    ];
    expect(of({ bakery: digest() }, {}, facts)).toEqual([expect.stringMatching(/^larder's.*40 min ago/)]);
  });

  it("names a configured project with a store and no digest", () => {
    const facts = [
      tender("galley", FIRST),
      checkout("galley", {}),
      checkout("galley", { project: "pantry" }),
    ];
    expect(of({ bakery: digest() }, {}, facts)).toEqual([expect.stringMatching(/^pantry \(no digest/)]);
  });

  it("names a machine whose tender is below the first, names no release, or publishes nothing", () => {
    const facts = [tender("galley", FIRST), tender("larder", null), tender("scullery", OLDER)];
    const old = of({ bakery: digest() }, { galley: {}, stable: {} }, facts);
    expect(old.map((l) => l.split("'")[0])).toEqual(["larder", "scullery", "stable"]);
  });
});

describe("clear refuses, removing nothing", () => {
  /** One full store for them all: a refusal leaves it as it was. @type {ReturnType<typeof newStore>} */
  let s;
  beforeAll(() => void (s = newStore()));
  /** A refusal, the store's head where it was: its line. @param {Record<string, any>} opts */
  const refused = async (opts) => {
    const before = s.head();
    const r = await run({ store: s.store, ...opts });
    expect([r.code, r.out]).toEqual([1, ""]);
    expect(s.head()).toBe(before);
    return r.err;
  };

  it("while its first release is still unreleased", async () => {
    await allNew();
    expect(await refused({ first: "unreleased" })).toMatch(/in no release yet/);
    // The code's own: a version only once a ship has stamped it.
    expect(FIRST_HUB_ONLY_RELEASE).toMatch(/^(unreleased|\d+\.\d+\.\d+)$/);
  });

  it("a dead hub, without its password", async () => {
    const err = await refused({ hub: () => connect(DEAD) });
    expect(err).toMatch(/hub is down/);
    expect(err).not.toContain("secret");
  });

  it("a hub below the records migration", async () => {
    const dir = testTempDir("db-clear-old-migrations-");
    for (const f of migrationFiles())
      if (f.n < recordsSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const old = await freshHub(join(root, "old-hub"), undefined, { migrate: false });
    try {
      const db = await connect(old.url);
      try {
        await migrate(db, { dir });
      } finally {
        await db.end();
      }
      expect(await refused({ hub: () => connect(old.url) })).toMatch(/hub is down/);
    } finally {
      await old.drop();
    }
  });

  it.each(Object.keys(CLEAR_KINDS))("%s, with one project's dispatcher on an older release", async (kind) => {
    await hubHolds({ bakery: digest(), pantry: digest({ running: OLDER }) }, { galley: FIRST });
    const err = await refused({ kind });
    expect(err).toMatch(/pantry \(runs 0\.60\.2/);
    expect(err).not.toMatch(/bakery/);
  });

  it("an older tender, a digest that doesn't read, no digest and no machine", async () => {
    await hubHolds({ bakery: digest() }, { galley: FIRST, scullery: OLDER });
    expect(await refused({})).toMatch(/scullery's state tender \(runs 0\.60\.2\)/);
    await hubHolds({ bakery: digest(), pantry: { v: 9 } }, { galley: FIRST });
    expect(await refused({})).toMatch(/pantry\.status\.json: version 9/);
    await hubHolds({}, { galley: FIRST });
    expect(await refused({})).toMatch(/no project's digest/);
    await hubHolds({ bakery: digest() }, {});
    expect(await refused({})).toMatch(/no machine/);
  });

  it("a store whose remote is gone, though its clone holds the file", async () => {
    await allNew();
    const { store, remote } = newStore();
    renameSync(remote, `${remote}-gone`);
    const r = await run({ store });
    expect(r.code).toBe(1);
    expect(r.err).toEqual(lineWith(/\bstore\b.*\breached\b/));
    expect(store.names({ fetch: false })).toContain(MARKER_FILE);
  });
});

describe("clear", () => {
  it("--dry-run lists the files and moves nothing", async () => {
    await allNew();
    const { store, head } = newStore();
    const before = head();
    const r = await run({ store, dryRun: true });
    expect(r.code).toBe(0);
    expect(r.out).toContain(MARKER_FILE);
    expect(r.out).toMatch(/check by hand/);
    expect(head()).toBe(before);
  });

  it("each kind: its files go in one commit and no other; again: nothing to clear; the marker first, which none needs", async () => {
    await allNew();
    const { store, commits, head, names } = newStore();
    const kinds = Object.keys(CLEAR_KINDS);
    expect(kinds).toContain("marker");
    for (const kind of ["marker", ...kinds.filter((k) => k !== "marker")]) {
      const [was, n] = [names(), commits()];
      expect(was, kind).toEqual(expect.arrayContaining(FILES[kind]));
      const r = await run({ store, kind });
      expect([r.code, r.err], kind).toEqual([0, ""]);
      expect(commits(), kind).toBe(n + 1);
      expect(names(), kind).toEqual(was.filter((f) => !FILES[kind].includes(f)));
      const after = head();
      const again = await run({ store, kind });
      expect(again.code, kind).toBe(0);
      expect(again.out, kind).toMatch(/nothing to clear/);
      expect(head(), kind).toBe(after);
    }
  });

  it("removes a file git can't read any more (RISA-1827)", async () => {
    await allNew();
    const { store, names } = newStore();
    const blob = String(
      runGroup("git", ["-C", store.dir, "rev-parse", `refs/remotes/origin/main:${MARKER_FILE}`], {
        encoding: "utf8",
      }).stdout,
    ).trim();
    rmSync(join(store.dir, "objects", blob.slice(0, 2), blob.slice(2)));
    const r = await run({ store });
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(names()).not.toContain(MARKER_FILE);
  });
});

describe("risa db clear", () => {
  it("takes a kind of its own alone, status names each kind's leftovers, and cutover is no verb", async () => {
    await allNew();
    const { head, remote, clones } = newStore({ without: ["answers"] });
    const home = testTempDir("db-clear-cli-home-");
    const dir = join(home, "bakery");
    mkdirSync(dir, { recursive: true });
    const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    const config = join(dir, "risa.json");
    writeFileSync(config, JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }));
    const env = toolChildEnv({
      RISA_CONFIG: config,
      PATH: process.env.PATH ?? "",
      HOME: home,
      ...IDENTITY,
      RISA_MACHINE_CONFIG: "",
      RISA_MACHINE_NAME: "galley",
      RISA_INBOX_STORE: clones,
      RISA_HUB_URL: HUB,
    });
    const db = async (/** @type {string[]} */ ...args) => {
      /** @type {string[]} */
      const out = [];
      /** @type {string[]} */
      const err = [];
      const status = await dbMain(args, {
        env,
        out: (l) => void out.push(l),
        err: (l) => void err.push(l),
        firstHubOnly: FIRST,
      });
      return { status, out, err: err.join("\n") };
    };
    for (const args of [["clear"], ["clear", "asks"], ["cutover", "claims"], ["clear", "claims", "--back"]]) {
      const r = await db(...args);
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.err).toMatch(/usage: risa db/);
    }
    const left = (await db("status")).out.filter((l) => l.startsWith("leftover files:"));
    expect(left).toEqual([
      lineWith(/\bclaims 1\b/, "risa db clear claims"),
      lineWith(/\bmessages 2\b/, "risa db clear messages"),
      lineWith(/\bdigests 2\b/, "risa db clear digests"),
      lineWith(/\bmachines 1\b/, "risa db clear machines"),
      lineWith(/\bmarker 1\b/, "risa db clear marker"),
    ]);
    // A clear through the verb: the store's claims file goes, the hub's claims stay.
    const claim = {
      project: "bakery",
      topic: "ovens",
      machine: "galley",
      account: null,
      at: T0,
      renewedAt: T0,
    };
    await setClaims(HUB, [{ ...claim, state: "running" }]);
    const cleared = await db("clear", "claims");
    expect([cleared.status, cleared.err]).toEqual([0, ""]);
    expect((await db("status")).out.join("\n")).not.toContain("db clear claims");
    const hub = await connect(HUB);
    try {
      expect((await OPS["claims.list"](hub, {})).claims.map((c) => c.topic)).toEqual(["ovens"]);
    } finally {
      await hub.end();
    }
    // The verb end to end, through its entry point: the one child. Unreleased here, so it refuses.
    if (FIRST_HUB_ONLY_RELEASE !== "unreleased") return;
    const before = head();
    const r = runGroup(process.execPath, [DB_CLI, "clear", "marker"], { encoding: "utf8", env, limit: 60 });
    expect(r.status).toBe(1);
    expect(String(r.stderr)).toMatch(/refused, nothing cleared/);
    expect(head()).toBe(before);
  });
});
