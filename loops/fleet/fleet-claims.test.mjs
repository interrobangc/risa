// The claims (fleet-claims.ts, RISA-1194): the pure edits, stale and applyClaims as unit
// cases; two fictional machines racing claimIn on a temp bare repo standing in for the
// inbox store; and `risa fleet machines` / `risa fleet claims` run as the fleet CLI against
// fixtures in that store. Temp machine configs, HOMEs and clone folders; never ~/.risa.
// All projects, machines, accounts and topics are fictional.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { storeFor } from "../../backlog/inbox-store-write.ts";
import {
  CLAIMS_FILE,
  ClaimsError,
  STALE_MS,
  applyClaims,
  claimTopic,
  claimsNow,
  drop,
  land,
  parseClaims,
  renderClaims,
  renew,
  stale,
} from "./fleet-claims.ts";
import { machineFileFor, machineText } from "./fleet-machine.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";

const AT = "2026-11-29T12:00:00.000Z";
const T = Date.parse(AT);
const none = parseClaims(null);
const one = { project: "bakery", topic: "oven-timer" };
const claimA = claimTopic(none, { ...one, machine: "mac-a", account: "personal", at: AT });

/** A deep copy, to show an edit never changed its input. */
const frozen = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));

describe("the claims codec", () => {
  it("reads an absent file as the empty value, round-trips, and refuses a bad file naming it", () => {
    expect(CLAIMS_FILE).toBe("fleet-claims.json");
    expect(none).toEqual({ v: 1, claims: [] });
    expect(parseClaims(renderClaims(claimA.claims))).toEqual(claimA.claims);
    expect(() => parseClaims('{"v":2,"claims":[]}')).toThrow(
      /^fleet-claims\.json: version 2, and this release reads v: 1$/,
    );
    expect(() => parseClaims("{", "store/fleet-claims.json")).toThrow(/^store\/fleet-claims\.json: not JSON/);
    expect(() => parseClaims('{"v":1}')).toThrow(/its claims must be a list$/);
    expect(() => parseClaims("[]")).toThrow(ClaimsError);
  });
});

describe("the edits", () => {
  it("claims an unclaimed topic", () => {
    expect(claimA.holder).toEqual({
      project: "bakery",
      topic: "oven-timer",
      machine: "mac-a",
      account: "personal",
      at: AT,
      renewedAt: AT,
      state: "running",
    });
    expect(claimA.claims.claims).toEqual([claimA.holder]);
    expect(none).toEqual({ v: 1, claims: [] });
  });

  it("refuses a held topic, naming the holder, its claims as given", () => {
    const before = frozen(claimA.claims);
    const r = claimTopic(claimA.claims, { ...one, machine: "mac-b", at: "2026-11-29T12:05:00.000Z" });
    expect(r.claims).toBe(claimA.claims);
    expect(r.holder?.machine).toBe("mac-a");
    expect(claimA.claims).toEqual(before);
  });

  it("replaces a landed claim", () => {
    const landed = land(claimA.claims, { ...one, machine: "mac-a", at: "2026-11-29T13:00:00.000Z" }).claims;
    const before = frozen(landed);
    const r = claimTopic(landed, {
      ...one,
      machine: "mac-b",
      account: "work",
      at: "2026-11-29T14:00:00.000Z",
    });
    expect(r.holder).toMatchObject({ machine: "mac-b", account: "work", state: "running" });
    expect(r.claims.claims).toHaveLength(1);
    expect(landed).toEqual(before);
  });

  it("renews and lands by the holder only", () => {
    const later = "2026-11-29T12:10:00.000Z";
    const before = frozen(claimA.claims);
    const other = renew(claimA.claims, { ...one, machine: "mac-b", at: later });
    expect(other.claims).toBe(claimA.claims);
    expect(other.holder?.machine).toBe("mac-a");
    const mine = renew(claimA.claims, { ...one, machine: "mac-a", at: later });
    expect(mine.holder).toMatchObject({ at: AT, renewedAt: later, state: "running" });
    expect(land(claimA.claims, { ...one, machine: "mac-b", at: later }).claims).toBe(claimA.claims);
    const landed = land(claimA.claims, { ...one, machine: "mac-a", at: later });
    expect(landed.holder).toMatchObject({ state: "landed", renewedAt: later });
    // A landed claim is no longer renewed or landed again.
    expect(renew(landed.claims, { ...one, machine: "mac-a" }).claims).toBe(landed.claims);
    // No claim: nothing to renew.
    expect(renew(none, { ...one, machine: "mac-a" })).toEqual({ claims: none, holder: null });
    expect(claimA.claims).toEqual(before);
  });

  it("drops by anyone", () => {
    const two = claimTopic(claimA.claims, { project: "bakery", topic: "bread-log", machine: "mac-b" }).claims;
    const before = frozen(two);
    const r = drop(two, one);
    expect(r.holder?.machine).toBe("mac-a");
    expect(r.claims.claims.map((c) => c.topic)).toEqual(["bread-log"]);
    expect(drop(r.claims, one)).toEqual({ claims: r.claims, holder: null });
    expect(two).toEqual(before);
  });

  it("drops with a machine named only that machine's running claim", () => {
    const mine = drop(claimA.claims, { ...one, machine: "mac-a" });
    expect(mine.holder?.machine).toBe("mac-a");
    expect(mine.claims.claims).toEqual([]);
    const other = drop(claimA.claims, { ...one, machine: "mac-b" });
    expect(other.claims).toBe(claimA.claims);
    expect(other.holder).toBe(claimA.holder);
    const landed = land(claimA.claims, { ...one, machine: "mac-a" });
    const mineLanded = drop(landed.claims, { ...one, machine: "mac-a" });
    expect(mineLanded.claims).toBe(landed.claims);
    expect(mineLanded.holder).toBe(landed.holder);
    expect(drop(none, { ...one, machine: "mac-a" })).toEqual({ claims: none, holder: null });
  });

  it("stale: running and unrenewed past 20 minutes", () => {
    const c = /** @type {any} */ (claimA.holder);
    expect(STALE_MS).toBe(20 * 60_000);
    expect(stale(c, T + 19 * 60_000)).toBe(false);
    expect(stale(c, T + 21 * 60_000)).toBe(true);
    expect(stale({ ...c, renewedAt: "2026-11-29T12:10:00.000Z" }, T + 21 * 60_000)).toBe(false);
    expect(stale({ ...c, state: "landed" }, T + 60 * 60_000)).toBe(false);
  });
});

