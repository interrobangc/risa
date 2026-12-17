// The records (fleet-records.ts, RISA-794): the ranks and ledger codecs and their refusals
// as unit cases; `risa fleet rank`, `ranks`, `prefer` and `prefs` run as the fleet CLI
// from two fictional machines (mac-a and mac-b) against a temp bare repo standing in for
// the inbox store, holding two fictional projects' digests. Temp machine configs and clone
// folders per machine; never ~/.risa. All projects, machines and words are fictional.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { storeFor } from "../../backlog/inbox-store-write.ts";
import { MAX_CAP } from "../dispatch.mjs";
import { RANKS_FILE as BRIEF_RANKS_FILE, LEDGER_FILE as BRIEF_LEDGER_FILE } from "./fleet-brief.ts";
import { digestOf, digestText } from "./fleet-digest.ts";
import {
  FleetError,
  LEDGER_FILE,
  MAX_LANES,
  RANKS_FILE,
  addPref,
  checkTarget,
  closedIn,
  decidedForYou,
  dropPref,
  dropRank,
  parseLedger,
  parseRanks,
  ranksFor,
  renderLedger,
  renderRanks,
  setRank,
} from "./fleet-records.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const BY = { machine: "mac-b", project: "orchard", session: "backlog" };

/** A fictional digest of PROJECT listing open rows TOPICS. */
const digest = (/** @type {string} */ project, /** @type {string[]} */ topics) =>
  digestOf({
    project,
    machine: "mac-a",
    now: NOW,
    facts: { rows: topics.map((topic) => ({ topic, state: "planned", flags: [], after: [], waiting: 0 })) },
  });

const refused = (/** @type {() => unknown} */ f) => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(FleetError);
    return /** @type {Error} */ (e).message;
  }
  throw new Error("not refused");
};

const noRanks = parseRanks(null);
const noLedger = parseLedger(null);
const { ledger: oneLedger } = addPref(noLedger, {
  text: "Bread first this week.",
  scope: "bakery",
  by: BY,
  now: NOW,
});
/** setRank with the defaults: an opus rank from mac-b at NOW. */
const set = (/** @type {any} */ ranks, /** @type {Record<string, any>} */ row, ledger = oneLedger) =>
  setRank(ranks, ledger, { project: "bakery", why: "a reason", source: "opus", by: BY, now: NOW, ...row });

