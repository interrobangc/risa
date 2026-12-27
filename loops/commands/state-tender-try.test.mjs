// `state-tender.ts ranked` as its process (state-tender-try.ts): what a tender of this release would rank, on a
// fictional machine whose project keeps its backlog in a git store, with nothing written on it or on the hub.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { storeFor } from "../store/private-store-write.ts";
import { SECTION, toRows } from "../test-support/backlog-text.ts";
import { makeRemote } from "../test-support/private-store-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const FRONT = join(import.meta.dirname, "state-tender.ts");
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

/** The machine: the bakery and the cellar with a question open and its asker ended, the attic with none, all their backlogs in one store, the dairy with a question open and its backlog moved to the hub, and a session of the bakery whose transcript ends on a refused login. */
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
  onTestFinished(async () => {
    await db.end();
    await drop();
  });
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
  put(join(root, "claude-stub"), `#!/bin/sh\n[ "$1" = agents ] && echo "[]" || exit 1\n`, 0o755);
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
  const ranked = (/** @type {string[]} */ ...args) =>
    runGroup(process.execPath, [FRONT, "ranked", ...args], { env, encoding: "utf8", limit: 60 });
  return { root, url, db, ranked };
}

it("prints each round's marks, clone ages and cost, one listing an account and no unchanged clone parsed twice, and leaves the hub and the machine as they were", async () => {
  const { root, url, db, ranked } = await world();
  const before = filesIn(root);
  const r = ranked("--rounds", "2", "--every", "1");
  expect([r.stderr, r.status]).toEqual(["", 0]);
  const out = String(r.stdout);
  const rounds = out
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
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
        p.cloneAgeSec >= 0,
      ]),
    ).toEqual([
      ["bakery", "galley", true, asked, true],
      ["cellar", null, true, asked, true],
      ["attic", null, true, [], true],
      ["dairy", null, true, asked, true],
    ]);
  for (const secret of [TEXT, url, new URL(url).password || url]) expect(out).not.toContain(secret);
  expect(filesIn(root)).toEqual(before);
  expect(await db.query("select 1 from machine_facts")).toEqual([]);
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
