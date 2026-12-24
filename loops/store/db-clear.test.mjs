// `risa db clear <kind>` (loops/store/db-cutover.ts clear, and its verb in db-cli.ts;
// fleet-state-3-5, RISA-1407): a temp bare repo standing in for the inbox store, a hub
// shared by the tests (freshHub: a test Postgres database, else a `pglite:` folder; each test
// resets the rows it reads), and a hub that doesn't answer. The `db` verbs and `fleet claims`
// run in process, but for one `risa db clear claims` child (RISA-3640). All projects,
// machines and messages are fictional.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "./private-store-write.ts";
import { FIRST_RECORDS_RELEASE, clear, cutover } from "./db-cutover.ts";
import { CLAIMS_FILE, parseClaims, renderClaims } from "../scheduling/claim-rules.ts";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "./hub-db.ts";
import { OPS, recordsSchema } from "./hub-ops.ts";
import { MARKER_FILE, markerText, parseMarker } from "./live-backend.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { VERBS as FLEET_VERBS } from "../commands/fleet-front.ts";
import { dbMain } from "./db-cli.ts";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const DB_CLI = fileURLToPath(new URL("./db-cli.ts", import.meta.url));
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T0 = "2026-11-30T09:00:00.000Z";
const NOW = Date.parse(T0);
const DAY = 24 * 3600_000;
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const quiet = { log: () => {} };
const json = (/** @type {unknown} */ v) => `${JSON.stringify(v, null, 2)}\n`;
const claim = (/** @type {string} */ topic, /** @type {string} */ machine) => ({
  project: "bakery",
  topic,
  machine,
  account: "crew",
  at: T0,
  renewedAt: T0,
  state: "running",
});
const TWO = { v: 1, claims: [claim("oven-timer", "galley"), claim("proofer", "pantry")] };
const digest = (/** @type {string | null} */ release, at = T0) => ({ v: 1, release, at, rows: [] });
const message = (/** @type {string} */ to, /** @type {number} */ n) => ({
  id: `galley-${NOW + n * 60_000}-abc${n}00`,
  from: { project: "cellar", machine: "galley", session: null },
  to,
  text: `the proofing drawer is free (${n})`,
  sentAt: new Date(NOW + n * 60_000).toISOString(),
});
const answers = (/** @type {string} */ id) => ({
  v: 1,
  seq: 1,
  answers: [
    {
      n: 1,
      id,
      kind: "answer",
      reply: "yes",
      by: { machine: "galley", project: "cellar", session: null },
      at: T0,
      applied: null,
    },
  ],
});

/** Every kind's files in the full fixture. */
const FILES = {
  claims: [CLAIMS_FILE],
  messages: ["bakery.messages.json", "pantry.messages.json"],
  digests: ["bakery.status.json", "pantry.status.json"],
  machines: ["galley.machine.json", "scullery.machine.json"],
  answers: ["bakery.answers.json", "pantry.answers.json"],
};

const root = realpathSync(tempDir("db-clear-"));
let stores = 0;
/** @type {string} */
let HUB;
let dropHub = async () => {};

beforeAll(async () => {
  ({ url: HUB, drop: dropHub } = await freshHub(join(root, "hub")));
});
afterAll(async () => {
  await dropHub();
  removeTemp(root);
});

/** The hub's db for one step. @template T @param {(db: any) => Promise<T>} fn */
async function onHub(fn) {
  const db = await connect(HUB);
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}
const resetHub = () =>
  onHub(async (db) => {
    await db.query("delete from messages");
    await OPS["claims.import"](db, { v: 1, claims: [] });
  });

/**
 * A fresh bare store: README, the marker listing KINDS (none: no marker), and every kind's
 * files (both projects on the records release), with MORE. The store, its head, its commit
 * count, its remote and its clones' folder.
 * @param {string[] | null} kinds @param {Record<string, string>} [more]
 */
