// The account budgets (budgets.ts, RISA-1170): the codec and its refusals as unit
// cases; `risa fleet budget` runs as the fleet CLI from two fictional machines (mac-a and
// mac-b) against a temp bare repo standing in for the inbox store, holding two fictional
// projects' digests on one account. Temp machine configs and clone folders per machine;
// never ~/.risa. All projects, machines, accounts and words are fictional.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { inProcHub } from "../../backlog/test-hub-inproc.mjs";
import {
  accountsOf,
  dropBudget,
  modelBudgets,
  overBudget,
  parseBudgets,
  renderBudgets,
  setBudget,
  sharesOf,
} from "./budgets.ts";
import { BUDGET_FILE, MAX_ROW_LANES } from "./caps.ts";
import { digestOf } from "../fleet/fleet-digest.ts";
import { FleetError } from "./ledger.ts";
import { parseRanks, setRank } from "../../backlog/door.ts";
import { freshHub, setDigest } from "../test-support/test-hub.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const AT = "2026-11-29T12:00:00.000Z";
const BY = { machine: "mac-b", project: "orchard", session: "backlog" };
const ACCOUNTS = { accounts: ["personal", "work"] };

const refused = (/** @type {() => unknown} */ f) => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(FleetError);
    return /** @type {Error} */ (e).message;
  }
  throw new Error("not refused");
};

const none = parseBudgets(null);
/** setBudget with the defaults: an opus budget of 3 on personal from mac-b at AT. */
const set = (/** @type {any} */ budgets, /** @type {Record<string, any>} */ row = {}) =>
  setBudget(
    budgets,
    { account: "personal", lanes: 3, why: "a reason", source: "opus", by: BY, at: AT, ...row },
    ACCOUNTS,
  );

