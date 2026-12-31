// `state-tender.ts ranked` as its process (state-tender-try.ts): what a tender of this release would rank, on a
// fictional machine whose project keeps its backlog in a git store, with nothing written on it or on the hub.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { cloneName } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { SECTION, toRows } from "../test-support/backlog-text.ts";
import { ageClone, makeRemote } from "../test-support/private-store-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const FRONT = join(import.meta.dirname, "state-tender.ts");
/** `ranked` itself on a hub in a folder, which the command refuses: opened read-only here. For a run with no test Postgres. */
const ON_FOLDER = `
  const { scanners } = await import(${JSON.stringify(FRONT)});
  const { tryArgs, tryRanked } = await import(${JSON.stringify(join(import.meta.dirname, "state-tender-try.ts"))});
  const { connect } = await import(${JSON.stringify(join(import.meta.dirname, "../store/hub-db.ts"))});
  const open = async (url) => {
    const db = await connect(url);
    await db.query("set default_transaction_read_only = on");
    return db;
  };
  process.exitCode = await tryRanked(scanners({ keep: false }), { ...tryArgs(process.argv.slice(1)), open });
`;
const NAMES = ["bakery", "cellar", "attic", "dairy"];
const TEXT = "Rye or spelt for the feast?";
const IDENTITY = Object.fromEntries(
  ["AUTHOR", "COMMITTER"].flatMap((r) => [
    [`GIT_${r}_NAME`, "T"],
    [`GIT_${r}_EMAIL`, "t@example.com"],
  ]),
);

/** Every file under DIR with its text. @returns {Record<string, string>} */
const filesIn = (/** @type {string} */ dir) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .sort()
      .map((f) => [f, readFileSync(f, "latin1")]),
  );

