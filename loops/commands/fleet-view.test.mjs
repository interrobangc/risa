// The fleet view's join (fleet-view.ts fleetOf): the digests and answers on a test hub, the ranks, ledger and
// budgets of a temp bare repo standing in for the inbox store
// (hub-digests.test.mjs and hub-answers.test.mjs hold what a hub that is down or holds a bad row
// gives). All projects, machines and words are fictional.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RANKS_FILE, parseRanks, renderRanks, setRank } from "../../backlog/door.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { storeFor } from "../store/private-store-write.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { addAnswer, parseAnswers } from "../attention/door.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { parseBudgets, renderBudgets, setBudget } from "../scheduling/budgets.ts";
import { BUDGET_FILE } from "../scheduling/caps.ts";
import { digestOf, digestText, statusFileFor } from "../fleet/fleet-digest.ts";
import { LEDGER_FILE, addPref, parseLedger, renderLedger } from "../scheduling/door.ts";
import { fleetOf } from "./fleet-view.ts";

const NOW = Date.parse("2026-12-01T09:00:00.000Z");
const BY = { machine: "mac-b", project: "orchard", session: "backlog" };
const root = realpathSync(tempDir("fleet-view-"));
afterAll(() => removeTemp(root));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));

const digestFor = (/** @type {string} */ project) =>
  digestOf({
    project,
    machine: "galley",
    account: "crew",
    release: "0.9.1",
    now: NOW,
    facts: {
      rows: [{ topic: `${project}-1`, state: "running" }],
      asks: [{ id: "a7", kind: "question", text: "Rye or spelt?", options: ["rye", "spelt"] }],
      caps: { prds: 2 },
    },
  });

let hub = "";
let dropHub = async () => {};
beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
  const db = await connect(hub);
  try {
    const digest = digestFor("bakery");
    const at = new Date(NOW).toISOString();
    await OPS["records.put"](db, { kind: "digest", key: "bakery", record: digest, at });
    await OPS["records.put"](db, { kind: "digest", key: "orchard", record: { v: 2 }, at });
    const given = { id: "a7", kind: /** @type {const} */ ("answer"), reply: "rye", by: BY, now: NOW };
    const [entry] = addAnswer(parseAnswers(null), digest, given).answers;
    await OPS["answers.add"](db, { project: "bakery", entry, now: at, keepMs: 1 });
  } finally {
    await db.end();
  }
});
afterAll(() => dropHub());

let fixtures = 0;
/** A store holding every kind of its files, bakery's checkout naming it, cellar's with no store, and a reader's env. */
function fixture() {
  const n = ++fixtures;
  const remote = join(root, `store-${n}.git`);
  expect(runGroup("git", ["init", "-q", "--bare", "-b", "main", remote], { limit: 30 }).status).toBe(0);
  const store = storeFor(remote, { env: { ...process.env, RISA_INBOX_STORE: join(root, `writer-${n}`) } });
  const put = (/** @type {string} */ file, /** @type {string} */ text) =>
    store.write(file, () => text, "fixture", { log: () => {} });
  const { ranks } = setRank(parseRanks(null), {
    project: "bakery",
    topic: "bakery-1",
    order: 1,
    why: "rye first",
    source: "user",
    by: BY,
  });
  put(RANKS_FILE, renderRanks(ranks));
  put(
    LEDGER_FILE,
    renderLedger(addPref(parseLedger(null), { text: "Bread before cake", by: BY, now: NOW }).ledger),
  );
  const { budgets } = setBudget(
    parseBudgets(null),
    { account: "crew", lanes: 2, why: "a quiet week", source: "user", by: BY },
    { accounts: ["crew"] },
  );
  put(BUDGET_FILE, renderBudgets(budgets));
  const repos = ["bakery", "cellar"].map((name) => {
    const path = join(root, `${name}-${n}`);
    mkdirSync(path);
    writeFileSync(
      join(path, "risa.json"),
      JSON.stringify({ ...sample, name, ...(name === "bakery" ? { inbox: { repo: remote } } : {}) }),
    );
    return { path };
  });
  const machine = join(root, `machine-${n}.json`);
  writeFileSync(machine, JSON.stringify({ repos }));
  const env = {
    ...process.env,
    HOME: join(root, `home-${n}`),
    RISA_MACHINE_NAME: "galley",
    RISA_MACHINE_CONFIG: machine,
    RISA_INBOX_STORE: join(root, `reader-${n}`),
    RISA_HUB_URL: hub,
  };
  return { put, store, main: repos[0].path, remote, env };
}

describe("fleetOf", () => {
  it("joins the hub's digests and answers and the store's ranks, ledger and budgets, a line for a digest that doesn't read, past a digest file left in the store", () => {
    const f = fixture();
    f.put(statusFileFor("cellar"), digestText(digestFor("cellar")));
    const fleet = fleetOf({ main: f.main, env: f.env });
    expect(fleet.store).toBe(f.remote);
    expect(Object.keys(fleet.projects)).toEqual(["bakery"]);
    expect(fleet.projects.bakery.rows[0]).toMatchObject({ topic: "bakery-1", state: "running" });
    expect(fleet.problems).toEqual([expect.stringContaining("orchard.status.json")]);
    expect(fleet.outside).toEqual(["cellar"]);
    expect(JSON.stringify(fleet.answers?.bakery)).toContain("rye");
    expect(fleet.ranks?.ranks).toMatchObject([{ topic: "bakery-1", order: 1 }]);
    expect(fleet.ledger?.prefs).toMatchObject([{ text: "Bread before cake" }]);
    expect(fleet.budgets?.budgets).toMatchObject([{ account: "crew", lanes: 2 }]);
  });
});
