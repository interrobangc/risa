// The frozen files' check (fleet-backlog slice 6): a fictional moved project (its store
// holds the switch file, written here with the two files' hashes as the move writes it) on
// a hub of its own for each test (freshHub: a database on the test Postgres), seeded with the
// backlog. Another clone of the store stands in for an older release that still writes the
// frozen backlog file.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../../loops/test-support/config-fixture.mjs";
import { connect } from "../../loops/store/hub-db.ts";
import { OPS } from "../../loops/store/hub-ops.ts";
import { hubCall } from "../../loops/store/hub.ts";
import { MAX_TEXT } from "../../loops/messaging/messages.ts";
import { freshHub } from "../../loops/test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../../loops/test-support/test-temp.mjs";
import { inProcHub } from "../test-hub-inproc.mjs";
import { frozenDrift, hashOf } from "./frozen.ts";
import { ON_HUB } from "./store-home.ts";
import { toRows } from "./rows.ts";
import * as fmt from "../items.ts";
import { BRANCH, TRACKING } from "../../loops/store/private-store-read.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import { scaledWait } from "../../loops/test-support/test-limits.mjs";
import { FORM } from "../test-form.mjs";

const BACKLOG = new URL("../../loops/commands/backlog-front.ts", import.meta.url).pathname;
const DEAD_HUB = "postgres://fleet:none@127.0.0.1:9/fleet";
const SEED = `# Backlog

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`garden\` | — | — | \`beds/\` | the garden beds |

## Items

### B-1 · bug · Gate creaks in the wind

- status: triaged
- prd: garden
- owner:
- commit:
`;
const T0 = Date.parse("2026-11-20T10:00:00Z") / 1000;
const LINE =
  /^backlog: the frozen git copy changed after the move \(an older release wrote it\); see .* doctor$/m;

/** @param {string} cwd @param {string[]} args */
function git(cwd, ...args) {
  const r = runGroup("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
}

/** @type {string} */ let root;
/** @type {string} this test's hub */ let hubUrl;
/** @type {() => Promise<void>} */ let dropHub;
/** @type {string} */ let texts;
/** @type {{ base: string, dir: string, remote: string, config: string, clones: string, box: string, clock: string }} */
let side;

function envOf(/** @type {Record<string, string>} */ over = {}) {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
    BACKLOG_BY: "keeper",
    BACKLOG_PICKUP: "off",
    RISA_INBOX_STORE_BACKOFF_MS: "0",
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_MACHINE_NAME: "shed-mac",
    RISA_CONFIG: side.config,
    RISA_INBOX_STORE: side.clones,
    RISA_MESSAGES_DIR: side.box,
    RISA_CLOCK_FILE: side.clock,
    RISA_HUB_URL: hubUrl,
    // A send's outbox and machine key are the test's, never ~/.risa.
    HOME: join(root, "home"),
    RISA_MACHINE_KEY: join(root, "shed-mac.key"),
    ...over,
  };
}

// Node's own require: the runner must load the command outside Vitest's module runner.
/** @type {typeof import("../test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../test-backlog-inproc.mjs");
/** `backlog …` in the project's checkout, in this process. */
const backlog = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) =>
  runInProc(BACKLOG, args, { cwd: side.dir, env: envOf(env) });

/** The messages to sample on the hub its pickup hasn't taken: every send goes through the hub. */
const told = () =>
  hubCall("messages.untaken", { project: "sample" }, { env: { ...process.env, RISA_HUB_URL: hubUrl } })
    .records;

/** The store as another machine's clone sees it (an older release's writes come from here). */
const elsewhere = () => storeFor(side.remote, { env: { RISA_INBOX_STORE: join(side.base, "other-clones") } });
/** This checkout's clone of the store. */
const ours = () => storeFor(side.remote, { env: { RISA_INBOX_STORE: side.clones } });
const config = () => JSON.parse(readFileSync(side.config, "utf8"));
const drift = () => frozenDrift(config(), { env: { RISA_INBOX_STORE: side.clones } });
/** The switch file as the move writes it, over the store's files as they are now. */
const freeze = () =>
  elsewhere().writeFiles(
    ["sample/backlog.md", "sample/backlog-archive.md", `sample/${ON_HUB}`],
    (t) => ({
      [`sample/${ON_HUB}`]: `${JSON.stringify({
        v: 1,
        project: "sample",
        at: "2026-11-20T10:00:00Z",
        backlog: hashOf(t["sample/backlog.md"]),
        archive: hashOf(t["sample/backlog-archive.md"]),
      })}\n`,
    }),
    "backlog: on the hub",
    { log: () => {} },
  );
