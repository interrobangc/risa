// risa fleet (fleet-front.ts, RISA-794): the view of every project's digest, run as its CLI
// against a temp bare repo standing in for the inbox store, holding two fictional
// projects' digests written by the digest module's step. The front and its hub calls run in this process,
// the first view and one refusal as processes of their own. A temp machine config and temp
// clone folders per machine; never ~/.risa. All projects, machines and items are fictional.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inProcHub } from "../../backlog/test-hub-inproc.mjs";
import { storeFor } from "../store/private-store-write.ts";
import { freshHub, setDigest } from "../test-support/test-hub.ts";
import { USAGE } from "./fleet-front.ts";
import { STALE_MS, formatFleet } from "./fleet-text.ts";
import { MAX_ROW_LANES } from "../scheduling/caps.ts";
import { RANKS_FILE } from "../../backlog/door.ts";
import { digestOf, digestStep } from "../fleet/fleet-digest.ts";
import { hubCall } from "../store/hub.ts";
import { lineWith } from "../test-support/line-with.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../../backlog/test-backlog-inproc.mjs");
afterAll(inProcHub());

const FLEET = fileURLToPath(new URL("./fleet-front.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-"));
afterAll(() => removeTemp(root));
const { url: hubUrl, drop: dropHub } = await freshHub(join(root, "hub"));
afterAll(dropHub);
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));

/** A folder at ROOT/DIR holding a risa.json of CONFIG. */
const repo = (/** @type {string} */ dir, /** @type {Record<string, any>} */ config) => {
  const path = join(root, dir);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "risa.json"), JSON.stringify(config));
  return path;
};
/** A machine config listing REPOS, as RISA_MACHINE_CONFIG. */
const machineConfig = (/** @type {string} */ file, /** @type {string[]} */ repos) => {
  const path = join(root, file);
  writeFileSync(path, JSON.stringify({ repos: repos.map((p) => ({ path: p })) }));
  return path;
};