describe("the budgets codec", () => {
  it("reads an absent file as the empty value and round-trips", () => {
    expect(none).toEqual({ v: 1, seq: 0, budgets: [] });
    expect(BUDGET_FILE).toBe("fleet-budget.json");
    const { budgets, budget, replaced } = set(none);
    expect(replaced).toBeNull();
    expect(budget).toEqual({
      id: "b1",
      account: "personal",
      lanes: 3,
      why: "a reason",
      source: "opus",
      by: BY,
      at: AT,
    });
    expect(parseBudgets(renderBudgets(budgets))).toEqual(budgets);
  });

  it("refuses another version and a file that isn't JSON, naming the file", () => {
    expect(() => parseBudgets('{"v":2,"seq":0,"budgets":[]}')).toThrow(
      /^fleet-budget\.json: version 2, and this release reads v: 1$/,
    );
    expect(() => parseBudgets("{", "store/fleet-budget.json")).toThrow(
      /^store\/fleet-budget\.json: not JSON/,
    );
    expect(() => parseBudgets('{"v":1,"seq":0}')).toThrow(/^fleet-budget\.json: its budgets must be a list$/);
    expect(() => parseBudgets("[]")).toThrow(FleetError);
  });

  it("a set adds one per account; a replace keeps its id; a drop removes it", () => {
    let b = set(none).budgets; // b1 personal
    b = set(b, { account: "work", lanes: 2 }).budgets; // b2 work
    const again = set(b, { lanes: 5, why: "more this week" });
    expect(again.replaced?.id).toBe("b1");
    expect(again.budget).toMatchObject({ id: "b1", lanes: 5, why: "more this week" });
    expect(again.budgets.seq).toBe(2);
    expect(again.budgets.budgets.map((x) => [x.id, x.account, x.lanes])).toEqual([
      ["b1", "personal", 5],
      ["b2", "work", 2],
    ]);
    const dropped = dropBudget(again.budgets, "work", "fable");
    expect(dropped.dropped.id).toBe("b2");
    expect(dropped.budgets.budgets.map((x) => x.id)).toEqual(["b1"]);
    // The id isn't reused after a drop.
    expect(set(dropped.budgets, { account: "work" }).budget.id).toBe("b3");
  });

  it("refuses each case with one line", () => {
    expect(refused(() => set(none, { account: "travel" }))).toBe(
      "no digest names account travel (the digests name personal, work)",
    );
    expect(
      refused(() =>
        setBudget(none, { account: "x", lanes: 1, why: "w", source: "user", by: BY }, { accounts: [] }),
      ),
    ).toBe("no digest names account x (no digest is on the hub)");
    expect(refused(() => set(none, { lanes: 0 }))).toBe(
      `personal: a budget's lanes is a whole number from 1 to ${MAX_ROW_LANES}, not 0`,
    );
    expect(set(none, { lanes: 19 }).budget.lanes).toBe(19);
    expect(refused(() => set(none, { lanes: 20 }))).toMatch(/from 1 to 19, not 20$/);
    expect(refused(() => set(none, { lanes: 1.5 }))).toMatch(/not 1\.5$/);
    expect(refused(() => set(none, { why: "  " }))).toBe("personal: a budget needs a why");
    expect(refused(() => set(none, { source: "haiku" }))).toBe(
      'unknown source "haiku": a budget\'s source is user, opus, fable',
    );
    const user = set(none, { source: "user" }).budgets;
    expect(refused(() => set(user, { source: "opus", lanes: 4 }))).toBe(
      "b1 (personal) was set by the user: a opus write can't replace it (the user changes or drops it)",
    );
    expect(refused(() => dropBudget(user, "personal", "fable"))).toBe(
      "b1 (personal) was set by the user: a fable drop can't remove it (the user changes or drops it)",
    );
    expect(refused(() => dropBudget(user, "work", "user"))).toBe(
      "no budget for account work (there are budgets for personal)",
    );
    expect(refused(() => dropBudget(none, "work", "user"))).toBe(
      "no budget for account work (there are none)",
    );
    // The user replaces and drops their own.
    expect(set(user, { source: "user", lanes: 2 }).budget).toMatchObject({ id: "b1", lanes: 2 });
    expect(dropBudget(user, "personal", "user").budgets.budgets).toEqual([]);
  });

  it("sharesOf reads each project's lanes rank and running lanes; accountsOf and modelBudgets", () => {
    const digest = (/** @type {string} */ project, /** @type {string | undefined} */ account, running = 0) =>
      digestOf({
        project,
        machine: "mac-a",
        account,
        now: Date.parse(AT),
        facts: {
          rows: Array.from({ length: running }, (_, i) => ({
            topic: `${project}-${i + 1}`,
            state: "running",
          })),
        },
      });
    const digests = {
      orchard: digest("orchard", "personal", 2),
      bakery: digest("bakery", "personal", 1),
      cellar: digest("cellar", undefined),
    };
    expect(accountsOf(digests)).toEqual(["default", "personal"]);
    const ranks = setRank(parseRanks(null), {
      project: "bakery",
      lanes: 2,
      why: "w",
      source: "user",
      by: BY,
    }).ranks;
    expect(sharesOf("personal", digests, ranks)).toEqual([
      { project: "bakery", machine: "mac-a", share: 2, running: 1 },
      { project: "orchard", machine: "mac-a", share: null, running: 2 },
    ]);
    expect(sharesOf("default", digests, null).map((s) => s.project)).toEqual(["cellar"]);
    let b = set(none, { source: "user" }).budgets;
    b = set(b, { account: "work", at: "2026-11-29T13:00:00.000Z" }).budgets;
    b = setBudget(
      b,
      { account: "default", lanes: 1, why: "w", source: "fable", by: BY, at: AT },
      { accounts: ["default"] },
    ).budgets;
    expect(modelBudgets(b).map((x) => x.id)).toEqual(["b2", "b3"]);
  });
});

// ---- two machines, one account ------------------------------------------------

// Node's own require: the runner must load the front outside Vitest's module runner.
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../../backlog/test-backlog-inproc.mjs");
afterAll(inProcHub());
const FLEET = fileURLToPath(new URL("../commands/fleet-front.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-budget-"));
afterAll(() => removeTemp(root));
const { url: hubUrl, drop: dropHub } = await freshHub(join(root, "hub"));
afterAll(dropHub);
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const remote = join(root, "store.git");
runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);

// The home dispatchers' digests, on the hub: bakery on mac-a (one lane running) and orchard on mac-b
// (two running), both on the account "personal".
const publish = (
  /** @type {string} */ project,
  /** @type {string} */ machine,
  /** @type {number} */ running,
) =>
  setDigest(
    hubUrl,
    digestOf({
      project,
      machine,
      account: "personal",
      now: Date.now(),
      facts: {
        rows: Array.from({ length: running }, (_, i) => ({
          topic: `${project}-${i + 1}`,
          state: "running",
          flags: [],
          after: [],
          waiting: 0,
        })),
      },
    }),
  );
