// A ship's hold on the landing line (line-hold.ts), its hold child included, on the file seam
// (RISA_LAND_QUEUE_FILE). Projects, branches and machines are fictional.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { lineInFile } from "./land-line.ts";
import { holdLine } from "./line-hold.ts";

const PROJECT = "galley";
const BRANCH = "release/v1.2.3";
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
