// An item that carries an order of the user's never waits in a topic on hold (topic-facts.ts), whichever
// command would put it there; putting a topic on hold lists those in it and is never refused. On files:
// what the filing queue does with one is tick-read.test.mjs's.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../loops/config/config.ts";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { inProcess } from "../loops/test-support/in-process.ts";
import { runShort, testTempDir } from "../loops/test-support/test-temp.mjs";
import { runBacklog } from "./door.ts";

const { inbox: _inbox, ...OWN } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
const item = (/** @type {number} */ n, /** @type {string} */ status, /** @type {string} */ prd) =>
  `### B-${n} · bug · Item ${n}\n\n- status: ${status}\n- prd: ${prd}\n- owner:\n- commit:\n\n`;
const TEXT = [
  "# Backlog\n\n## PRDs\n",
  "| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |",
  "| `jam` | hold | — | — | held |\n| `tea` | — | — | — | open |\n",
  "## Items\n",
  // B-1, B-3, B-4 and B-6 carry an order.
  item(1, "triaged", "tea") + item(2, "triaged", "tea") + item(3, "landed", "jam"),
  item(4, "triaged", "jam") + item(5, "landed", "jam") + item(6, "inbox", ""),
].join("\n");

/** @type {string} */ let main;
/** @type {number} */ let asked;
/** @type {() => { items: ReadonlyMap<string, any[]>, unread: string[] }} */ let orders;
const file = () => readFileSync(join(main, OWN.paths.backlog), "utf8");
/** B-N's status and topic. */
const at = (/** @type {number} */ n) =>
  new RegExp(`### B-${n} .*\\n\\n- status: (.*)\\n- prd: ?(.*)\\n`).exec(file())?.slice(1);
const git = (/** @type {string[]} */ ...a) =>
  expect(
    runShort("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]).status,
  ).toBe(0);

/** `backlog ARGV` in the project. */
const run = (/** @type {string[]} */ ...argv) => {
  const env = {
    ...process.env,
    RISA_CONFIG: join(main, "risa.json"),
    BACKLOG_BY: "keeper",
    BACKLOG_PICKUP: "off",
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const config = loadConfig({ path: join(main, "risa.json"), env });
  const orderItems = () => (asked++, orders());
  return inProcess(async () => (await runBacklog({ config, argv, env, here: main, orderItems })).end(), {
    env,
    cwd: main,
  });
};

beforeEach(() => {
  main = testTempDir("held-orders-");
  asked = 0;
  orders = () => ({
    items: new Map([1, 3, 4, 6].map((n) => [`B-${n}`, [{ project: "pond", lead: `Order ${n}` }]])),
    unread: [],
  });
  git("init", "-q", "-b", "dev");
  writeFileSync(join(main, "risa.json"), JSON.stringify(OWN));
  mkdirSync(join(main, "plans"), { recursive: true });
  writeFileSync(join(main, OWN.paths.backlog), TEXT);
  git("add", ".");
  git("commit", "-q", "-m", "init");
});

describe("an item that carries an order", () => {
  it("isn't moved into a held topic, and is into one that isn't; another item goes into either", async () => {
    const before = file();
    const refused = await run("set", "B-1", "prd=jam");
    expect(refused).toMatchObject({ status: 1, stdout: "" });
    expect(refused.stderr).toContain('B-1 carries an order of the user\'s (pond: "Order 1")');
    expect(file()).toBe(before);
    expect((await run("set", "B-6", "status=triaged", "prd=tea")).status).toBe(0);
    expect((await run("set", "B-2", "prd=jam")).status).toBe(0);
    expect(at(2)).toEqual(["triaged", "jam"]);
  });

  it("isn't reopened in one: refused, or in the inbox where the caller takes that", async () => {
    const before = file();
    for (const more of [[], ["--prd", "jam"]]) {
      const r = await run("reopen", "B-3", "--why", "again", ...more);
      expect(r.status, r.stderr).toBe(1);
      expect(file()).toBe(before);
    }
    expect((await run("reopen", "B-5", "--why", "again")).status).toBe(0);
    expect(at(5)).toEqual(["triaged", "jam"]);
    expect((await run("reopen", "B-3", "--why", "again", "--or-inbox", "yes")).status).toBe(0);
    expect(at(3)).toEqual(["inbox", ""]);
  });

  it("isn't made waiting in one by a status or a wait alone; one waiting there already is still changed", async () => {
    const before = file();
    for (const pair of ["status=triaged", "waits=B-2"])
      expect((await run("set", "B-3", pair)).status, pair).toBe(1);
    expect(file()).toBe(before);
    expect((await run("set", "B-4", "status=in-progress", "--note", "seen")).status).toBe(0);
    expect(at(4)).toEqual(["in-progress", "jam"]);
  });

  it("isn't told from another while a project can't be read: neither goes in, and the refusal names it", async () => {
    orders = () => ({ items: new Map(), unread: ["hill's preferences (gone)"] });
    const before = file();
    for (const args of [
      ["set", "B-2", "prd=jam"],
      ["reopen", "B-5", "--why", "again"],
    ]) {
      const r = await run(...args);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("hill's preferences (gone)");
    }
    expect(file()).toBe(before);
    expect((await run("set", "B-6", "status=triaged", "prd=tea")).status).toBe(0);
    const held = await run("prd", "set", "tea", "flags+=hold");
    expect(held.status).toBe(0);
    expect(held.stderr).toContain("hill's preferences (gone)");
  });

  it("is looked for only where a topic is on hold", async () => {
    await run("set", "B-1", "status=in-progress");
    await run("set", "B-2", "prd=tea");
    await run("list");
    expect(asked).toBe(0);
  });
});

describe("a topic put on hold", () => {
  it("lists the waiting items in it that carry an order beside its answer, and once", async () => {
    const r = await run("prd", "set", "tea", "flags+=hold");
    expect(r).toMatchObject({ status: 0, stdout: "updated tea\n" });
    expect(r.stderr.match(/B-\d+/g)).toEqual(["B-1"]);
    expect((await run("prd", "set", "tea", "notes=still held")).stderr).toBe("");
    const added = await run("prd", "add", "bread", "flags=hold");
    expect(added).toMatchObject({ status: 0, stderr: "" });
  });

  it("is held though the orders can't be read, which is said", async () => {
    orders = () => {
      throw new Error("no store");
    };
    const r = await run("prd", "set", "tea", "flags+=hold");
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("no store");
    expect(file()).toMatch(/`tea` \| hold/);
  });
});