await publish("bakery", "mac-a", 1);
await publish("orchard", "mac-b", 2);

let runs = 0;
/** A fictional machine NAME with a checkout of PROJECT in the fleet; its CLI, run in this process, or as one of its own (`child`). */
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
    // The store's commits need a git identity: the temp HOME hides the user's, and git on
    // Linux won't guess one from the host name.
    GIT_AUTHOR_NAME: "Fleet Test",
    GIT_AUTHOR_EMAIL: "fleet@example.invalid",
    GIT_COMMITTER_NAME: "Fleet Test",
    GIT_COMMITTER_EMAIL: "fleet@example.invalid",
    RISA_MACHINE_CONFIG: config,
    RISA_MACHINE_NAME: name,
    RISA_INBOX_STORE: join(root, name, "clones"),
    RISA_HUB_URL: hubUrl,
    RISA_SESSION: "backlog",
  });
  const run = async (/** @type {string[]} */ args) => {
    // What a run read is remembered in this process by the store's folder: one of its own each.
    const RISA_INBOX_STORE = join(root, name, `clones-${++runs}`);
    const { status, out, err } = await runInProc(FLEET, ["--main", dir, ...args], {
      cwd: root,
      env: { ...env, RISA_INBOX_STORE },
    });
    return { status, stdout: out && `${out}\n`, stderr: err };
  };
  const child = (/** @type {string[]} */ args) =>
    runGroup("node", [FLEET, "--main", dir, ...args], { encoding: "utf8", env });
  return Object.assign(run, { child });
};
const macA = machine("mac-a", "bakery");
const macB = machine("mac-b", "orchard");
const ok = async (/** @type {(a: string[]) => any} */ m, /** @type {string[]} */ args) => {
  const r = await m(args);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return /** @type {string} */ (r.stdout);
};

describe("overBudget: a claim just written against its account's budget across the fleet (RISA-1782)", () => {
  const claim = (
    /** @type {string} */ project,
    /** @type {string} */ topic,
    /** @type {any} */ more = {},
  ) => ({
    project,
    topic,
    machine: "mac-a",
    account: "work",
    at: AT,
    renewedAt: AT,
    state: "running",
    ...more,
  });
  const budgets = /** @type {any} */ ({ v: 1, seq: 1, budgets: [{ id: "b1", account: "work", lanes: 3 }] });
  const held = [
    claim("bakery", "bread-log", { at: "2026-11-29T10:00:00.000Z" }),
    claim("cellar", "wine-rack", { at: "2026-11-29T11:00:00.000Z", machine: "mac-b" }),
  ];
  const claims = (/** @type {any[]} */ more) => /** @type {any} */ ({ v: 1, claims: [...held, ...more] });

  it("of two claims written at once over one place left, the later by name is over and the earlier is not", () => {
    const a = claim("bakery", "oven-timer");
    const b = claim("orchard", "apple-press", { machine: "mac-b" });
    const both = claims([b, a]);
    expect(overBudget(both, a, budgets)).toBe(false);
    expect(overBudget(both, b, budgets)).toBe(true);
    // By time first: an earlier claim of a later name keeps its place.
    const early = { ...b, at: "2026-11-29T11:59:59.000Z" };
    expect(overBudget(claims([a, early]), early, budgets)).toBe(false);
    expect(overBudget(claims([a, early]), a, budgets)).toBe(true);
    // Same project, by topic.
    const c = claim("bakery", "pie-rack");
    expect(overBudget(claims([c, a]), c, budgets)).toBe(true);
  });

  it("is never over within the budget, on an account with no budget, or with no account", () => {
    const a = claim("bakery", "oven-timer");
    expect(overBudget(claims([a]), a, budgets)).toBe(false);
    const other = claim("bakery", "oven-timer", { account: "personal" });
    const many = claims([
      other,
      ...["a", "b", "c", "d"].map((t) => claim("orchard", t, { account: "personal" })),
    ]);
    expect(overBudget(many, other, budgets)).toBe(false);
    expect(overBudget(many, { ...other, account: null }, budgets)).toBe(false);
    expect(overBudget(many, other, null)).toBe(false);
  });

  it("counts running claims only: a landed one and another account's take no place", () => {
    const a = claim("orchard", "apple-press");
    const landed = claim("bakery", "oven-timer", { state: "landed" });
    const elsewhere = claim("bakery", "pie-rack", { account: "personal" });
    expect(overBudget(claims([landed, elsewhere, a]), a, budgets)).toBe(false);
  });
});

