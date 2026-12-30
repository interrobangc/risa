// `risa fleet rank`, `ranks`, `prefer` and `prefs` (RISA-794) through the fleet's front from two fictional
// machines (mac-a and mac-b) against a temp bare repo standing in for the inbox store, holding two
// fictional projects' digests; the records' own cases are scheduling's (ledger.test.mjs). Temp machine
// configs and clone folders per machine; never ~/.risa. All projects, machines and words are fictional.
// The front runs in this process, its hub calls too; the first case runs one command as a process of its own.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inProcHub } from "../../backlog/test-hub-inproc.mjs";
import { digestOf } from "../fleet/fleet-digest.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { readFleetMode } from "../providers/fleet-mode.ts";
import { hubCall } from "../store/hub.ts";
import { freshHub, setDigest } from "../test-support/test-hub.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../../backlog/test-backlog-inproc.mjs");
afterAll(inProcHub());

// ---- two machines ------------------------------------------------------------

const FLEET = fileURLToPath(new URL("./fleet-front.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-records-"));
afterAll(() => removeTemp(root));
const { url: hubUrl, drop: dropHub } = await freshHub(join(root, "hub"));
afterAll(dropHub);
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const remote = join(root, "store.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);

// The home dispatchers' digests, on the hub: bakery (rows bakery-1, bakery-2) and orchard (orchard-1).
/** Writes PROJECT's digest listing TOPICS. */
const publish = (/** @type {string} */ project, /** @type {string[]} */ topics) =>
  setDigest(
    hubUrl,
    digestOf({
      project,
      machine: "mac-a",
      now: Date.now(),
      facts: {
        rows: topics.map((topic) => ({ topic, state: "planned", flags: [], after: [], waiting: 0 })),
      },
    }),
  );
await publish("bakery", ["bakery-1", "bakery-2"]);
await publish("orchard", ["orchard-1"]);

/** A fictional machine NAME with a checkout of PROJECT in the fleet; its CLI. */
const machine = (
  /** @type {string} */ name,
  /** @type {string} */ project,
  /** @type {{ config?: Record<string, unknown>, env?: Record<string, string> }} */ extra = {},
) => {
  const dir = join(root, name, project);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "risa.json"),
    JSON.stringify({ ...sample, name: project, inbox: { repo: remote } }),
  );
  const config = join(root, name, "machine.json");
  writeFileSync(config, JSON.stringify({ repos: [{ path: dir }], ...extra.config }));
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
    RISA_HUB_URL: hubUrl,
    RISA_SESSION: "backlog",
    ...extra.env,
  });
  /** A command here, or CHILD: as a process of its own. */
  return async (/** @type {string[]} */ args, { child = false } = {}) => {
    const all = ["--main", dir, ...args];
    if (child) return spawnSync("node", [FLEET, ...all], { encoding: "utf8", env });
    const { status, out, err } = await runInProc(FLEET, all, { cwd: process.cwd(), env });
    return { status, stdout: out && `${out}\n`, stderr: err };
  };
};
const macA = machine("mac-a", "bakery");
const macB = machine("mac-b", "orchard");
/** Runs ARGS and expects success; its stdout. */
const ok = async (
  /** @type {ReturnType<typeof machine>} */ m,
  /** @type {string[]} */ args,
  /** @type {{ child?: boolean }} */ how = {},
) => {
  const r = await m(args, how);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return /** @type {string} */ (r.stdout);
};
const ranksNow = async () => JSON.parse(await ok(macA, ["ranks", "--json"]));