describe("the records codecs", () => {
  it("reads absent files as the empty values and round-trips both", () => {
    expect(noRanks).toEqual({ v: 1, seq: 0, ranks: [] });
    expect(noLedger).toEqual({ v: 1, seq: 0, prefs: [] });
    const { ranks } = set(noRanks, { topic: "bakery-2", order: 1, hold: true, cites: ["p1"] });
    expect(parseRanks(renderRanks(ranks))).toEqual(ranks);
    expect(ranks.ranks[0]).toEqual({
      id: "r1",
      project: "bakery",
      topic: "bakery-2",
      order: 1,
      hold: true,
      lanes: null,
      why: "a reason",
      cites: ["p1"],
      source: "opus",
      by: BY,
      at: new Date(NOW).toISOString(),
    });
    expect(parseLedger(renderLedger(oneLedger))).toEqual(oneLedger);
    expect(oneLedger.prefs[0]).toEqual({
      id: "p1",
      text: "Bread first this week.",
      scope: "bakery",
      at: new Date(NOW).toISOString(),
      by: BY,
      droppedAt: null,
    });
    expect([RANKS_FILE, LEDGER_FILE]).toEqual([BRIEF_RANKS_FILE, BRIEF_LEDGER_FILE]);
    expect(MAX_LANES).toBe(MAX_CAP);
  });

  it("refuses another version and a file that isn't JSON, naming the file", () => {
    expect(() => parseRanks('{"v":2,"seq":0,"ranks":[]}')).toThrow(
      /^fleet-ranks\.json: version 2, and this release reads v: 1$/,
    );
    expect(() => parseLedger('{"v":9,"seq":0,"prefs":[]}')).toThrow(/^fleet-ledger\.json: version 9/);
    expect(() => parseRanks("{")).toThrow(/^fleet-ranks\.json: not JSON/);
    expect(() => parseLedger('{"v":1,"seq":0}')).toThrow(/^fleet-ledger\.json: its prefs must be a list$/);
  });

  it("refuses each case with one line", () => {
    expect(refused(() => set(noRanks, { topic: "bakery-2", lanes: 2 }))).toBe(
      "bakery/bakery-2: lanes go on a project row (bakery), not a topic row",
    );
    expect(refused(() => set(noRanks, { order: 1 }))).toBe(
      "bakery: order goes on a topic row (bakery/<topic>), not a project row",
    );
    expect(refused(() => set(noRanks, { topic: "bakery-2" }))).toBe(
      "bakery/bakery-2: a rank sets at least one of order, hold and lanes",
    );
    expect(refused(() => set(noRanks, { lanes: MAX_LANES + 1 }))).toMatch(
      /lanes is a whole number from 0 to 19/,
    );
    expect(refused(() => set(noRanks, { hold: true, why: "  " }))).toBe("bakery: a rank needs a why");
    expect(refused(() => set(noRanks, { hold: true, source: "haiku" }))).toBe(
      'unknown source "haiku": a rank\'s source is user, opus, fable',
    );
    expect(refused(() => set(noRanks, { hold: true, cites: ["p7"] }))).toBe(
      "bakery: cites p7, and the ledger has no such entry (it has p1)",
    );
    const dropped = dropPref(oneLedger, "p1", NOW).ledger;
    expect(refused(() => set(noRanks, { hold: true, cites: ["p1"] }, dropped))).toMatch(
      /^bakery: cites p1, dropped at /,
    );
    const user = set(noRanks, { topic: "bakery-2", order: 1, source: "user" }).ranks;
    expect(refused(() => set(user, { topic: "bakery-2", hold: true, source: "opus" }))).toBe(
      "r1 (bakery/bakery-2) was set by the user: a opus write can't replace it (the user changes or drops it)",
    );
    expect(refused(() => dropRank(user, "r1", "fable"))).toBe(
      "r1 (bakery/bakery-2) was set by the user: a fable drop can't remove it (the user changes or drops it)",
    );
    expect(refused(() => dropRank(user, "r9", "user"))).toBe("no rank r9 (there are r1)");
    expect(refused(() => dropPref(oneLedger, "p9"))).toBe("no preference p9 (there are p1)");
    expect(refused(() => dropPref(dropped, "p1"))).toMatch(/^p1 was dropped already/);
    expect(refused(() => addPref(noLedger, { text: " ", by: BY }))).toBe(
      "a preference needs the user's words",
    );
  });

  it("refuses a project or topic the digests don't list", () => {
    const digests = { bakery: digest("bakery", ["bakery-1", "bakery-2"]) };
    expect(() => checkTarget(digests, "bakery", "bakery-2")).not.toThrow();
    expect(() => checkTarget(digests, "bakery", null)).not.toThrow();
    expect(refused(() => checkTarget(digests, "bakry", null))).toBe(
      "no digest for bakry in the inbox store (known: bakery)",
    );
    expect(refused(() => checkTarget(digests, "bakery", "bakery-9"))).toBe(
      "bakery's digest lists no open row bakery-9 (it lists bakery-1, bakery-2)",
    );
  });

  it("takes a row with no cite from every source", () => {
    for (const source of ["user", "opus", "fable"])
      expect(set(noRanks, { hold: true, source }).rank).toMatchObject({ source, cites: [] });
  });

  it("a set of order shifts the project's other ordered rows; a replaced row keeps its id", () => {
    let r = set(noRanks, { topic: "a", order: 1 }).ranks; // r1
    r = set(r, { topic: "b", order: 2 }).ranks; // r2
    r = set(r, { topic: "c", order: 1 }).ranks; // r3, before a and b
    r = set(r, { project: "orchard", topic: "x", order: 1 }).ranks; // another project's row
    const order = () => ranksFor(r, "bakery").map((x) => `${x.topic}:${x.order}`);
    expect(order()).toEqual(["c:1", "a:2", "b:3"]);
    const moved = set(r, { topic: "a", order: 3, why: "after b now" });
    expect(moved.rank.id).toBe("r1");
    expect(moved.replaced?.id).toBe("r1");
    expect(moved.ranks.seq).toBe(4);
    r = moved.ranks;
    expect(order()).toEqual(["c:1", "b:2", "a:3"]);
    expect(ranksFor(r, "orchard").map((x) => x.order)).toEqual([1]);
    r = set(r, { lanes: 2 }).ranks; // the project row comes first
    r = set(r, { topic: "d", hold: true }).ranks; // unordered rows last
    expect(ranksFor(r, "bakery").map((x) => x.topic)).toEqual([null, "c", "b", "a", "d"]);
    r = dropRank(r, "r3", "opus").ranks; // c drops; the rest close up
    expect(order()).toEqual(["null:null", "b:1", "a:2", "d:null"]);
    expect(r.ranks.map((x) => x.id)).not.toContain("r3");
  });

  it("closedIn marks a row whose topic the digest no longer lists", () => {
    let r = set(noRanks, { topic: "bakery-1", hold: true }).ranks;
    r = set(r, { topic: "bakery-9", hold: true }).ranks;
    r = set(r, { lanes: 1 }).ranks;
    r = set(r, { project: "cellar", topic: "cellar-1", hold: true }).ranks; // no digest: unknown
    const marked = closedIn(r, { bakery: digest("bakery", ["bakery-1"]) });
    expect(marked.map((x) => [x.id, x.closed])).toEqual([
      ["r1", false],
      ["r2", true],
      ["r3", false],
      ["r4", false],
    ]);
  });

  it("decidedForYou lists live model rows newest first, with what they cite", () => {
    let r = set(noRanks, { topic: "bakery-1", hold: true, now: NOW, cites: ["p1"] }).ranks; // r1
    r = set(r, { topic: "bakery-2", order: 1, now: NOW + 1000, source: "fable" }).ranks; // r2
    r = set(r, { topic: "bakery-3", hold: true, now: NOW + 2000, source: "user" }).ranks; // r3: user
    r = set(r, { topic: "bakery-9", hold: true, now: NOW + 3000 }).ranks; // r4: closed
    const got = decidedForYou(r, oneLedger, {
      bakery: digest("bakery", ["bakery-1", "bakery-2", "bakery-3"]),
    });
    expect(got.map((x) => x.rank.id)).toEqual(["r2", "r1"]);
    expect(got[1].cites.map((p) => p.text)).toEqual(["Bread first this week."]);
    expect(got[0].cites).toEqual([]);
  });
});

