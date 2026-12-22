// A ship's hold on the landing line (line-hold.ts), its hold child included, on the file seam
// (RISA_LAND_QUEUE_FILE). Projects, branches and machines are fictional.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HubDown, HubOld } from "../store/hub-db.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { standIn } from "../test-support/stand-in.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { JournalDown } from "./journal-store.ts";
import { lineInFile } from "./land-line.ts";
import { main as lineCommand } from "./land-queue-cli.ts";
import { holdLine, hubTooOld } from "./line-hold.ts";
import { settle } from "./ship-settle.ts";

const PROJECT = "galley";
const BRANCH = "release/v1.2.3";
/** A pid above every platform's highest: never alive. */
const DEAD = 2 ** 30;
let file = "";
/** @type {any} */
let line = null;

const edit = (/** @type {string} */ name, /** @type {any} */ args) =>
  lineInFile(file)("landing.edit", { project: PROJECT, edit: name, args });
const branches = () => JSON.parse(readFileSync(file, "utf8")).entries.map((/** @type {any} */ e) => e.branch);
const landing = (/** @type {any} */ extra = {}) =>
  edit("join", { branch: "prd/sample", kind: "land", machine: "other-mac", ...extra });
const hold = async (/** @type {any} */ o = {}) => {
  const env = childEnv({
    PATH: process.env.PATH,
    RISA_LAND_QUEUE_FILE: file,
    RISA_LAND_QUEUE_POLL: "0.05",
    RISA_MACHINE_NAME: "galley-mac",
  });
  line = await holdLine({ project: PROJECT, branch: BRANCH, env, log: () => {}, warn: () => {}, ...o });
  return line;
};

beforeEach(() => {
  file = join(testTempDir("line-hold-"), "queue.json");
  line = null;
});
afterEach(() => line?.end());

it("waits for the landing under way, then keeps even a hot one waiting until it ends", async () => {
  const first = landing();
  let left = false;
  await hold({
    call: (/** @type {string} */ op, /** @type {any} */ args) => {
      if (args?.edit === "commit") expect(left).toBe(true);
      const r = lineInFile(file)(op, args);
      // The ship has seen it isn't the head: the landing ends.
      if (args?.edit === "renew" && !left) left = edit("leave", { id: first.id }).left;
      return r;
    },
  });
  const hot = landing({ branch: "hotfix/oven", hot: true, hotBy: "user" });
  expect(hot.place).toBe(1);
  await line.end();
  expect(edit("renew", { id: hot.id }).place).toBe(0);
  expect(branches()).toEqual(["hotfix/oven"]);
});

it("takes the line again between two phases when its entry is gone", async () => {
  await hold();
  const lost = line.id();
  edit("leave", { id: lost });
  await line.again();
  expect(line.id()).not.toBe(lost);
  expect(landing().place).toBe(1);
});

it("goes on when the hub can't answer between two phases", async () => {
  let down = false;
  /** @type {string[]} */
  const said = [];
  await hold({
    warn: (/** @type {string} */ l) => said.push(l),
    call: (/** @type {string} */ op, /** @type {any} */ args) => {
      // Not a connect failure, so no retry waits here.
      if (down) throw new HubDown("the hub has no such database");
      return lineInFile(file)(op, args);
    },
  });
  down = true;
  await line.again();
  down = false;
  expect(said).toHaveLength(1);
  expect(branches()).toEqual([BRANCH]);
});

it("stops, naming the reason, when it keeps losing the head before it can begin", async () => {
  const refusing = (/** @type {string} */ op, /** @type {any} */ args) =>
    args?.edit === "commit" ? { refused: "a hot landing is" } : lineInFile(file)(op, args);
  await expect(hold({ call: refusing })).rejects.toThrow(/lost the landing line's head/);
  expect(branches()).toEqual([]);
});

it("keeps a dead ship's place for as long as its hook lives", async () => {
  const dir = testTempDir("line-hold-ships-");
  const lock = join(dir, ".lock");
  writeFileSync(lock, `${DEAD} 1.2.3 hook=${standIn().pid}\n`);
  const { id } = edit("join", { branch: BRANCH, kind: "ship", machine: "galley-mac" });
  const ended = lineCommand(
    ["hold", "--id", String(id), "--pid", String(DEAD), "--ships", dir, "--version", "1.2.3"].concat([
      "--project",
      PROJECT,
    ]),
    { env: { RISA_LAND_QUEUE_FILE: file, RISA_LAND_QUEUE_POLL: "0.02" } },
  );
  const early = await Promise.race([ended, new Promise((r) => setTimeout(r, 200, "held"))]);
  expect(early).toBe("held");
  expect(branches()).toEqual([BRANCH]);
  rmSync(lock);
  expect(await ended).toBe(0);
  expect(branches()).toEqual([]);
});

const settling = (/** @type {any} */ o) =>
  settle({
    config: {},
    project: PROJECT,
    main: "/nowhere",
    log: () => {},
    warn: () => {},
    sleep: async () => {},
    queued: async () => [BRANCH],
    ...o,
  });

it("lets a landing already merged finish in the main checkout, then syncs it, before a ship begins", async () => {
  const done = { branch: "prd/old", step: "end", pid: DEAD };
  const live = { branch: "prd/sample", step: "dev-sync", pid: standIn().pid };
  const looks = [[done, live], [done, live], [done]];
  /** @type {string[]} */
  const order = [];
  await settling({
    list: () => {
      order.push("look");
      return looks.shift();
    },
    sync: () => {
      order.push("sync");
      return { ok: true, line: "" };
    },
  });
  expect(order).toEqual(["look", "look", "look", "sync"]);
});

it("doesn't wait for a resumed landing that waits behind the ship itself", async () => {
  const live = { branch: "prd/sample", step: "dev-sync", pid: standIn().pid };
  let synced = 0;
  await settling({
    list: () => [live],
    queued: async () => [BRANCH, "prd/sample"],
    sync: () => ({ ok: Boolean(++synced), line: "" }),
  });
  expect(synced).toBe(1);
});

it("tells a hub too old for the line or for the journal from one that is down", async () => {
  const caught = (/** @type {Promise<unknown>} */ p) =>
    p.then(
      () => expect.fail("passed"),
      (e) => e,
    );
  const failing = (/** @type {Error} */ e) => () => {
    throw e;
  };
  const old = new HubOld(1, 2);
  expect(hubTooOld(await caught(hold({ call: failing(old) })))).toBe(true);
  const journal = new JournalDown("the journal can't be asked", { cause: old });
  expect(hubTooOld(await caught(settling({ list: failing(journal) })))).toBe(true);
  const down = new HubDown("the hub has no such database");
  expect(hubTooOld(await caught(hold({ call: failing(down) })))).toBe(false);
});

it("refuses rather than wait for ever on a landing that doesn't finish", async () => {
  let t = 0;
  const live = { branch: "prd/sample", step: "dev-sync", pid: standIn().pid };
  const ship = settling({ list: () => [live], sync: () => expect.fail("synced"), now: () => (t += 600_000) });
  await expect(ship).rejects.toThrow(/prd\/sample is still finishing/);
});
