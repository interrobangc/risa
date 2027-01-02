// `risa tidy` and the files agents sent the user (files-in-chat, RISA-6387): what it lists and removes in a temp home and
// on one freshHub, and with a hub that can't be reached. Each step ends its connection before the next, as a PGlite
// folder opens in one process at a time.
import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { tidy } from "../build/tidy.ts";
import { sentFile, switchedProject } from "../messaging/console-fixture.ts";
import { sentFileId } from "../messaging/hub-sent-files.ts";
import { sentFilesDir, stage } from "../messaging/sent-file-store.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { act } from "./tidy-acts.ts";
import { collectSentFiles } from "./tidy-sources-machine.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const NOTHING = { safe: [], ask: [], kept: [] };

let dir = "";
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
beforeAll(async () => {
  dir = tempDir("tidy-sent-files-");
  hub = await freshHub(join(dir, "hub"));
});
afterAll(async () => {
  await hub?.drop();
  removeTemp(dir);
});

/** FN over a connection of its own. */
async function onHub(/** @type {(db: any) => Promise<any>} */ fn) {
  const db = await connect(hub.url);
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

/** A home on the hub at URL where files wait since 1, 15 and 31 days, and one was cut short. */
function home(/** @type {string} */ url) {
  const HOME = testTempDir("tidy-sent-files-home-");
  const env = childEnv({ HOME, RISA_MACHINE_CONFIG: join(HOME, "machine.json"), RISA_HUB_URL: url });
  const loaf = join(HOME, "loaf.png");
  writeFileSync(loaf, "a loaf");
  const who = { project: "bakery", name: "scout", machine: "galley", conversation: "talk" };
  const at = (/** @type {string} */ name) => join(sentFilesDir(env), name);
  const age = (/** @type {string} */ path, /** @type {number} */ ms) =>
    utimesSync(path, new Date(Date.now() - ms), new Date(Date.now() - ms));
  const waits = (/** @type {number} */ days) => {
    const entry = `sent-${days}`;
    const files = [{ path: loaf, size: null, sha256: null }];
    stage(who, { entry, at: new Date().toISOString(), caption: null, files }, env);
    const id = sentFileId({ ...who, entry, n: 0 });
    const [data, json] = [at(`${id}.data`), at(`${id}.json`)];
    for (const path of [data, json]) age(path, days * DAY);
    return { data, json };
  };
  const [young, old, oldest] = [waits(1), waits(15), waits(31)];
  const half = at(`${"0".repeat(32)}.data.0a1b.part`);
  writeFileSync(half, "x");
  age(half, 2 * HOUR);
  return { env, goes: [old.data, oldest.data, oldest.json, half], stays: [young.data, young.json, old.json] };
}

it(
  "lists and removes what is past its days here and on the hub, and never what waits or is kept",
  async () => {
    const { env, goes, stays } = home(hub.url);
    const [kept] = await onHub(async (db) => {
      const project = await switchedProject(db);
      const files = [sentFile(project), sentFile(project)];
      for (const file of files) await OPS["files.put"](db, file);
      const past = "update sent_files set at = now() - interval '15 days' where id = $1";
      await db.query(past, [sentFileId(files[1])]);
      return files;
    });
    const found = tidy({ sentFiles: collectSentFiles({ env }) });
    expect(found.kept).toEqual([]);
    const here = found.safe.filter((f) => f.kind === "sent-file").map((f) => f.target);
    expect(here.sort()).toEqual([...goes].sort());
    expect(found.safe.filter((f) => f.kind === "sent-file-copies")).toHaveLength(1);

    expect(act(found.safe, dir, [], env)).toBe(0);
    expect(goes.filter((p) => existsSync(p))).toEqual([]);
    expect(stays.filter((p) => !existsSync(p))).toEqual([]);
    const left = await onHub((db) => db.query("select id from sent_file_bytes"));
    expect(left).toEqual([{ id: sentFileId(kept) }]);
    expect(tidy({ sentFiles: collectSentFiles({ env }) })).toEqual(NOTHING);
  },
  scaledWait(60_000),
);

it("cleans the folder with the hub down, and says that its side is unread; with no hub it says nothing", () => {
  const { env, goes, stays } = home(DEAD);
  const { safe, kept } = tidy({ sentFiles: collectSentFiles({ env }) });
  expect(kept).toMatchObject([{ kind: "sent-file", target: expect.stringContaining("hub") }]);
  expect(act(safe, dir, [], env)).toBe(0);
  expect(goes.filter((p) => existsSync(p))).toEqual([]);
  expect(stays.filter((p) => !existsSync(p))).toEqual([]);
  expect(tidy({ sentFiles: collectSentFiles({ env: { ...env, RISA_HUB_URL: "" } }) })).toEqual(NOTHING);
});
