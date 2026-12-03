// ship-starter.mjs's starterProblem (who starts a ship, self-healing-3 US 12), ship.mjs's
// lastShip on a throwaway repo's tags, and `prd ship --by coordinator` through prd.sh on a
// throwaway repo (a machine config listing it alone): fictional items, stub hooks that only
// log, temp ships, asks and sessions folders, and no hub (no v<version> tag: the record
// phase records none).
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { lastShip } from "./ship.mjs";
import { starterProblem } from "./ship-starter.mjs";
import { runGroup, tempDir } from "./test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const RULE = /`--by user`.*`--by coordinator --for <id>`/;

describe("starterProblem", () => {
  const urgent = { id: "B-7", prd: "fixes-urgent", status: "landed", notes: "" };
  const ok = {
    by: "coordinator",
    version: "0.4.2",
    last: "0.4.1",
    for: "B-7",
    item: urgent,
    inRange: true,
    breaking: false,
  };

  it("passes the user for any version", () => {
    for (const version of ["0.4.2", "0.5.0", "1.0.0"])
      expect(starterProblem({ by: "user", version })).toBeNull();
  });

  it("passes the coordinator's next patch for a landed urgent item, or one an agent's hotfix claimed", () => {
    expect(starterProblem(ok)).toBeNull();
    const claimed = {
      id: "B-7",
      prd: "fixes-bug",
      status: "landed",
      notes: "2026-12-01 (agent): Hotfix hotfix-urgent-7 opened by agent",
    };
    expect(starterProblem({ ...ok, item: claimed })).toBeNull();
    expect(starterProblem({ ...ok, item: { ...urgent, status: "in-progress", archived: true } })).toBeNull();
  });

  it("passes the coordinator's rerun of its own ship after the tag, and a --from rerun", () => {
    // v0.4.2 tagged: last stays 0.4.1 (lastShip below), and the record names the coordinator.
    const record = { by: "coordinator", for: "B-7" };
    expect(starterProblem({ ...ok, item: null, inRange: false, record })).toBeNull();
    expect(starterProblem({ ...ok, version: "0.4.2", last: null, record })).toBeNull();
    expect(starterProblem({ ...ok, last: null, record: { by: "user", for: "B-7" } })).toMatch(RULE);
  });

  it("refuses the coordinator anything but an urgent fix's next patch, naming the flags", () => {
    const refused = {
      minor: { version: "0.5.0" },
      major: { version: "1.0.0" },
      "skipped patch": { version: "0.4.3" },
      breaking: { breaking: true },
      "no last": { last: null },
      "no --for": { for: null },
      "another topic": { item: { ...urgent, prd: "fixes-bug" } },
      "a user's claim": {
        item: { ...urgent, prd: "fixes-bug", notes: "Hotfix hotfix-x opened by user" },
      },
      triaged: { item: { ...urgent, status: "triaged" } },
      "not in range": { inRange: false },
    };
    for (const [name, change] of Object.entries(refused))
      expect(starterProblem({ ...ok, ...change }), name).toMatch(RULE);
    for (const by of ["agent", "orchestrator"]) expect(starterProblem({ ...ok, by })).toMatch(RULE);
  });
});