/** The machine: the bakery and the cellar with a question open and its asker ended, the attic with none, all their backlogs in one store, the dairy with a question open and its backlog moved to the hub, and a session of the bakery whose transcript ends on a refused login, and one long ended. CALLS: a file outside ROOT, each of the claude stub's calls a line. */
async function world() {
  const root = testTempDir("tender-try-");
  const home = join(root, "home");
  const put = (/** @type {string} */ file, /** @type {unknown} */ v, mode = 0o644) => {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, typeof v === "string" ? v : JSON.stringify(v), { mode });
  };
  const remote = join(root, "store.git");
  makeRemote(remote);
  const clones = join(root, "clones");
  Object.assign(process.env, IDENTITY);
  onTestFinished(() => Object.keys(IDENTITY).forEach((k) => delete process.env[k]));
  const topics = [
    `${SECTION}\n`,
    "| PRD | Flags | After | Hot files | Doc and notes |",
    "| --- | ----- | ----- | --------- | ------------- |",
    "| `oven` | — | — | — | — |",
    "| `bread` | — | `oven` | — | — |",
    "\n## Items\n",
  ].join("\n");
  const store = storeFor(remote, { env: { RISA_INBOX_STORE: clones } });
  const files = Object.fromEntries(NAMES.map((name) => [`${name}/backlog.md`, topics]));
  files["dairy/backlog-on-hub.json"] = "{}";
  store.writeFiles(Object.keys(files), () => files, "seed", { log: () => {} });
  store.renew();

  const hubDir = testTempDir("tender-try-hub-");
  const { url, drop } = await freshHub(hubDir);
  const db = await connect(url);
  onTestFinished(drop);
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  const repos = NAMES.map((name) => join(home, name));
  for (const [i, name] of NAMES.entries()) {
    put(join(repos[i], "risa.json"), {
      ...sample,
      name,
      inbox: { repo: remote, planning: true },
      backlog: { ...sample.backlog, prdsHeading: SECTION },
    });
    put(join(repos[i], ".loops/.asks/.on-hub"), "");
  }
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  const dir = join(home, ".claude");
  for (const [i, project] of NAMES.entries()) {
    if (project === "attic") continue;
    await OPS["asks.create"](db, {
      project,
      machine: "galley",
      ask: {
        kind: "question",
        session: "plan-oven",
        topic: "oven",
        text: TEXT,
        options: [],
        blocks: "soon",
        push: "go-between",
        verdict: "now",
        askedAt: new Date(Date.now() - 3_600_000).toISOString(),
      },
    });
    // A background session whose process is gone: only the account's own listing says so.
    put(join(repos[i], ".loops/.sessions/plan-oven.json"), {
      pid: 999_999,
      kind: "plan",
      started: "2026-12-20T07:00:00.000Z",
      headless: true,
      bgId: "b1a2c3d4",
      configDir: dir,
    });
  }
  await OPS["backlog.import"](db, {
    project: "dairy",
    ...toRows({ backlog: topics, archive: null }),
  });
  await OPS["backlog.confirm"](db, { project: "dairy" });
  await OPS["records.put"](db, { kind: "digest", key: "bakery", record: { machine: "galley" } });

  const conversation = "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18";
  const transcript = join(dir, "projects", repos[0].replace(/[^A-Za-z0-9]/g, "-"), `${conversation}.jsonl`);
  put(
    transcript,
    `${JSON.stringify({
      type: "assistant",
      isApiErrorMessage: true,
      error: "authentication_failed",
      timestamp: new Date().toISOString(),
      message: { role: "assistant", content: [{ type: "text", text: "Please run /login" }] },
    })}\n`,
  );
  put(join(repos[0], ".loops/.sessions/prd-oven.json"), {
    pid: process.pid,
    kind: "prd",
    started,
    dir: repos[0],
    configDir: dir,
  });
  put(join(repos[0], ".loops/.heartbeat/prd-oven/session.json"), { pid: process.pid, transcript });
  const ended = join(repos[0], ".loops/.sessions/prd-yeast.json");
  put(ended, { pid: 999_998, kind: "prd", started, ended: started });
  utimesSync(ended, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  const calls = join(testTempDir("tender-try-calls-"), "calls");
  put(
    join(root, "claude-stub"),
    `#!/bin/sh\necho "$1" >> "${calls}"\n[ "$1" = agents ] && echo "[]" || exit 1\n`,
    0o755,
  );
  put(join(home, "machine.json"), {
    repos: repos.map((path) => ({ path })),
    accounts: [
      { name: "pastry", dir: "~/.claude" },
      { name: "larder", dir: "~/.claude-larder" },
    ],
  });
  const env = childEnv({
    HOME: home,
    RISA_INBOX_STORE: clones,
    RISA_MACHINE_CONFIG: join(home, "machine.json"),
    RISA_MACHINE_NAME: "galley",
    RISA_CLAUDE_BIN: join(root, "claude-stub"),
    RISA_HUB_URL: url,
    // On, as on a real machine: the tender would note the refused login.
    RISA_LOGIN_CHECK: "",
  });
  // A folder's database is one process's at a time.
  await db.end();
  const run = process.env.RISA_TEST_PG_URL
    ? [FRONT, "ranked"]
    : ["--input-type=module", "-e", ON_FOLDER, "--"];
  const ranked = (/** @type {string[]} */ ...args) =>
    runGroup(process.execPath, [...run, ...args], { env, encoding: "utf8", limit: 60 });
  return { root, url, ranked, calls, clone: join(clones, cloneName(remote)), repos };
}

/** The rounds R printed, exit 0 and nothing on stderr. */
const roundsOf = (/** @type {{ stdout: unknown, stderr: unknown, status: unknown }} */ r) => {
  expect([r.stderr, r.status]).toEqual(["", 0]);
  return String(r.stdout)
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
};

it("prints each round's marks, clone ages and cost, one listing an account and no unchanged clone parsed twice, and leaves the hub and the machine as they were", async () => {
  const { root, url, ranked, calls } = await world();
  const before = filesIn(root);
  const r = ranked("--rounds", "2", "--every", "1");
  const rounds = roundsOf(r);
  const out = String(r.stdout);
  expect(rounds.map((o) => [o.round, o.backlogsParsed, o.listings, o.said])).toEqual([
    [1, 3, { pastry: 1 }, []],
    // The dairy's alone, read from the hub each round.
    [2, 1, { pastry: 1 }, []],
  ]);
  const asked = [{ id: "a1", urgency: "now", push: true }];
  for (const { projects } of rounds)
    expect(
      projects.map((/** @type {any} */ p) => [
        p.project,
        p.home.digest,
        p.row,
        p.questions,
        Number.isFinite(p.cloneAgeSec) && p.cloneAgeSec >= 0,
      ]),
    ).toEqual([
      ["bakery", "galley", true, asked, true],
      ["cellar", null, true, asked, true],
      ["attic", null, true, [], true],
      ["dairy", null, true, asked, true],
    ]);
  for (const secret of [TEXT, url, new URL(url).password || url]) expect(out).not.toContain(secret);
  expect(filesIn(root)).toEqual(before);
  const db = await connect(url);
  onTestFinished(() => db.end());
  expect(await db.query("select 1 from machine_facts")).toEqual([]);
  // By the program's own count: one listing a round for the scan and both rankings by the clone.
  expect(readFileSync(calls, "utf8").match(/^agents$/gm)).toHaveLength(2);
});