describe("applyClaims", () => {
  const facts = {
    rows: [
      { topic: "oven-timer", state: "planned", flags: [] },
      { topic: "bread-log", state: "planned", flags: [] },
      { topic: "fixes", state: "planned", flags: ["standing"], waiting: 2 },
      { topic: "own-lane", state: "planned", flags: [] },
    ],
  };
  let c = claimTopic(none, { ...one, machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "bread-log", machine: "mac-b", at: AT }).claims;
  c = land(c, { project: "bakery", topic: "bread-log", machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "fixes", machine: "mac-b", at: AT }).claims;
  c = land(c, { project: "bakery", topic: "fixes", machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "own-lane", machine: "mac-a", at: AT }).claims;
  c = claimTopic(c, { project: "orchard", topic: "oven-timer", machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "new-elsewhere", machine: "mac-c", at: AT }).claims;

  it("another machine's claim reads as running, a landed one as done on a non-standing row; a standing row and this machine's own are left alone", () => {
    const before = frozen(facts);
    const r = applyClaims(facts, c, { project: "bakery", machine: "mac-a" });
    expect(r.facts.rows.map((x) => [x.topic, x.state])).toEqual([
      ["oven-timer", "running"],
      ["bread-log", "done"],
      ["fixes", "planned"],
      ["own-lane", "planned"],
      ["new-elsewhere", "running"],
    ]);
    expect(r.notes).toEqual([
      "claim bakery/oven-timer by mac-b reads as running",
      "claim bakery/bread-log landed on mac-b: reads as done",
      "claim bakery/new-elsewhere by mac-c reads as running",
    ]);
    expect(facts).toEqual(before);
  });

  it("returns FACTS as given with no claim from elsewhere", () => {
    expect(applyClaims(facts, null, { project: "bakery", machine: "mac-a" })).toEqual({ facts, notes: [] });
    const own = applyClaims(facts, c, { project: "bakery", machine: "mac-b" });
    expect(own.facts.rows.find((x) => x.topic === "own-lane")?.state).toBe("running");
  });

  it("a standing topic whose claim landed claims again", () => {
    const r = claimTopic(c, {
      project: "bakery",
      topic: "fixes",
      machine: "mac-a",
      at: "2026-11-29T15:00:00.000Z",
    });
    expect(r.claims).not.toBe(c);
    expect(r.holder).toMatchObject({ machine: "mac-a", state: "running" });
  });
});

// ---- through the store ----------------------------------------------------------