// ---- two machines ------------------------------------------------------------

const FLEET = fileURLToPath(new URL("./fleet.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-records-"));
afterAll(() => removeTemp(root));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const remote = join(root, "store.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);

// The home dispatchers' digests: bakery (rows bakery-1, bakery-2) and orchard (orchard-1).
const writer = storeFor(remote, { env: { ...process.env, RISA_INBOX_STORE: join(root, "digest-clones") } });
/** Writes PROJECT's digest listing TOPICS. */
const publish = (/** @type {string} */ project, /** @type {string[]} */ topics) =>
  writer.write(
    `${project}.status.json`,
    () =>
      digestText(
        digestOf({
          project,
          machine: "mac-a",
          now: Date.now(),
          facts: {
            rows: topics.map((topic) => ({ topic, state: "planned", flags: [], after: [], waiting: 0 })),
          },
        }),
      ),
    `digest ${project}`,
    { log: () => {} },
  );
publish("bakery", ["bakery-1", "bakery-2"]);
publish("orchard", ["orchard-1"]);

/** A fictional machine NAME with a checkout of PROJECT in the fleet; its CLI. */
const machine = (/** @type {string} */ name, /** @type {string} */ project) => {
  const dir = join(root, name, project);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "risa.json"),
    JSON.stringify({ ...sample, name: project, inbox: { repo: remote } }),
  );
  const config = join(root, name, "machine.json");
  writeFileSync(config, JSON.stringify({ repos: [{ path: dir }] }));
  const env = toolChildEnv({
    RISA_CONFIG: SAMPLE_CONFIG,
    PATH: process.env.PATH ?? "",
    HOME: join(root, name, "home"),
    // The store's commits need a git identity: the temp HOME hides the user's (and CI's
    // \`git config --global\`), and git on Linux won't guess one from the host name.
    GIT_AUTHOR_NAME: "Fleet Test",
    GIT_AUTHOR_EMAIL: "fleet@example.invalid",
    GIT_COMMITTER_NAME: "Fleet Test",
    GIT_COMMITTER_EMAIL: "fleet@example.invalid",
    RISA_MACHINE_CONFIG: config,
    RISA_MACHINE_NAME: name,
    RISA_INBOX_STORE: join(root, name, "clones"),
    RISA_SESSION: "backlog",
  });
  return (/** @type {string[]} */ args) =>
    spawnSync("node", [FLEET, "--main", dir, ...args], { encoding: "utf8", env });
};
const macA = machine("mac-a", "bakery");
const macB = machine("mac-b", "orchard");
/** Runs ARGS and expects success; its stdout. */
const ok = (/** @type {(a: string[]) => any} */ m, /** @type {string[]} */ args) => {
  const r = m(args);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return /** @type {string} */ (r.stdout);
};
const ranksNow = () => JSON.parse(ok(macA, ["ranks", "--json"]));