/** A write to the frozen backlog file, as an older release makes one; its commit. */
const olderWrite = (/** @type {string} */ line) =>
  /** @type {string} */ (
    elsewhere().write("sample/backlog.md", (t) => `${t}\n<!-- ${line} -->\n`, `backlog: ${line}`, {
      log: () => {},
    })
  );

/**
 * N writes to the frozen backlog file, as an older release makes them, put into the store at once;
 * their commits, oldest first.
 * @param {number} n
 */
function olderWrites(n) {
  let text = git(side.remote, "show", `${BRANCH}:sample/backlog.md`);
  let stream = "";
  for (let i = 1; i <= n; i++) {
    const line = `an older release's write number ${i}`;
    text += `\n<!-- ${line} -->\n`;
    const data = (/** @type {string} */ s) => `data ${Buffer.byteLength(s)}\n${s}\n`;
    stream += `commit refs/heads/${BRANCH}\ncommitter T <t@example.com> ${T0 + i} +0000\n${data(`backlog: ${line}`)}`;
    if (i === 1) stream += `from refs/heads/${BRANCH}^0\n`;
    stream += `M 100644 inline sample/backlog.md\n${data(text)}\n`;
  }
  const r = runGroup("git", ["-C", side.remote, "fast-import", "--quiet"], {
    input: stream,
    encoding: "utf8",
  });
  expect(r.status, String(r.stderr)).toBe(0);
  return git(side.remote, "rev-list", "--reverse", `-${n}`, BRANCH).split("\n");
}

/** @type {() => void} */ let ownHub;
beforeAll(() => {
  ownHub = inProcHub();
  root = realpathSync(tempDir("backlog-frozen-"));
  texts = fmt.render(FORM, fmt.parse(FORM, SEED));
});
afterAll(() => {
  ownHub?.();
  removeTemp(root);
});