describe("lastShip", () => {
  it("stays on the tag below the version once that version is tagged", () => {
    const root = realpathSync(tempDir("ship-starter-tags-"));
    try {
      const git = (/** @type {string[]} */ ...a) =>
        execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...a], {
          encoding: "utf8",
        });
      git("init", "-q");
      git("commit", "-q", "--allow-empty", "-m", "chore: one");
      git("tag", "v0.4.1");
      git("commit", "-q", "--allow-empty", "-m", "fix(x): two (B-7)");
      git("tag", "v0.4.2");
      const tags = git("tag", "--list", "v*").split("\n").filter(Boolean);
      expect(lastShip(tags, [], "0.4.2")).toBe("0.4.1");
      expect(lastShip(tags, ["0.4.4"], "0.5.0")).toBe("0.4.4");
      expect(lastShip(tags, [], "0.4.1")).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("prd ship --by", () => {
  let root, repo, stub, ships, asks, log;
  const BACKLOG = `# Backlog

## PRDs

## Items

### B-7 · bug · Urgent thing

- status: landed
- prd: fixes-urgent

### B-8 · bug · Plain thing

- status: landed
- prd: fixes-bug
`;
  const ship = (/** @type {string[]} */ args) =>
    runGroup("bash", [join(HERE, "prd.sh"), "ship", ...args], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        RISA_CONFIG: join(repo, "risa.json"),
        RISA_CONFIG_FOUND: "",
        RISA_MAIN: repo,
        RISA_MACHINE_CONFIG: join(root, "machine.json"),
        RISA_SHIPS_DIR: ships,
        RISA_ASKS_DIR: asks,
        RISA_SESSIONS_DIR: join(root, "sessions"),
        HOME: join(root, "home"),
        STUB_LOG: log,
      },
    });
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  const reports = () =>
    readdirSync(asks)
      .filter((f) => /^a\d+\.json$/.test(f))
      .map((f) => JSON.parse(readFileSync(join(asks, f), "utf8")));

  beforeAll(() => {
    root = realpathSync(tempDir("ship-starter-"));
    repo = join(root, "repo");
    mkdirSync(repo);
    mkdirSync(join(root, "home"));
    mkdirSync(join(root, "sessions"));
    // The repo listed, so prd.sh takes it for the project (its main checkout and backlog).
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: repo }] }));
    stub = join(root, "stub.sh");
    writeFileSync(stub, 'echo "$1" >> "$STUB_LOG"\necho "ran $1"\n');
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    raw.hooks = Object.fromEntries(
      ["shipCheck", "ship", "shipSmoke", "shipNotify"].map((h) => [h, `bash ${stub} ${h}`]),
    );
    writeFileSync(join(repo, "risa.json"), JSON.stringify(raw, null, 2));
    mkdirSync(join(repo, "plans"));
    writeFileSync(join(repo, "plans/backlog.md"), BACKLOG);
    const git = (/** @type {string[]} */ ...a) =>
      execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a]);
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "chore: init");
    git("tag", "v0.4.1");
    git("commit", "-q", "--allow-empty", "-m", "fix(x): the urgent thing (B-7)");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  beforeEach(() => {
    ships = mkdtempSync(join(root, "ships-"));
    asks = mkdtempSync(join(root, "asks-"));
    log = join(mkdtempSync(join(root, "log-")), "calls");
  });

  it("refuses the coordinator a minor with 2: no hook, no record, no lock", () => {
    const r = ship(["0.5.0", "--by", "coordinator", "--for", "B-7"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(RULE);
    expect(calls()).toEqual([]);
    expect(readdirSync(ships)).toEqual([]);
  });

  it("refuses the coordinator an item in another topic", () => {
    const r = ship(["0.4.2", "--by", "coordinator", "--for", "B-8"]);
    expect(r.status).toBe(2);
    expect(calls()).toEqual([]);
  });

  it("runs the coordinator's urgent patch: the record keeps by and for, the report names them and is pushed", () => {
    const r = ship(["0.4.2", "--by", "coordinator", "--for", "b-7"]);
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toEqual(["shipCheck", "ship", "shipSmoke", "shipNotify"]);
    const rec = JSON.parse(readFileSync(join(ships, "0.4.2.json"), "utf8"));
    expect(rec).toMatchObject({ by: "coordinator", for: "B-7" });
    const [report] = reports();
    expect(report.text).toContain("coordinator");
    expect(report.text).toContain("B-7");
    expect(report).toMatchObject({ push: "dispatcher", notice: true });
    // Its rerun from a phase passes as its own ship.
    expect(ship(["0.4.2", "--by", "coordinator", "--for", "B-7", "--from", "notify"]).status).toBe(0);
  });

  it("still refuses a second ship while one holds the lock", () => {
    writeFileSync(join(ships, ".lock"), `${process.pid} 0.4.9\n`);
    const r = ship(["0.4.2", "--by", "coordinator", "--for", "B-7"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("is running");
    expect(calls()).toEqual([]);
  });

  it("a dry run with the coordinator and a minor runs the check phase", () => {
    const r = ship(["0.5.0", "--dry-run", "--by", "coordinator"]);
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toEqual(["shipCheck"]);
  });
});