describe("the records through the store, from mac-a and mac-b", () => {
  it("prefer, rank and rank drop succeed from both machines, each row naming its writer", async () => {
    expect(
      await ok(macA, ["prefer", "Bread before the holidays.", "--scope", "bakery"], { child: true }),
    ).toBe('recorded p1 (bakery): "Bread before the holidays."\n');
    expect(await ok(macB, ["prefer", "Keep one lane free for fixes."])).toBe(
      'recorded p2 (all): "Keep one lane free for fixes."\n',
    );
    expect(
      await ok(macB, [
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
      await ok(macA, ["rank", "orchard", "--lanes", "1", "--why", "a lane for fixes", "--source", "opus"]),
    ).toMatch(/^set r2 orchard: lanes 1 \(opus, mac-a \(bakery, backlog\)\)/);
    expect(
      await ok(macA, [
        "rank",
        "orchard/orchard-1",
        "--hold",
        "--why",
        "waits on the press",
        "--source",
        "opus",
      ]),
    ).toMatch(/^set r3 orchard\/orchard-1: hold/);
    const got = await ranksNow();
    expect(got.map((/** @type {any} */ r) => [r.id, r.by.machine])).toEqual([
      ["r1", "mac-b"],
      ["r2", "mac-a"],
      ["r3", "mac-a"],
    ]);
    expect(await ok(macB, ["rank", "drop", "r3", "--source", "opus"])).toBe(
      "dropped r3 (orchard/orchard-1: hold, set by opus)\n",
    );
    expect((await ranksNow()).map((/** @type {any} */ r) => r.id)).toEqual(["r1", "r2"]);
    const prefs = JSON.parse(await ok(macB, ["prefs", "--json"]));
    expect(prefs.map((/** @type {any} */ p) => [p.id, p.by.machine])).toEqual([
      ["p1", "mac-a"],
      ["p2", "mac-b"],
    ]);
  });

  it("refuses a rank for an unknown project and one for a topic not in the digest", async () => {
    const project = await macA(["rank", "pantry/pantry-1", "--hold", "--why", "typo", "--source", "opus"]);
    expect(project.status).toBe(1);
    expect(project.stderr.trim().split("\n")).toHaveLength(1);
    expect(project.stderr).toContain(
      "not recorded: no digest for pantry on the hub (known: bakery, orchard)",
    );
    const topic = await macA(["rank", "bakery/bakery-7", "--hold", "--why", "typo", "--source", "opus"]);
    expect(topic.status).toBe(1);
    expect(topic.stderr).toContain(
      "not recorded: bakery's digest lists no open row bakery-7 (it lists bakery-1, bakery-2)",
    );
    const scope = await macA(["prefer", "Cider later.", "--scope", "cidery"]);
    expect(scope.status).toBe(1);
    expect(scope.stderr).toContain("not recorded: no digest for cidery");
    expect(
      (await macA(["rank", "bakery", "--hold", "--why", "x", "--source", "opus", "--bogus"])).status,
    ).toBe(2);
  });

  it("a user rank stands against an opus write and yields to a user one; a user re-set leaves Decided for you", async () => {
    expect(
      await ok(macA, [
        "rank",
        "bakery/bakery-1",
        "--hold",
        "--why",
        "the user waits on flour",
        "--source",
        "user",
      ]),
    ).toMatch(/^set r4 bakery\/bakery-1: hold \(user/);
    const over = await macB([
      "rank",
      "bakery/bakery-1",
      "--order",
      "2",
      "--why",
      "start it",
      "--source",
      "opus",
    ]);
    expect(over.status).toBe(1);
    expect(over.stderr).toContain(
      "not recorded: r4 (bakery/bakery-1) was set by the user: a opus write can't replace it",
    );
    const drop = await macB(["rank", "drop", "r4", "--source", "opus"]);
    expect(drop.status).toBe(1);
    expect(drop.stderr).toContain("r4 (bakery/bakery-1) was set by the user: a opus drop can't remove it");
    expect(
      await ok(macB, ["rank", "bakery/bakery-1", "--no-hold", "--why", "the flour came", "--source", "user"]),
    ).toMatch(/^replaced r4 bakery\/bakery-1: no hold \(user/);
    expect((await ranksNow()).find((/** @type {any} */ r) => r.id === "r4")).toMatchObject({
      hold: false,
      source: "user",
    });
    // r1 is opus's: the user's re-set takes it out of Decided for you.
    expect(await ok(macA, [])).toMatch(
      /Decided for you[^\n]*\n {2}r2 orchard[^\n]*\n {2}r1 bakery\/bakery-2/,
    );
    await ok(macA, [
      "rank",
      "bakery/bakery-2",
      "--order",
      "1",
      "--why",
      "the holiday loaf, as I said",
      "--source",
      "user",
    ]);
    const view = await ok(macA, []);
    expect(view.slice(view.indexOf("Decided for you"))).not.toContain("r1 ");
    expect((await ranksNow()).find((/** @type {any} */ r) => r.id === "r1")).toMatchObject({
      source: "user",
      order: 1,
    });
  });

  it("ranks --for and prefs list what was written, --json too", async () => {
    const forBakery = (await ok(macB, ["ranks", "--for", "bakery"])).trimEnd().split("\n");
    expect(forBakery).toHaveLength(2);
    expect(forBakery[0]).toMatch(
      /^r1 bakery\/bakery-2: order 1 \(user\): the holiday loaf, as I said {2}\(mac-a \(bakery, backlog\), /,
    );
    expect(forBakery[1]).toMatch(/^r4 bakery\/bakery-1: no hold \(user\): the flour came/);
    expect(
      JSON.parse(await ok(macB, ["ranks", "--for", "orchard", "--json"])).map((/** @type {any} */ r) => r.id),
    ).toEqual(["r2"]);
    expect(await ok(macA, ["ranks", "--for", "cellar"])).toBe("no ranks for cellar\n");
    expect(await ok(macA, ["prefer", "drop", "p2"])).toBe('dropped p2: "Keep one lane free for fixes."\n');
    expect(await ok(macA, ["prefs"])).toMatch(
      /^p1 \(bakery, mac-a \(bakery, backlog\), [^)]+\): "Bread before the holidays\."\n$/,
    );
    expect(JSON.parse(await ok(macA, ["prefs", "--json"]))[1]).toMatchObject({
      id: "p2",
      droppedAt: expect.any(String),
    });
  });

  it("risa fleet shows each project's ranks beside its rows, closed ones marked, and Decided for you", async () => {
    await ok(macB, [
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
    await ok(macB, [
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
    await publish("bakery", ["bakery-1"]); // bakery-2 is done: its rank is closed
    // A process of its own: this one remembers the digests it read a moment ago.
    const view = await ok(macA, [], { child: true });
    const bakery = view.slice(view.indexOf("bakery  ("), view.indexOf("orchard  ("));
    expect(bakery).toMatch(
      /ranks:\n +r5 \(project\): lanes 2 \(opus\).*\[cites p1\]\n +r1 bakery-2: order 1, hold \(user\).*\(closed\)\n +r4 bakery-1: no hold \(user\)/,
    );
    expect(view.slice(view.indexOf("orchard  ("))).toContain(
      "  ranks:\n    r2 (project): lanes 1 (opus): a lane for fixes",
    );
    const decided = view.slice(view.indexOf("Decided for you"));
    expect(decided).toMatch(
      /^Decided for you \(ranks a model set; veto one with risa fleet rank drop <id> --source user\):\n/,
    );
    expect(decided).toMatch(
      /\n +r5 bakery: lanes 2 \(opus, .*\d+s ago\).*\n +cites p1: "Bread before the holidays\."\n +r2 orchard/,
    );
    expect(await ok(macA, ["bakery"])).toContain("    r5 (project): lanes 2 (opus)");
    expect(await ok(macA, ["help"])).toContain("fleet rank drop <id> --source user|opus|fable");
  });

  it("prefer refuses one bare word before any write, and still records and drops a sentence (RISA-2314)", async () => {
    const head = () => execFileSync("git", ["-C", remote, "rev-parse", "main"], { encoding: "utf8" }).trim(); // raw-child: a synchronous rev-parse of the temp store, done before it returns
    const before = { prefs: await ok(macA, ["prefs", "--json"]), head: head() };
    for (const args of [["list"], ["show"], [" list "], ["list", "--scope", "bakery"], ["dorp", "p1"]]) {
      const r = await macA(["prefer", ...args]);
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.stderr).toContain("fleet prefs");
    }
    expect((await macA(["prefer", " list "])).stderr).toContain('not one word ("list")');
    const empty = await macA(["prefer", ""]);
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain("a preference needs the user's words");
    expect({ prefs: await ok(macA, ["prefs", "--json"]), head: head() }).toEqual(before);
    const next = `p${JSON.parse(before.prefs).length + 1}`;
    expect(await ok(macA, ["prefer", "Bread first."])).toBe(`recorded ${next} (all): "Bread first."\n`);
    // Marked as an order to land on, it says so in the list (RISA-5766).
    await ok(macB, ["prefer", "past-rounds", next]);
    const line = async (/** @type {string} */ id) =>
      (await ok(macA, ["prefs"])).split("\n").find((l) => l.startsWith(`${id} `));
    expect(await line(next)).toContain("for landings past the review rounds");
    expect(await line("p1")).not.toContain("review rounds");
    expect((await macA(["prefer", "past-rounds"])).status).toBe(2);
    // Several go in one store write, or none does (RISA-5894).
    const last = `p${JSON.parse(before.prefs).length + 2}`;
    await ok(macA, ["prefer", "Cakes last."]);
    const live = head();
    expect((await macA(["prefer", "drop", next, "p99"])).stderr).toContain("no preference p99");
    expect(head()).toBe(live);
    await ok(macA, ["prefer", "drop", next, last]);
    const dropped = JSON.parse(await ok(macA, ["prefs", "--json"])).filter(
      (/** @type {any} */ p) => p.droppedAt,
    );
    expect(dropped.map((/** @type {any} */ p) => p.id)).toEqual(expect.arrayContaining([next, last]));
    const writes = ["-C", remote, "rev-list", "--count", `${live}..main`];
    expect(execFileSync("git", writes, { encoding: "utf8" }).trim()).toBe("1"); // raw-child: a synchronous count of the temp store's commits, done before it returns
  });
});

describe("fleet account-mode: the fleet's account mode, on the hub (RISA-2660)", () => {
  /** @type {ReturnType<typeof machine>} */
  let macC;
  /** @type {ReturnType<typeof machine>} */
  let macD;
  /** @type {any} */
  let hub;
  let dropHub = async () => {};
  beforeAll(async () => {
    const { url, drop } = await freshHub(join(root, "mode-hub"));
    dropHub = drop;
    const accounts = [
      { name: "personal", dir: join(root, "mac-c", "claude-personal") },
      { name: "work", dir: join(root, "mac-c", "claude-work") },
    ];
    macC = machine("mac-c", "bakery", { config: { accounts }, env: { RISA_HUB_URL: url } });
    macD = machine("mac-d", "orchard", {
      config: { accountMode: "round-robin" },
      env: { RISA_HUB_URL: url },
    });
    const env = { ...process.env, RISA_HUB_URL: url };
    hub = {
      hub: (/** @type {string} */ op, /** @type {any} */ a) => hubCall(op, a, { env }),
      log: () => {},
      dir: join(root, "mode-cache"),
    };
  }, scaledWait(BASE.hookTimeout));
  afterAll(() => dropHub());

  it("with none set, each machine is on its own setting or the default", async () => {
    expect(JSON.parse(await ok(macC, ["account-mode", "--json"]))).toEqual({
      fleet: null,
      here: { mode: "balanced", account: null, from: "default", unread: false },
    });
    expect(JSON.parse(await ok(macD, ["account-mode", "--json"])).here).toMatchObject({
      mode: "round-robin",
      from: "machine",
    });
  });

  it("a set writes the row with its why and who, and a machine's own setting still wins", async () => {
    await ok(macC, ["account-mode", "round-robin", "--why", "even them out"]);
    expect(readFleetMode(hub)).toMatchObject({
      mode: "round-robin",
      why: "even them out",
      by: { machine: "mac-c", project: "bakery" },
    });
    await ok(macC, ["account-mode", "balanced", "--why", "back to normal"]);
    expect(JSON.parse(await ok(macC, ["account-mode", "--json"])).here).toMatchObject({
      mode: "balanced",
      from: "fleet",
    });
    expect(JSON.parse(await ok(macD, ["account-mode", "--json"])).here).toMatchObject({
      mode: "round-robin",
      from: "machine",
    });
  });

  it("a fleet lock names a listed account, and wins over a machine's own setting", async () => {
    await ok(macC, ["account-mode", "fleet-locked", "personal", "--why", "drain it before its reset"]);
    const row = readFleetMode(hub);
    expect(row).toMatchObject({ mode: "fleet-locked", account: "personal" });
    expect(JSON.parse(await ok(macD, ["account-mode", "--json"])).here).toEqual({
      mode: "fleet-locked",
      account: "personal",
      from: "fleet",
      unread: false,
    });
    // Refused: no account, one no machine lists, an account on another mode, no why. Nothing is written.
    for (const args of [
      ["account-mode", "fleet-locked", "--why", "x"],
      ["account-mode", "fleet-locked", "pantry", "--why", "x"],
      ["account-mode", "balanced", "work", "--why", "x"],
      ["account-mode", "balanced"],
      ["account-mode", "sideways", "--why", "x"],
    ]) {
      const r = await macC(args);
      expect(r.status, args.join(" ")).not.toBe(0);
    }
    expect(readFleetMode(hub)).toEqual(row);
  });

  it("is refused with no hub configured: the row has no other home", async () => {
    const alone = machine("mac-e", "bakery", { env: { RISA_HUB_URL: "" } });
    const r = await alone(["account-mode", "round-robin", "--why", "x"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("hub");
    expect(JSON.parse(await ok(alone, ["account-mode", "--json"]))).toMatchObject({ fleet: null });
  });
});