const FLEET = fileURLToPath(new URL("./fleet.ts", import.meta.url));
const CLAIMS = fileURLToPath(new URL("./fleet-claims.ts", import.meta.url));
const STORE = fileURLToPath(new URL("../../backlog/inbox-store-write.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-claims-"));
afterAll(() => removeTemp(root));
const remote = join(root, "store.git");
const raceRemote = join(root, "race.git");
for (const r of [remote, raceRemote]) execFileSync("git", ["init", "-q", "--bare", "-b", "main", r]);
const IDENTITY = {
  // The store's commits need a git identity: a temp HOME hides the user's.
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

/** One machine's claimIn in its own process and clone. */
const racer = (/** @type {string} */ name) =>
  new Promise((resolve, reject) => {
    const code = `
      import { storeFor } from ${JSON.stringify(STORE)};
      import { claimIn } from ${JSON.stringify(CLAIMS)};
      const r = claimIn(storeFor(${JSON.stringify(raceRemote)}), { project: "orchard", topic: "cider-press", machine: ${JSON.stringify(name)} });
      console.log(JSON.stringify(r.holder));`;
    const child = spawn("node", ["--input-type=module", "-e", code], {
      env: toolChildEnv({
        RISA_CONFIG: SAMPLE_CONFIG,
        PATH: process.env.PATH ?? "",
        HOME: join(root, name, "home"),
        ...IDENTITY,
        RISA_INBOX_STORE: join(root, name, "race"),
      }),
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (status) => (status === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
  });

describe("claimIn through the store", () => {
  it("two writers racing: one holds, the other is refused naming it", async () => {
    const [a, b] = /** @type {any[]} */ (await Promise.all([racer("mac-a"), racer("mac-b")]));
    expect(a.machine).toBe(b.machine);
    const reader = storeFor(raceRemote, { env: { ...process.env, RISA_INBOX_STORE: join(root, "reader") } });
    reader.names();
    const got = claimsNow({ store: reader });
    expect(got.claims).toHaveLength(1);
    expect(got.claims[0]).toMatchObject({ project: "orchard", topic: "cider-press", machine: a.machine });
  });
});

// ---- the CLI ------------------------------------------------------------------

const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const writer = storeFor(remote, { env: { ...process.env, RISA_INBOX_STORE: join(root, "writer") } });
const put = (/** @type {string} */ file, /** @type {string} */ text) =>
  writer.write(file, () => text, `fixture ${file}`, { log: () => {} });
const now = Date.now();
const iso = (/** @type {number} */ msAgo) => new Date(now - msAgo).toISOString();
const MIN = 60_000;

put(
  machineFileFor("mac-a"),
  machineText({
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
  }),
);
put(
  machineFileFor("mac-b"),
  machineText({
    v: 1,
    machine: "mac-b",
    at: iso(2 * 60 * MIN + 30_000),
    load: { five: 9.1, cores: 4, busy: true },
    lanes: { cap: null, running: 0 },
    accounts: [],
    tags: [],
    projects: [{ project: "bakery", ready: true, why: [] }],
  }),
);
put("mac-c.machine.json", '{"v":2}\n');
put(
  CLAIMS_FILE,
  renderClaims({
    v: 1,
    claims: [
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
    ],
  }),
);

const dir = join(root, "mac-a-checkout", "bakery");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }));
const config = join(root, "mac-a-checkout", "machine.json");
writeFileSync(config, JSON.stringify({ repos: [{ path: dir }] }));
const fleet = (/** @type {string[]} */ args) =>
  spawnSync("node", [FLEET, "--main", dir, ...args], {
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
    expect(ok(["machines"])).toBe(
      [
        "mac-a  (12m ago)",
        "  load: 2.5 on 8 cores",
        "  lanes: 1 running, cap 3",
        "  accounts: personal 5h 40%, 7d 20%; work 5h ?, 7d ?",
        "  tags: gpu, big-disk",
        "  unready:",
        "    orchard: its trunk is behind origin's; release v0.9.0 isn't installed",
        "",
        "mac-b  (stale: written 2h ago)",
        "  load: 9.1 on 4 cores (busy)",
        "  lanes: 0 running, no cap",
        "  accounts: none",
        "  tags: none",
        "  unready: none",
        "",
        "can't read mac-c.machine.json: version 2, and this release reads v: 1",
        "",
      ].join("\n"),
    );
    expect(
      JSON.parse(ok(["machines", "--json", "--no-fetch"])).map((/** @type {any} */ r) => r.machine),
    ).toEqual(["mac-a", "mac-b"]);
  });

  it("fleet claims prints each claim, the stale one marked; claims drop removes one", () => {
    expect(ok(["claims"])).toBe(
      [
        "bakery/bread-log: running on mac-b, claimed 1h ago, renewed 45m ago (stale)",
        "bakery/flour-bins: landed on mac-b (work), claimed 5h ago, landed 4h ago",
        "bakery/oven-timer: running on mac-a (personal), claimed 30m ago, renewed 3m ago",
        "",
      ].join("\n"),
    );
    expect(JSON.parse(ok(["claims", "--json"])).map((/** @type {any} */ c) => c.topic)).toEqual([
      "oven-timer",
      "bread-log",
      "flour-bins",
    ]);
    expect(ok(["claims", "drop", "bakery/bread-log"])).toBe(
      "dropped the claim on bakery/bread-log (running on mac-b)\n",
    );
    expect(
      ok(["claims", "--no-fetch"])
        .split("\n")
        .map((l) => l.split(":")[0]),
    ).toEqual(["bakery/flour-bins", "bakery/oven-timer", ""]);
    const again = fleet(["claims", "drop", "bakery/bread-log"]);
    expect(again.status).toBe(1);
    expect(again.stderr).toBe("risa: fleet: no claim on bakery/bread-log\n");
    expect(fleet(["claims", "drop", "bakery"]).status).toBe(2);
    expect(ok(["help"])).toContain("fleet claims drop <project>/<topic>");
  });
});