describe("the records through the store, from mac-a and mac-b", () => {
  it("prefer, rank and rank drop succeed from both machines, each row naming its writer", () => {
    expect(ok(macA, ["prefer", "Bread before the holidays.", "--scope", "bakery"])).toBe(
      'recorded p1 (bakery): "Bread before the holidays."\n',
    );
    expect(ok(macB, ["prefer", "Keep one lane free for fixes."])).toBe(
      'recorded p2 (all): "Keep one lane free for fixes."\n',
    );
    expect(
      ok(macB, [
        "rank",
        "bakery/bakery-2",
        "--order",
        "1",
        "--why",
        "the holiday loaf",
        "--source",
        "opus",
        "--cites",
        "p1",
      ]),
    ).toBe("set r1 bakery/bakery-2: order 1 (opus, mac-b (orchard, backlog)): the holiday loaf\n");
    expect(
      ok(macA, ["rank", "orchard", "--lanes", "1", "--why", "a lane for fixes", "--source", "opus"]),
    ).toMatch(/^set r2 orchard: lanes 1 \(opus, mac-a \(bakery, backlog\)\)/);
    expect(
      ok(macA, ["rank", "orchard/orchard-1", "--hold", "--why", "waits on the press", "--source", "opus"]),
    ).toMatch(/^set r3 orchard\/orchard-1: hold/);
    const got = ranksNow();
    expect(got.map((/** @type {any} */ r) => [r.id, r.by.machine])).toEqual([
      ["r1", "mac-b"],
      ["r2", "mac-a"],
      ["r3", "mac-a"],
    ]);
    expect(ok(macB, ["rank", "drop", "r3", "--source", "opus"])).toBe(
      "dropped r3 (orchard/orchard-1: hold, set by opus)\n",
    );
    expect(ranksNow().map((/** @type {any} */ r) => r.id)).toEqual(["r1", "r2"]);
    const prefs = JSON.parse(ok(macB, ["prefs", "--json"]));
    expect(prefs.map((/** @type {any} */ p) => [p.id, p.by.machine])).toEqual([
      ["p1", "mac-a"],
      ["p2", "mac-b"],
    ]);
  });

  it("refuses a rank for an unknown project and one for a topic not in the digest", () => {
    const project = macA(["rank", "pantry/pantry-1", "--hold", "--why", "typo", "--source", "opus"]);
    expect(project.status).toBe(1);
    expect(project.stderr.trim().split("\n")).toHaveLength(1);
    expect(project.stderr).toContain(
      "not recorded: no digest for pantry in the inbox store (known: bakery, orchard)",
    );
    const topic = macA(["rank", "bakery/bakery-7", "--hold", "--why", "typo", "--source", "opus"]);
    expect(topic.status).toBe(1);
    expect(topic.stderr).toContain(
      "not recorded: bakery's digest lists no open row bakery-7 (it lists bakery-1, bakery-2)",
    );
    const scope = macA(["prefer", "Cider later.", "--scope", "cidery"]);
    expect(scope.status).toBe(1);
    expect(scope.stderr).toContain("not recorded: no digest for cidery");
    expect(macA(["rank", "bakery", "--hold", "--why", "x", "--source", "opus", "--bogus"]).status).toBe(2);
  });

  it("a user rank stands against an opus write and yields to a user one; a user re-set leaves Decided for you", () => {
    expect(
      ok(macA, ["rank", "bakery/bakery-1", "--hold", "--why", "the user waits on flour", "--source", "user"]),
    ).toMatch(/^set r4 bakery\/bakery-1: hold \(user/);
    const over = macB(["rank", "bakery/bakery-1", "--order", "2", "--why", "start it", "--source", "opus"]);
    expect(over.status).toBe(1);
    expect(over.stderr).toContain(
      "not recorded: r4 (bakery/bakery-1) was set by the user: a opus write can't replace it",
    );
    const drop = macB(["rank", "drop", "r4", "--source", "opus"]);
    expect(drop.status).toBe(1);
    expect(drop.stderr).toContain("r4 (bakery/bakery-1) was set by the user: a opus drop can't remove it");
    expect(
      ok(macB, ["rank", "bakery/bakery-1", "--no-hold", "--why", "the flour came", "--source", "user"]),
    ).toMatch(/^replaced r4 bakery\/bakery-1: no hold \(user/);
    expect(ranksNow().find((/** @type {any} */ r) => r.id === "r4")).toMatchObject({
      hold: false,
      source: "user",
    });
    // r1 is opus's: the user's re-set takes it out of Decided for you.
    expect(ok(macA, [])).toMatch(/Decided for you[^\n]*\n {2}r2 orchard[^\n]*\n {2}r1 bakery\/bakery-2/);
    ok(macA, [
      "rank",
      "bakery/bakery-2",
      "--order",
      "1",
      "--why",
      "the holiday loaf, as I said",
      "--source",
      "user",
    ]);
    const view = ok(macA, []);
    expect(view.slice(view.indexOf("Decided for you"))).not.toContain("r1 ");
    expect(ranksNow().find((/** @type {any} */ r) => r.id === "r1")).toMatchObject({
      source: "user",
      order: 1,
    });
  });

  it("ranks --for and prefs list what was written, --json too", () => {
    const forBakery = ok(macB, ["ranks", "--for", "bakery"]).trimEnd().split("\n");
    expect(forBakery).toHaveLength(2);
    expect(forBakery[0]).toMatch(
      /^r1 bakery\/bakery-2: order 1 \(user\): the holiday loaf, as I said {2}\(mac-a \(bakery, backlog\), /,
    );
    expect(forBakery[1]).toMatch(/^r4 bakery\/bakery-1: no hold \(user\): the flour came/);
    expect(
      JSON.parse(ok(macB, ["ranks", "--for", "orchard", "--json"])).map((/** @type {any} */ r) => r.id),
    ).toEqual(["r2"]);
    expect(ok(macA, ["ranks", "--for", "cellar"])).toBe("no ranks for cellar\n");
    expect(ok(macA, ["prefer", "drop", "p2"])).toBe('dropped p2: "Keep one lane free for fixes."\n');
    expect(ok(macA, ["prefs"])).toMatch(
      /^p1 \(bakery, mac-a \(bakery, backlog\), [^)]+\): "Bread before the holidays\."\n$/,
    );
    expect(JSON.parse(ok(macA, ["prefs", "--json"]))[1]).toMatchObject({
      id: "p2",
      droppedAt: expect.any(String),
    });
  });

  it("risa fleet shows each project's ranks beside its rows, closed ones marked, and Decided for you", () => {
    ok(macB, [
      "rank",
      "bakery/bakery-2",
      "--hold",
      "--order",
      "1",
      "--why",
      "user: hold it",
      "--source",
      "user",
    ]);
    ok(macB, [
      "rank",
      "bakery",
      "--lanes",
      "2",
      "--why",
      "two lanes this week",
      "--source",
      "opus",
      "--cites",
      "p1",
    ]);
    publish("bakery", ["bakery-1"]); // bakery-2 is done: its rank is closed
    const view = ok(macA, []);
    const bakery = view.slice(view.indexOf("bakery  ("), view.indexOf("orchard  ("));
    expect(bakery).toContain(
      [
        "  ranks:",
        "    r5 (project): lanes 2 (opus): two lanes this week [cites p1]",
        "    r1 bakery-2: order 1, hold (user): user: hold it (closed)",
        "    r4 bakery-1: no hold (user): the flour came",
      ].join("\n"),
    );
    expect(view.slice(view.indexOf("orchard  ("))).toContain(
      "  ranks:\n    r2 (project): lanes 1 (opus): a lane for fixes",
    );
    const decided = view.slice(view.indexOf("Decided for you"));
    expect(decided).toMatch(
      /^Decided for you \(ranks a model set; veto one with risa fleet rank drop <id> --source user\):\n/,
    );
    expect(decided).toMatch(
      /\n {2}r5 bakery: lanes 2 \(opus, mac-b \(orchard, backlog\), \d+s ago\): two lanes this week\n {4}cites p1: "Bread before the holidays\."\n {2}r2 orchard/,
    );
    expect(ok(macA, ["bakery"])).toContain("    r5 (project): lanes 2 (opus)");
    expect(ok(macA, ["help"])).toContain("fleet rank drop <id> --source user|opus|fable");
  });

  it("prefer refuses one bare word before any write, and still records and drops a sentence (RISA-2314)", () => {
    const head = () => execFileSync("git", ["-C", remote, "rev-parse", "main"], { encoding: "utf8" }).trim(); // raw-child: a synchronous rev-parse of the temp store, done before it returns
    const before = { prefs: ok(macA, ["prefs", "--json"]), head: head() };
    for (const args of [["list"], ["show"], [" list "], ["list", "--scope", "bakery"], ["dorp", "p1"]]) {
      const r = macA(["prefer", ...args]);
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.stderr).toContain("fleet prefs");
    }
    expect(macA(["prefer", " list "]).stderr).toContain('not one word ("list")');
    const empty = macA(["prefer", ""]);
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain("a preference needs the user's words");
    expect({ prefs: ok(macA, ["prefs", "--json"]), head: head() }).toEqual(before);
    const next = `p${JSON.parse(before.prefs).length + 1}`;
    expect(ok(macA, ["prefer", "Bread first."])).toBe(`recorded ${next} (all): "Bread first."\n`);
    expect(ok(macA, ["prefer", "drop", next])).toBe(`dropped ${next}: "Bread first."\n`);
  });
});
