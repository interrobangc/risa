// `risa fleet machines` and `risa fleet claims` (RISA-1194) run as the fleet CLI against a test hub's rows, a
// bare repo standing in for the inbox store. Temp machine configs, HOMEs and clone folders; never ~/.risa.
// All projects, machines, accounts and topics are fictional.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub, setClaims } from "../test-support/test-hub.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";

const FLEET = fileURLToPath(new URL("./fleet-front.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-lists-"));
afterAll(() => removeTemp(root));
const remote = join(root, "store.git");
runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
const IDENTITY = {
  // The store's commits need a git identity: a temp HOME hides the user's.
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const iso = (/** @type {number} */ msAgo) => new Date(Date.now() - msAgo).toISOString();
const MIN = 60_000;

const macA = () => ({
  v: 1,
  machine: "mac-a",
  at: iso(12 * MIN + 30_000),
  load: { five: 2.5, cores: 8, busy: false },
  lanes: { cap: 3, running: 1 },
  accounts: [
    { name: "personal", fiveHour: 40, sevenDay: 20, resetsAt: null, stalled: false },
    { name: "work", fiveHour: null, sevenDay: null, resetsAt: null, stalled: false },
  ],
  tags: ["gpu", "big-disk"],
  projects: [
    { project: "bakery", ready: true, why: [] },
    {
      project: "orchard",
      ready: false,
      why: ["its trunk is behind origin's", "release v0.9.0 isn't installed"],
    },
  ],
});
const macB = () => ({
  v: 1,
  machine: "mac-b",
  at: iso(2 * 60 * MIN + 30_000),
  load: { five: 9.1, cores: 4, busy: true },
  lanes: { cap: null, running: 0 },
  accounts: [],
  tags: [],
  projects: [{ project: "bakery", ready: true, why: [] }],
});
const claims = () => [
  {
    project: "bakery",
    topic: "oven-timer",
    machine: "mac-a",
    account: "personal",
    at: iso(30 * MIN + 30_000),
    renewedAt: iso(3 * MIN + 30_000),
    state: "running",
  },
  {
    project: "bakery",
    topic: "bread-log",
    machine: "mac-b",
    account: null,
    at: iso(90 * MIN + 30_000),
    renewedAt: iso(45 * MIN + 30_000),
    state: "running",
  },
  {
    project: "bakery",
    topic: "flour-bins",
    machine: "mac-b",
    account: "work",
    at: iso(5 * 60 * MIN + 30_000),
    renewedAt: iso(4 * 60 * MIN + 30_000),
    state: "landed",
  },
];

let hub = "";
let dropHub = async () => {};
beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
});
afterAll(() => dropHub());
// Written anew for each case: their ages are read by the minute.
beforeEach(async () => {
  const db = await connect(hub);
  try {
    for (const [key, record] of Object.entries({ "mac-a": macA(), "mac-b": macB(), "mac-c": { v: 2 } }))
      await OPS["records.put"](db, { kind: "machine", key, record, at: iso(0) });
  } finally {
    await db.end();
  }
  await setClaims(hub, claims());
});

const dir = join(root, "mac-a-checkout", "bakery");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }));
const config = join(root, "mac-a-checkout", "machine.json");
writeFileSync(config, JSON.stringify({ repos: [{ path: dir }] }));
const fleet = (/** @type {string[]} */ args) =>
  runGroup("node", [FLEET, "--main", dir, ...args], {
    encoding: "utf8",
    env: toolChildEnv({
      RISA_CONFIG: SAMPLE_CONFIG,
      PATH: process.env.PATH ?? "",
      HOME: join(root, "mac-a-checkout", "home"),
      ...IDENTITY,
      RISA_MACHINE_CONFIG: config,
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(root, "mac-a-checkout", "clones"),
      RISA_SESSION: "backlog",
      RISA_HUB_URL: hub,
    }),
  });
const ok = (/** @type {string[]} */ args) => {
  const r = fleet(args);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return r.stdout;
};

describe("risa fleet machines and claims", () => {
  it("fleet machines prints each record, the stale one marked, and the one that doesn't read", () => {
    expect(ok(["machines"])).toMatch(
      new RegExp(
        [
          "^mac-a +\\(12m ago\\)",
          ".*2\\.5 on 8 cores",
          ".*1 running, cap 3",
          ".*personal 5h 40%, 7d 20%; work 5h \\?, 7d \\?",
          ".*gpu, big-disk",
          ".*unready:",
          " +orchard: .*behind.*v0\\.9\\.0.*",
          "",
          "mac-b +\\(stale: .*2h ago\\)",
          ".*9\\.1 on 4 cores \\(busy\\)",
          ".*0 running, no cap",
          ".*accounts: none",
          ".*tags: none",
          ".*unready: none",
          "",
          ".*mac-c\\.machine\\.json.*\\b2\\b.*",
          "$",
        ].join("\n"),
      ),
    );
    expect(
      JSON.parse(ok(["machines", "--json", "--no-fetch"])).map((/** @type {any} */ r) => r.machine),
    ).toEqual(["mac-a", "mac-b"]);
  });

  it("fleet claims prints each claim, the stale one marked; claims drop removes one", () => {
    expect(ok(["claims"]).split("\n")).toEqual([
      expect.stringMatching(/^bakery\/bread-log: running on mac-b, .*1h ago.*45m ago \(stale\)$/),
      expect.stringMatching(/^bakery\/flour-bins: landed on mac-b \(work\), .*5h ago.*4h ago$/),
      expect.stringMatching(/^bakery\/oven-timer: running on mac-a \(personal\), .*30m ago.*3m ago$/),
      "",
    ]);
    expect(JSON.parse(ok(["claims", "--json"])).map((/** @type {any} */ c) => c.topic)).toEqual([
      "bread-log",
      "flour-bins",
      "oven-timer",
    ]);
    const dropped = ok(["claims", "drop", "bakery/bread-log"]);
    for (const word of ["bakery/bread-log", "running", "mac-b"]) expect(dropped).toContain(word);
    expect(
      ok(["claims", "--no-fetch"])
        .split("\n")
        .map((l) => l.split(":")[0]),
    ).toEqual(["bakery/flour-bins", "bakery/oven-timer", ""]);
    const again = fleet(["claims", "drop", "bakery/bread-log"]);
    expect(again.status).toBe(1);
    expect(again.stdout).toBe("");
    expect(again.stderr).toContain("bakery/bread-log");
    expect(fleet(["claims", "drop", "bakery"]).status).toBe(2);
    expect(ok(["help"])).toContain("fleet claims drop <project>/<topic>");
  });
});