beforeEach(async () => {
  const base = join(root, `t-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(base);
  ({ url: hubUrl, drop: dropHub } = await freshHub(join(base, "hub")));
  const db = await connect(hubUrl);
  try {
    await OPS["backlog.import"](db, {
      project: "sample",
      ...toRows(FORM, { backlog: texts, archive: null }),
    });
    await OPS["backlog.confirm"](db, { project: "sample" });
  } finally {
    await db.end();
  }
  // A fresh outbox: it keeps a synced entry until taken, and would sync it to the fresh hub.
  rmSync(join(root, "home"), { recursive: true, force: true });
  const remote = join(base, "store.git");
  git(base, "init", "-q", "--bare", remote);
  const dir = join(base, "sample");
  git(base, "init", "-q", "-b", "dev", dir);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const cfg = join(dir, "risa.json");
  writeFileSync(
    cfg,
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, planning: true } }, null, 2),
  );
  writeFileSync(join(dir, ".gitignore"), ".loops/\n");
  // A backlog session record: the project's own messages go to its own mailbox.
  mkdirSync(join(dir, ".loops", ".sessions"), { recursive: true });
  writeFileSync(
    join(dir, ".loops", ".sessions", "backlog.json"),
    JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
  );
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  side = {
    base,
    dir,
    remote,
    config: cfg,
    clones: join(base, "clones"),
    box: join(base, "box"),
    clock: join(base, "clock"),
  };
  writeFileSync(side.clock, String(T0));
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: dir, work: true }] }));
  elsewhere().writeFiles(["sample/backlog.md"], () => ({ "sample/backlog.md": texts }), "seed", {
    log: () => {},
  });
});

afterEach(() => dropHub());

describe("a moved project's frozen files", () => {
  beforeEach(() => {
    freeze();
    expect(ours().read(`sample/${ON_HUB}`)).not.toBeNull();
  });

  it(
    "an older release's writes are named, told once per hash, listed by doctor, and quiet after a re-freeze",
    async () => {
      const before = await backlog(["prd", "list", "--fetch", "--json"]);
      expect(before.status, before.err).toBe(0);
      const first = olderWrite("filed by an older release");
      // A command that doesn't fetch makes no check, and no fetch.
      const tip = git(ours().dir, "rev-parse", TRACKING);
      const listed = await backlog(["list"]);
      expect(listed.status, listed.err).toBe(0);
      expect(listed.err).not.toMatch(LINE);
      expect(git(ours().dir, "rev-parse", TRACKING)).toBe(tip);
      expect(told()).toEqual([]);

      const r = await backlog(["prd", "list", "--fetch", "--json"]);
      expect(r.status, r.err).toBe(0);
      expect(r.err).toMatch(LINE);
      expect(r.out).toBe(before.out);
      expect(drift()?.commits.map((c) => c.sha)).toEqual([first]);
      let said = told();
      expect(said).toHaveLength(1);
      expect(said[0].text).toContain(first.slice(0, 7));
      // The next fetching commands: the line again, nobody told again.
      expect((await backlog(["prd", "list", "--fetch", "--json"])).err).toMatch(LINE);
      expect((await backlog(["ingest"])).err).toMatch(LINE);
      const doc = await backlog(["doctor"]);
      expect(doc.status).toBe(1);
      expect(doc.out).toMatch(new RegExp(`^${first.slice(0, 7)} .*filed by an older release`, "m"));
      expect(told()).toHaveLength(1);

      // A second write: a new hash, one more message, naming both commits.
      const second = olderWrite("and again");
      expect((await backlog(["prd", "list", "--fetch", "--json"])).err).toMatch(LINE);
      said = told();
      expect(said).toHaveLength(2);
      expect(said[1].text).toContain(second.slice(0, 7));
      expect((await backlog(["doctor"])).out).toMatch(new RegExp(`^${second.slice(0, 7)} `, "m"));

      // The re-freeze records the new hashes: quiet again.
      freeze();
      const after = await backlog(["prd", "list", "--fetch", "--json"]);
      expect(after.err).not.toMatch(LINE);
      expect(drift()).toBeNull();
      const clean = await backlog(["doctor"]);
      expect({ out: clean.out, line: LINE.test(clean.err) }).toEqual({ out: "backlog ok", line: false });
      expect(told()).toHaveLength(2);
    },
    scaledWait(180_000),
  );
});

describe("a drift of many commits", () => {
  it(
    "is told in a message under MAX_TEXT naming the count and the doctor, which lists them all (RISA-1919)",
    async () => {
      freeze();
      expect(ours().read(`sample/${ON_HUB}`)).not.toBeNull();
      const shas = olderWrites(40);
      const r = await backlog(["prd", "list", "--fetch", "--json"]);
      expect(r.status, r.err).toBe(0);
      const [one, ...more] = told();
      expect(more).toEqual([]);
      expect(one.text.length).toBeLessThan(MAX_TEXT);
      expect(one.text).toMatch(/40 store commits .*; see .*backlog doctor/);
      const doc = await backlog(["doctor"]);
      for (const sha of shas) expect(doc.out).toMatch(new RegExp(`^${sha.slice(0, 7)} `, "m"));
    },
    scaledWait(180_000),
  );
});

describe("a project with no switch file", () => {
  it(
    "makes no check; a write from a clone that hasn't fetched a later switch queues with the hub down (RISA-1900)",
    async () => {
      expect(ours().read("sample/backlog.md")).toBe(texts);
      olderWrite("a git-form write");
      const r = await backlog(["prd", "list", "--fetch", "--json"]);
      expect(r.status, r.err).toBe(0);
      expect(r.err).not.toMatch(LINE);
      expect(drift()).toBeNull();
      expect(told()).toEqual([]);

      // The project moves elsewhere; this clone hasn't fetched the switch.
      freeze();
      expect(ours().read(`sample/${ON_HUB}`, { fetch: false })).toBeNull();
      const add = await backlog(["add", "feature", "Trellis for the beans", "--prd", "garden"], {
        RISA_HUB_URL: DEAD_HUB,
      });
      expect({ status: add.status, out: add.out }, add.err).toEqual({
        status: 0,
        out: expect.stringMatching(/^queued f1: add feature Trellis for the beans --prd garden \(/),
      });
      // Past the quiet period after the hub was found down, the next command files it.
      writeFileSync(side.clock, String(T0 + 60));
      const list = await backlog(["list"]);
      expect(list.status, list.err).toBe(0);
      expect(list.err).toMatch(/filed 1 queued \(f1 as B-2\)/);
      const items = hubCall(
        "backlog.read",
        { project: "sample", archived: true },
        { env: { ...process.env, RISA_HUB_URL: hubUrl } },
      ).items;
      expect(items.map((/** @type {any} */ x) => x.id)).toEqual(["B-1", "B-2"]);
    },
    scaledWait(180_000),
  );
});