// The store, and the writing machine's clone of it (mac-a's), apart from the reader's.
const remote = join(root, "store.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
const writer = storeFor(remote, { env: { ...process.env, RISA_INBOX_STORE: join(root, "mac-a-clones") } });
const START = Date.now();

/** The tick's facts for a fictional project. */
const facts = (/** @type {string} */ topic) => ({
  rows: [
    { topic: `${topic}-1`, state: "running", flags: [], after: [], waiting: 2 },
    { topic: `${topic}-2`, state: "planned", flags: ["alone"], after: [`${topic}-1`], waiting: 1 },
    {
      topic: `${topic}-3`,
      state: "hold",
      flags: ["hold"],
      after: [],
      waiting: 0,
      held: { date: "2026-11-20", why: "waits on the menu" },
    },
    { topic: `${topic}-0`, state: "done", flags: [], after: [], waiting: 0 },
  ],
  asks: [
    {
      id: `${topic}-a7`,
      kind: "question",
      topic: `${topic}-2`,
      session: `prd-${topic}-2`,
      text: "Which shelf takes the jars?",
      options: ["top", "bottom"],
      recommended: "top",
      askedAt: new Date(START - 60_000).toISOString(),
      defaultAt: new Date(START + 20 * 60_000).toISOString(),
    },
    {
      id: `${topic}-a8`,
      kind: "question",
      topic: `${topic}-3`,
      text: "Parsley or basil?",
      options: ["parsley", "basil"],
      recommended: "basil",
      askedAt: new Date(START - 3_600_000).toISOString(),
      answer: "basil",
      answeredAt: new Date(START - 1_800_000).toISOString(),
      defaulted: true,
    },
  ],
  paused: false,
  drain: { state: "normal" },
  caps: { prds: 3 },
});

/** Writes PROJECT's digest from MACHINE, AGE ms old, through digestStep. */
const writeDigest = (
  /** @type {string} */ project,
  /** @type {string} */ machine,
  /** @type {number} */ age,
) => {
  const now = START - age;
  const { lines } = digestStep({
    store: writer,
    project,
    env: { ...process.env, RISA_HUB_URL: hubUrl },
    now,
    build: () =>
      digestOf({
        project,
        machine,
        account: "personal",
        release: "0.9.1",
        now,
        facts: facts(project),
        choice: { action: "start", topic: `${project}-2`, why: "a slot is free" },
        usage: {
          known: true,
          fiveHour: { percent: 40 },
          sevenDay: { percent: 12 },
          resetsAt: START + 3_600_000,
        },
        items: [
          {
            id: "SAMPLE-1",
            type: "feature",
            title: "Jars on the top shelf",
            status: "triaged",
            prd: `${project}-2`,
          },
          {
            id: "SAMPLE-2",
            type: "bug",
            title: "The basil wilts",
            status: "in-progress",
            prd: `${project}-3`,
          },
          { id: "SAMPLE-3", type: "chore", title: "Sweep the kitchen", status: "triaged", prd: "" },
          { id: "SAMPLE-4", type: "chore", title: "Shipped long ago", status: "done", prd: "" },
        ],
        charter: project === "bakery" ? "Bread before the holidays.\nNo new ovens." : null,
      }),
  });
  expect(lines[0]).toMatch(/^fleet: wrote /);
};
// Written out of name order: the view sorts.
writeDigest("orchard", "mac-b", 50 * 60_000);
writeDigest("bakery", "mac-a", 5 * 60_000);

// The reading machine: bakery's checkout (in the fleet) and cellar's (no inbox store).
const bakery = repo("bakery", { ...sample, name: "bakery", inbox: { repo: remote } });
const cellar = repo("cellar", { ...sample, name: "cellar" });
const env = toolChildEnv({
  RISA_CONFIG: SAMPLE_CONFIG,
  PATH: process.env.PATH ?? "",
  HOME: join(root, "home"),
  // The store's commits need a git identity: the temp HOME hides the user's (and CI's
  // \`git config --global\`), and git on Linux won't guess one from the host name.
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
  RISA_MACHINE_CONFIG: machineConfig("machine.json", [bakery, cellar]),
  RISA_INBOX_STORE: join(root, "reader-clones"),
  RISA_HUB_URL: hubUrl,
});
/** The front on ARGS in this process. */
const fleet = async (/** @type {string[]} */ args, over = {}, main = bakery) => {
  const how = { cwd: main, env: { ...env, ...over } };
  const { status, out, err } = await runInProc(FLEET, ["--main", main, ...args], how);
  return { status, stdout: out && `${out}\n`, stderr: err };
};
/** The front on ARGS as a process of its own. */
const fleetChild = (/** @type {string[]} */ args) =>
  spawnSync("node", [FLEET, "--main", bakery, ...args], { encoding: "utf8", env });

describe("risa fleet", () => {
  it("names both projects in name order with each one's state", () => {
    const r = fleetChild([]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const out = r.stdout;
    expect(out.indexOf("bakery  (")).toBeLessThan(out.indexOf("orchard  ("));
    expect(out).toMatch(/^bakery (?=.*mac-a)(?=.*personal)(?=.*0\.9\.1)(?=.*digest 5m)/m);
    expect(out).toMatch(/^orchard (?=.*mac-b)(?=.*personal)(?=.*0\.9\.1)(?=.*digest 50m)/m);
    expect(out).toContain("  lanes: 1 of 3 (bakery-1)");
    expect(out).toMatch(
      /^ +usage: (?=.*five-hour 40%)(?=.*seven-day 12%)(?=.*\b(59m|1h)\b)(?=.*drain normal)/m,
    );
    expect(out).toEqual(lineWith("bakery-1", "running", "waiting 2"));
    expect(out).toEqual(lineWith("bakery-2", "planned", "alone", "after bakery-1", "waiting 1"));
    expect(out).toMatch(/^ +bakery-3 +hold +\[hold\](?=.*2026-11-20)(?=.*waits on the menu)/m);
    expect(out).not.toContain("bakery-0");
    expect(out).toContain("  next: start bakery-2");
    expect(out).toMatch(
      /bakery-a7\b(?=.*question, bakery-2)(?=.*Which shelf takes the jars\?)(?=.*1 top, 2 bottom)(?=.*recommended: top)(?=.*\b(19|20)m\b)/,
    );
    expect(out).not.toContain("bakery-a8");
    expect(out).toMatch(/^ +items: (?=.*\b2 triaged)(?=.*\b1 in-progress)/m);
    expect(out).toContain("  charter: yes");
    expect(out.slice(out.indexOf("orchard  ("))).toContain("  charter: none");
    expect(out).not.toContain("Bread before the holidays");
    expect(out).not.toContain("Jars on the top shelf");
  });

  it("--json prints both digests", async () => {
    const r = await fleet(["--json"]);
    expect(r.status).toBe(0);
    const got = JSON.parse(r.stdout);
    expect(Object.keys(got).sort()).toEqual(["bakery", "orchard"]);
    expect(got.bakery).toMatchObject({ v: 1, project: "bakery", machine: "mac-a" });
    expect(got.orchard).toMatchObject({ v: 1, project: "orchard", machine: "mac-b" });
  });

  it("fleet <project> adds the charter's text and the item list; an unknown project exits 1", async () => {
    const r = await fleet(["bakery"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("  charter text:\n    Bread before the holidays.\n    No new ovens.");
    expect(r.stdout).toEqual(lineWith("SAMPLE-1", "feature", "triaged", "bakery-2", "Jars on the top shelf"));
    expect(r.stdout).toEqual(lineWith("SAMPLE-3", "chore", "triaged", "Sweep the kitchen"));
    expect(r.stdout).not.toContain("orchard");
    const bad = fleetChild(["pantry"]);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toBe("");
    expect(bad.stderr.trim().split("\n")).toHaveLength(1);
    expect(bad.stderr).toMatch(/(?=.*no digest)(?=.*pantry)(?=.*bakery, orchard)/);
  });

  it("marks a digest 50 minutes old stale, and not one 5 minutes old", async () => {
    const out = (await fleet([])).stdout;
    const [bakeryBlock, orchardBlock] = out.split("\n\n");
    expect(orchardBlock).toMatch(/^ +stale: .*\b50m\b/m);
    expect(bakeryBlock).not.toContain("stale");
  });

  it("--no-fetch reads the last fetched copy after the remote moved", async () => {
    await fleet([]); // the reader's clone now holds the current copy
    writer.write(RANKS_FILE, () => "{ not json", "broken ranks", { log: () => {} });
    const r = await fleet(["--no-fetch"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("unreadable: ");
    expect((await fleet([])).stdout).toContain(`unreadable: ${RANKS_FILE}`);
    writer.write(RANKS_FILE, () => '{"v":1,"seq":0,"ranks":[]}\n', "ranks", { log: () => {} });
  });

  it("a digest that doesn't read is one problem line, and the others still print", async () => {
    await setDigest(hubUrl, { project: "broken", v: 9 });
    // A clone of its own: the digests read are remembered a while in this process, by the clone's folder.
    const r = await fleet([], { RISA_INBOX_STORE: join(root, "broken-clones") });
    expect(r.status).toBe(0);
    const problems = r.stdout.split("\n").filter((l) => l.startsWith("unreadable: "));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^unreadable: broken\.status\.json: version 9/);
    expect(r.stdout).toContain("bakery  (");
    expect(r.stdout).toContain("orchard  (");
  });

  it("names a machine config repo with no inbox group in the closing line", async () => {
    const lines = (await fleet([])).stdout.trimEnd().split("\n");
    expect(lines.at(-1)).toMatch(/^not in\b.*\bcellar$/);
  });

  it("with no store at all, exits 1 with one line", async () => {
    const r = await fleet(
      [],
      { RISA_MACHINE_CONFIG: machineConfig("alone.json", [cellar]), RISA_INBOX_STORE: join(root, "none") },
      cellar,
    );
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toMatch(/\bfleet: .*\bno inbox\b/);
  });

  it("fleet help prints the usage; a bad option is a usage error", async () => {
    const r = await fleet(["help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${USAGE}\n`);
    expect((await fleet(["--bogus"])).status).toBe(2);
    expect((await fleet(["bakery", "orchard"])).status).toBe(2);
    // RISA-2040: the rank text says a rank's lanes only lower the dispatcher's cap.
    const rank = USAGE.slice(USAGE.indexOf("fleet rank <project>"), USAGE.indexOf("fleet rank drop"));
    expect(rank).toContain("dispatch --cap");
  });

  it("fleet rank --lanes says the dispatcher's cap still applies; a topic's order doesn't (RISA-2040)", async () => {
    const capLine = "dispatch --cap";
    const lanes = await fleet(["rank", "orchard", "--lanes", "5", "--why", "more ovens", "--source", "user"]);
    expect(lanes.stderr).toBe("");
    expect(lanes.status).toBe(0);
    expect(lanes.stdout).toContain(capLine);
    const order = await fleet([
      "rank",
      "orchard/orchard-2",
      "--order",
      "1",
      "--why",
      "jars first",
      "--source",
      "user",
    ]);
    expect(order.status).toBe(0);
    expect(order.stdout).not.toContain(capLine);
  });

  it("fleet rank refuses a cite the ledger lacks and lanes over the most, recording nothing", async () => {
    const by = ["--why", "more ovens", "--source", "user"];
    const ranks = () => writer.read(RANKS_FILE);
    const before = ranks();
    const cite = await fleet(["rank", "orchard", "--lanes", "2", "--cites", "p99", ...by]);
    expect(cite.status).toBe(1);
    expect(cite.stderr).toMatch(/orchard: .*\bp99\b/);
    const lanes = await fleet(["rank", "orchard", "--lanes", String(MAX_ROW_LANES + 1), ...by]);
    expect(lanes.status).toBe(1);
    expect(lanes.stderr).toMatch(new RegExp(`orchard: (?=.*lanes)(?=.*\\b${MAX_ROW_LANES}\\b)`));
    expect(ranks()).toBe(before);
  });
});

describe("formatFleet", () => {
  const NOW = Date.parse("2026-11-29T12:00:00Z");
  const at = (/** @type {number} */ ms) => new Date(NOW - ms).toISOString();
  const digest = (/** @type {Record<string, any>} */ over) => ({
    v: 1,
    project: "orchard",
    machine: "mac-b",
    account: "default",
    release: null,
    at: at(0),
    dispatcher: { paused: true, drain: null, cap: null },
    usage: null,
    lanes: { running: [], cap: null },
    next: null,
    rows: [],
    asks: [],
    items: { counts: {}, list: [] },
    charter: null,
    cut: [],
    ...over,
  });

  it("marks stale only past 45 minutes, and reads the empty parts as such", () => {
    const fresh = formatFleet(
      {
        store: "x",
        projects: { orchard: /** @type {any} */ (digest({ at: at(STALE_MS) })) },
        problems: [],
        outside: [],
      },
      { now: NOW },
    );
    expect(fresh).not.toContain("stale");
    expect(fresh).toMatch(/^orchard (?=.*mac-b)(?=.*account default)(?=.*release unknown)(?=.*digest 45m)/m);
    expect(fresh).toMatch(/^ +lanes: 0$/m);
    expect(fresh).toMatch(/^ +usage: unknown(?=.*drain unknown)(?=.*paused)/m);
    for (const part of ["rows", "next", "asks[^:]*", "items", "charter"])
      expect(fresh).toMatch(new RegExp(`^ +${part}: none\\b`, "m"));
    const stale = formatFleet(
      {
        store: "x",
        projects: { orchard: /** @type {any} */ (digest({ at: at(STALE_MS + 60_000) })) },
        problems: [],
        outside: [],
      },
      { now: NOW },
    );
    expect(stale).toMatch(/^ +stale: .*\b46m\b/m);
  });

  it("shows an ask whose text was cut from the digest as cut, never an empty text", () => {
    const ask = {
      id: "r9",
      kind: "report",
      topic: "orchard-2",
      text: "",
      textCut: true,
      options: [],
      answer: null,
    };
    const out = formatFleet(
      {
        store: "x",
        projects: { orchard: /** @type {any} */ (digest({ asks: [ask], cut: ["asks"] })) },
        problems: [],
        outside: [],
      },
      { now: NOW },
    );
    expect(out).toMatch(/^ +asks[^:]*:\n +r9\b(?=.*report, orchard-2)(?=.*\bcut\b)(?=.*mac-b)/m);
    expect(out).not.toMatch(/r9 \(report, orchard-2\): *$/m);
  });

  it("says so when no project has written a digest", () => {
    expect(formatFleet({ store: "x", projects: {}, problems: [], outside: [] }, { now: NOW })).toMatch(
      /^no project\b.*$/,
    );
  });
});

describe("fleet answer on the user's question, from a session (RISA-5747)", () => {
  const sessions = join(root, "word-sessions");
  /** PROJECT's digest, listing a question of the user's, one that isn't and a card; OLD: as an older release writes it. */
  const project = async (/** @type {string} */ name, old = false) => {
    const ask = (/** @type {string} */ id, /** @type {boolean} */ users, card = false) => ({
      ...facts(name).asks[0],
      id,
      card,
      ...(old ? {} : { users }),
    });
    const tag = { ...ask("a4", true), options: ["Tag v0.2.0", "Not yet"] };
    const asks = [ask("a1", true), ask("a2", false), ask("a3", true, true), tag];
    const digest = digestOf({ project: name, machine: "mac-a", now: START, facts: { ...facts(name), asks } });
    await setDigest(hubUrl, /** @type {any} */ (digest));
  };
  const answer = (/** @type {string[]} */ args, over = {}) =>
    fleet(["answer", ...args], {
      RISA_SESSIONS_DIR: sessions,
      RISA_SESSION_NAME: "backlog",
      RISA_INBOX_STORE: join(root, "answer-clones"),
      ...over,
    });
  /** What waits for NAME's dispatcher, by ask. */
  const filed = (/** @type {string} */ name) => {
    const list = hubCall(
      "answers.list",
      { project: name },
      { env: { ...process.env, RISA_HUB_URL: hubUrl } },
    );
    return Object.fromEntries((list[name]?.answers ?? []).map((/** @type {any} */ e) => [e.id, e]));
  };

  beforeAll(async () => {
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "hotfix-jar.json"), JSON.stringify({ kind: "hotfix", pid: 4242 }));
    for (const name of ["larder", "scullery"]) await project(name);
    await project("attic", true);
    const by = { machine: "mac-a", project: "bakery", session: "backlog" };
    const pref = (/** @type {string} */ id, droppedAt = /** @type {string | null} */ (null)) => ({
      id,
      text: "keep the jars moving",
      scope: "all",
      at: new Date(START).toISOString(),
      by,
      droppedAt,
    });
    const prefs = [pref("p1"), pref("p2", new Date(START).toISOString())];
    writer.write("fleet-ledger.json", () => JSON.stringify({ v: 1, seq: 2, prefs }), "ledger", {
      log: () => {},
    });
  });

  it("files nothing with no word, a dropped order, or an order on a card or a tag proposal's yes", async () => {
    const byPid = { RISA_SESSION_NAME: "", RISA_SESSION_PID: "4242" };
    const tried = [
      await answer(["larder", "a1", "1"]),
      await answer(["larder", "a1", "1"], byPid),
      await answer(["larder", "a1", "1", "--order", "p2"]),
      await answer(["larder", "a3", "1", "--order", "p1"]),
      await answer(["larder", "a4", "1", "--order", "p1"]),
    ];
    expect(tried.map((r) => r.status)).toEqual([1, 1, 1, 1, 1]);
    for (const { stderr } of tried) expect(stderr.trim().split("\n")).toHaveLength(1);
    expect(tried[2].stderr).toContain("was dropped at");
    expect(filed("larder")).toEqual({});
  });

  it("files the word with the answer, by the session it was given in, and none for the user's own", async () => {
    // One at a time: each is one entry of the same list.
    const byPid = { RISA_SESSION_NAME: "", RISA_SESSION_PID: "4242" };
    for (const [args, over] of /** @type {const} */ ([
      [["a1", "1", "--order", "p1"], {}],
      [["a2", "1"], byPid],
      [["a3", "1"], { RISA_SESSION_NAME: "" }],
    ]))
      expect((await answer(["scullery", ...args], over)).stderr).toBe("");
    const { a1, a2, a3 } = filed("scullery");
    expect(a1).toMatchObject({ word: { order: "p1" }, by: { session: "backlog" } });
    expect(a2).toMatchObject({ word: null, by: { session: "hotfix-jar" } });
    expect(a3).not.toHaveProperty("word");
  });

  it("takes only the user's words for a project whose digest doesn't say whose its questions are", async () => {
    const tried = [await answer(["attic", "a1", "1"]), await answer(["attic", "a2", "1", "--order", "p1"])];
    expect(tried.map((r) => r.status)).toEqual([1, 1]);
    expect(filed("attic")).toEqual({});
    expect((await answer(["attic", "a1", "1", "--said", "top shelf"])).stderr).toBe("");
    expect(filed("attic").a1).toMatchObject({ word: { said: "top shelf" } });
  });
});