it("says a fault once while it stays, one of a clone nothing ranks by too, and no URL's token", async () => {
  const { ranked, clone, repos } = await world();
  const head = join(clone, "FETCH_HEAD");
  const old = new Date(Date.now() - 600_000);
  ageClone(clone, old);
  const stale = (/** @type {string} */ name) =>
    expect.stringMatching(new RegExp(`^the questions of ${name} .*left out: its backlog's copy`));
  expect(roundsOf(ranked("--rounds", "2", "--every", "1")).map((o) => o.said)).toEqual([
    [stale("bakery"), stale("cellar")],
    [],
  ]);

  rmSync(head);
  symlinkSync(head, head);
  const repo = "https://baker:o'hush@example.invalid/store.git";
  const file = join(repos[1], "risa.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...config, inbox: { ...config.inbox, repo } }));
  mkdirSync(join(clone, "..", cloneName(repo)));
  const r = ranked();
  const [{ said, projects }] = roundsOf(r);
  expect(said).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/^the clone of attic .*its last fetch can't be told: ELOOP/),
      expect.stringMatching(/^the questions of cellar .*https:\/\/\*\*\*@example\.invalid/),
    ]),
  );
  expect(String(r.stdout)).not.toMatch(/hush|baker:/);
  expect(projects[2]).toMatchObject({ project: "attic", row: true, cloneAgeSec: null });
  // Its backlog is on the hub: no clone's fetch counts.
  expect(projects[3]).toMatchObject({ project: "dairy", row: true });

  writeFileSync(file, "{ torn");
  expect(roundsOf(ranked())[0].said).toContainEqual(
    expect.stringMatching(/^the config of .*cellar can't be read/),
  );
});

it("refuses a hub that is a folder, exit 1, and makes none", () => {
  const home = testTempDir("tender-try-folder-");
  const hub = join(home, "hub");
  const env = childEnv({ HOME: home, RISA_HUB_URL: `pglite:${hub}` });
  const r = runGroup(process.execPath, [FRONT, "ranked"], { env, encoding: "utf8", limit: 60 });
  expect([r.status, String(r.stdout)]).toEqual([1, ""]);
  expect(String(r.stderr)).toMatch(/^state-tender: this machine's hub is no Postgres server/);
  expect(existsSync(hub)).toBe(false);
});

it.each([["--rounds"], ["--rounds", "0"], ["--every", "x"], ["--publish", "1"]])(
  "refuses `ranked %s %s` with the usage, exit 2",
  (...args) => {
    const r = runGroup(process.execPath, [FRONT, "ranked", ...args.filter(Boolean)], {
      env: childEnv({ HOME: testTempDir("tender-try-args-") }),
      encoding: "utf8",
      limit: 60,
    });
    expect([r.status, String(r.stderr)]).toEqual([2, expect.stringMatching(/^usage: /)]);
  },
);

it("says the hub can't be reached, exit 1, without its URL", async () => {
  const home = testTempDir("tender-try-down-");
  const env = childEnv({ HOME: home, RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet" });
  const r = runGroup(process.execPath, [FRONT, "ranked"], { env, encoding: "utf8", limit: 60 });
  expect([r.status, String(r.stdout)]).toEqual([1, ""]);
  expect(String(r.stderr)).toMatch(/^state-tender: /);
  expect(String(r.stderr)).not.toMatch(/secret|127\.0\.0\.1:1\/fleet/);
});