describe("risa fleet budget through the store, from mac-a and mac-b", () => {
  it("lists none, then sets from one machine and lists from the other with shares and running", async () => {
    expect(await ok(macA, ["budget"])).toBe("no budgets\n");
    expect(
      await ok(macA.child, ["budget", "personal", "4", "--why", "one seat for both", "--source", "user"]),
    ).toBe("set b1 personal: 4 lanes (user, mac-a (bakery, backlog)): one seat for both\n");
    await ok(macB, ["rank", "bakery", "--lanes", "1", "--why", "bakery's share", "--source", "user"]);
    const list = (await ok(macB, ["budget"])).trimEnd().split("\n");
    expect(list[0]).toMatch(
      /^b1 personal: 4 lanes \(user\): one seat for both {2}\(mac-a \(bakery, backlog\), /,
    );
    expect(list.slice(1)).toEqual([
      "  bakery: share 1, running 1 (mac-a)",
      "  orchard: no share, running 2 (mac-b)",
    ]);
    expect(JSON.parse(await ok(macB, ["budget", "--json"]))).toMatchObject([
      { id: "b1", account: "personal", lanes: 4, source: "user", by: { machine: "mac-a" } },
    ]);
  });

  it("refuses a model over the user's budget, an unknown account and bad lanes, one line each", async () => {
    const over = await macB(["budget", "personal", "6", "--why", "more", "--source", "opus"]);
    expect(over.status).toBe(1);
    expect(over.stderr.trim().split("\n")).toHaveLength(1);
    expect(over.stderr).toContain(
      "not recorded: b1 (personal) was set by the user: a opus write can't replace it",
    );
    const drop = await macB(["budget", "personal", "--drop", "--source", "fable"]);
    expect(drop.status).toBe(1);
    expect(drop.stderr).toContain("b1 (personal) was set by the user: a fable drop can't remove it");
    const unknown = await macA(["budget", "travel", "2", "--why", "typo", "--source", "user"]);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain(
      "not recorded: no digest names account travel (the digests name personal)",
    );
    expect((await macA(["budget", "personal", "20", "--why", "x", "--source", "user"])).stderr).toContain(
      "from 1 to 19, not 20",
    );
    expect((await macA(["budget", "personal", "two", "--why", "x", "--source", "user"])).status).toBe(2);
    expect((await macA(["budget", "personal", "2", "--why", "x"])).status).toBe(2);
    expect((await macA(["budget", "--drop", "--source", "user"])).status).toBe(2);
  });

  it("risa fleet shows the budget line under each project, a model-set one under Decided for you; the user drops it", async () => {
    expect(await ok(macA, ["budget", "personal", "--drop", "--source", "user"])).toBe(
      "dropped b1 (personal: 4 lanes, set by user)\n",
    );
    expect(await ok(macB, ["budget", "personal", "3", "--why", "a quiet week", "--source", "opus"])).toBe(
      "set b2 personal: 3 lanes (opus, mac-b (orchard, backlog)): a quiet week\n",
    );
    const view = await ok(macA, []);
    const line =
      / +budget: b2 personal: 3 lanes \(opus\).*bakery share 1, running 1; orchard no share, running 2$/m;
    const bakery = view.slice(view.indexOf("bakery  ("), view.indexOf("orchard  ("));
    expect(bakery).toMatch(new RegExp(`  lanes: 1 \\(bakery-1\\)\\n${line.source}`, "m"));
    expect(view.slice(view.indexOf("orchard  ("))).toMatch(line);
    const decided = view.slice(view.indexOf("Decided for you"));
    expect(decided).toMatch(
      /^Decided for you \(.*rank drop .*budget .*--drop.*\):\n +b2 budget personal: 3 lanes \(opus, .*\d+s ago\): a quiet week\n/,
    );
    expect(await ok(macA, ["bakery"])).toMatch(line);
    expect(await ok(macA, ["help"])).toContain("fleet budget <account> --drop --source user|opus|fable");
    // The user's own replace takes it out of Decided for you.
    expect(
      await ok(macA, ["budget", "personal", "3", "--why", "as the model said", "--source", "user"]),
    ).toMatch(/^replaced b2 personal: 3 lanes \(user/);
    const after = await ok(macA, []);
    expect(after.slice(after.indexOf("Decided for you"))).toMatch(/^Decided for you: none\n/);
  });
});