function storeWith(kinds, more = {}) {
  const n = ++stores;
  const remote = join(root, `store-${n}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const clones = join(root, `clones-${n}`);
  const store = storeFor(remote, { env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: clones } });
  /** @type {Record<string, string>} */
  const files = {
    "README.md": "fleet store\n",
    ...(kinds ? { [MARKER_FILE]: markerText(kinds) } : {}),
    [CLAIMS_FILE]: renderClaims(TWO),
    "bakery.messages.json": json([message("bakery", 1)]),
    "pantry.messages.json": json([message("pantry", 2)]),
    "bakery.status.json": json(digest(FIRST_RECORDS_RELEASE)),
    "pantry.status.json": json(digest(FIRST_RECORDS_RELEASE)),
    "galley.machine.json": json({ v: 1, machine: "galley", at: T0, lanes: 2 }),
    "scullery.machine.json": json({ v: 1, machine: "scullery", at: T0, lanes: 2 }),
    "bakery.answers.json": json(answers("a7")),
    "pantry.answers.json": json(answers("a2")),
    ...more,
  };
  store.writeFiles(Object.keys(files), () => files, "fixture", quiet);
  const git = (/** @type {string[]} */ args) =>
    execFileSync("git", args, { cwd: remote, encoding: "utf8" }).trim();
  return {
    store,
    remote,
    clones,
    head: () => git(["rev-parse", "main"]),
    commits: () => Number(git(["rev-list", "--count", "main"])),
  };
}

/** Every file's text at the store's tip. @param {any} store */
const snapshot = (store) =>
  Object.fromEntries(store.names().map((/** @type {string} */ f) => [f, store.read(f, { fetch: false })]));

/**
 * A stand-in for the release that first reads messages on the hub: FIRST_MESSAGES_RELEASE stays
 * `unreleased` until a ship stamps it (RISA-2537), so a clear of messages passes this as `first`.
 */
const MESSAGES_FIRST = "0.6.1";

/** clear with the shared hub, its output caught. @param {Record<string, any>} opts */
async function run(opts) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = await clear({
    kind: "claims",
    hub: () => connect(HUB),
    now: NOW,
    records: { env: { HOME: testTempDir("db-clear-home-") }, log: () => {} },
    first: opts.kind === "messages" ? MESSAGES_FIRST : undefined,
    out: (l) => void out.push(l),
    err: (l) => void err.push(l),
    ...opts,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("clear refuses, removing nothing", () => {
  it("messages while its first release is still unreleased: no release reads it yet (RISA-2537)", async () => {
    const { store, head } = storeWith(["claims", "messages"]);
    const before = head();
    const r = await run({ store, kind: "messages", first: "unreleased" });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(
      /messages on the hub is not in a release yet \(its first release is "unreleased"\)/,
    );
    expect(head()).toBe(before);
  });

  it("a kind the marker doesn't list, and a store with no marker", async () => {
    for (const kinds of [["messages"], null]) {
      const { store, head } = storeWith(kinds);
      const before = head();
      const r = await run({ store });
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/claims is not on the hub/);
      expect(head()).toBe(before);
    }
  });

  it("a dead hub, without its password", async () => {
    const { store, head } = storeWith(["claims"]);
    const before = head();
    const r = await run({ store, hub: () => connect(DEAD) });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the hub is down or too old/);
    expect(r.err).not.toContain("secret");
    expect(head()).toBe(before);
  });

  it("a project below the kind's first release or with none, named with its release and its digest's age", async () => {
    const { store, head } = storeWith(["claims"], {
      "pantry.status.json": json(digest("0.5.9", new Date(NOW - 3 * DAY).toISOString())),
      "bakery.status.json": json(digest(null, new Date(NOW - 5 * 3600_000).toISOString())),
    });
    const before = head();
    const r = await run({ store });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/pantry \(pins 0\.5\.9, its digest 3 d old\)/);
    expect(r.err).toMatch(/bakery \(no release in its digest, its digest 5 h old\)/);
    expect(head()).toBe(before);
  });

  it("a store whose remote is gone, though its clone's marker lists the kind", async () => {
    const { store, remote } = storeWith(["claims"]);
    renameSync(remote, `${remote}-gone`);
    const r = await run({ store });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the store can't be reached/);
    expect(store.names({ fetch: false })).toContain(CLAIMS_FILE);
  });

  it("digests on a hub below the records migration (HubOld)", async () => {
    const dir = testTempDir("db-clear-old-migrations-");
    for (const f of migrationFiles())
      if (f.n < recordsSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const old = `pglite:${testTempDir("db-clear-old-hub-")}`;
    const db = await connect(old);
    try {
      await migrate(db, { dir });
    } finally {
      await db.end();
    }
    const { store, head } = storeWith(["claims", "digests"]);
    const before = head();
    const r = await run({ store, kind: "digests", hub: () => connect(old), digests: {} });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the hub is down or too old.*schema/);
    expect(head()).toBe(before);
  });

  it("a marker that stops listing the kind before the write", async () => {
    const { store, head } = storeWith(["claims"]);
    const before = head();
    const unlisting = {
      ...store,
      writeFiles: (/** @type {string[]} */ files, /** @type {Function} */ edit, /** @type {string} */ msg) =>
        store.writeFiles(
          files,
          (/** @type {Record<string, string | null>} */ texts) =>
            edit({ ...texts, [MARKER_FILE]: markerText([]) }),
          msg,
          quiet,
        ),
    };
    const r = await run({ store: unlisting });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/stopped listing claims/);
    expect(head()).toBe(before);
  });
});

describe("clear", () => {
  it("a forward cutover's done line names the clear", async () => {
    await resetHub();
    const { store } = storeWith(null);
    /** @type {string[]} */
    const out = [];
    const code = await cutover({
      store,
      kind: "claims",
      hub: () => connect(HUB),
      machine: "galley",
      now: NOW,
      records: { env: { HOME: testTempDir("db-clear-home-") }, log: () => {} },
      out: (l) => void out.push(l),
      err: () => {},
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toMatch(
      /fleet-claims\.json stays as it was \(risa db clear claims removes them\)/,
    );
  });

  it("--dry-run lists the files and moves nothing", async () => {
    const { store, head } = storeWith(["claims"]);
    const before = head();
    const r = await run({ store, dryRun: true });
    expect(r.code).toBe(0);
    expect(r.out).toContain(CLAIMS_FILE);
    expect(head()).toBe(before);
  });

  it("claims: the claims file goes in one commit, the rest as it was; again: nothing to clear", async () => {
    const { store, head, commits } = storeWith(["claims"]);
    const was = snapshot(store);
    const n = commits();
    const r = await run({ store });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(commits()).toBe(n + 1);
    const { [CLAIMS_FILE]: gone, ...rest } = was;
    expect(gone).not.toBeNull();
    expect(snapshot(store)).toEqual(rest);

    const after = head();
    const again = await run({ store });
    expect(again.code).toBe(0);
    expect(again.out).toMatch(/nothing to clear/);
    expect(head()).toBe(after);
  });

  it("digests with rows on the hub: every status file goes and no other", async () => {
    const { store } = storeWith(["claims", "digests"]);
    const was = snapshot(store);
    const rows = [
      { key: "bakery", record: digest(FIRST_RECORDS_RELEASE) },
      { key: "pantry", record: digest(FIRST_RECORDS_RELEASE) },
    ];
    /** @type {string[]} */
    const asked = [];
    const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
      asked.push(`${op} ${args?.kind}`);
      return rows;
    };
    const r = await run({
      store,
      kind: "digests",
      records: { hub, env: { HOME: testTempDir("db-clear-home-") }, log: () => {} },
    });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(asked).toEqual(["records.list digest"]);
    const rest = Object.fromEntries(Object.entries(was).filter(([f]) => !FILES.digests.includes(f)));
    expect(snapshot(store)).toEqual(rest);
  });

  it.each(["machines", "messages", "answers"])(
    "%s: its files go in one commit and no other",
    async (kind) => {
      const { store, commits } = storeWith(["claims", kind]);
      const was = snapshot(store);
      const n = commits();
      const r = await run({ store, kind });
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(commits()).toBe(n + 1);
      const files = /** @type {Record<string, string[]>} */ (FILES)[kind];
      const rest = Object.fromEntries(Object.entries(was).filter(([f]) => !files.includes(f)));
      expect(snapshot(store)).toEqual(rest);
    },
  );

  it("after a clear of claims, cutover claims --back writes the claims file from the hub's rows", async () => {
    await resetHub();
    await onHub((db) => OPS["claims.import"](db, TWO));
    const { store } = storeWith(["claims"]);
    expect((await run({ store })).code).toBe(0);
    expect(store.read(CLAIMS_FILE)).toBeNull();
    const code = await cutover({
      store,
      kind: "claims",
      back: true,
      hub: () => connect(HUB),
      machine: "galley",
      now: NOW,
      records: { env: { HOME: testTempDir("db-clear-home-") }, log: () => {} },
      out: () => {},
      err: () => {},
    });
    expect(code).toBe(0);
    expect(parseClaims(store.read(CLAIMS_FILE)).claims.map((c) => c.topic)).toEqual([
      "oven-timer",
      "proofer",
    ]);
  });

  it("cutover messages, forward or --back, is an unknown kind naming the kinds left, changing nothing", async () => {
    const { store, head } = storeWith(["claims", "messages"]);
    const before = head();
    for (const back of [false, true]) {
      /** @type {string[]} */
      const err = [];
      const code = await cutover({
        store,
        kind: "messages",
        back,
        hub: () => connect(HUB),
        machine: "galley",
        now: NOW,
        records: { env: { HOME: testTempDir("db-clear-home-") }, log: () => {} },
        out: () => {},
        err: (l) => void err.push(l),
      });
      expect(code).toBe(2);
      expect(err.join("\n")).toMatch(/no kind "messages" \(claims, digests, machines, answers\)/);
    }
    expect(head()).toBe(before);
  });
});

describe("risa db clear", () => {
  it("the verb, the status line, and risa fleet claims the same before and after", async () => {
    await resetHub();
    await onHub((db) => OPS["claims.import"](db, TWO));
    const { store, remote, clones } = storeWith(["claims"]);
    const home = testTempDir("db-clear-cli-home-");
    const dir = join(home, "bakery");
    mkdirSync(dir, { recursive: true });
    const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }),
    );
    const env = toolChildEnv({
      RISA_CONFIG: join(dir, "risa.json"),
      PATH: process.env.PATH ?? "",
      HOME: home,
      ...IDENTITY,
      RISA_MACHINE_CONFIG: "",
      RISA_MACHINE_NAME: "galley",
      RISA_INBOX_STORE: clones,
      RISA_HUB_URL: HUB,
    });
    // The verb end to end, through its entry point: the one child.
    const child = (/** @type {string[]} */ args) => {
      const r = runGroup(process.execPath, [DB_CLI, ...args], { encoding: "utf8", env, limit: 60 });
      return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
    };
    const db = async (/** @type {string[]} */ args) => {
      /** @type {string[]} */
      const out = [];
      /** @type {string[]} */
      const err = [];
      const status = await dbMain(args, {
        env,
        out: (l) => void out.push(`${l}\n`),
        err: (l) => void err.push(`${l}\n`),
      });
      return { status, out: out.join(""), err: err.join("") };
    };
    // `risa fleet claims` in process: its verb prints with console.log.
    const claims = () => {
      /** @type {string[]} */
      const out = [];
      const log = console.log;
      console.log = (/** @type {unknown[]} */ ...a) => void out.push(`${a.join(" ")}\n`);
      try {
        FLEET_VERBS.claims({ main: dir, args: [], env });
      } finally {
        console.log = log;
      }
      return out.join("");
    };

    for (const args of [["clear"], ["clear", "asks"], ["cutover", "messages"]]) {
      const r = await db(args);
      expect(r.status).toBe(2);
      expect(r.err).toMatch(/usage: risa db/);
    }
    expect((await db(["cutover", "messages"])).err).toMatch(/claims, digests, machines, answers/);
    expect((await db(["status"])).out).toContain("leftover files: claims 1 (risa db clear claims)\n");
    const before = claims();
    expect(before).toMatch(/oven-timer/);

    const r = child(["clear", "claims"]);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(store.read(CLAIMS_FILE)).toBeNull();
    expect(parseMarker(store.read(MARKER_FILE)).kinds).toEqual(["claims"]);
    expect((await db(["status"])).out).not.toContain("leftover files:");
    expect(claims()).toBe(before);
  });
});
