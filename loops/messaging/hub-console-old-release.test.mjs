// The hub a project on v0.34.0 shares, upgraded by this release: that release's own code, with its own
// migrations, still files, takes and reads its messages and its turn log beside phone chat's tables.
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { connect } from "../store/hub-db.ts";
import { unpackRelease } from "../test-support/last-release.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { appendAsk, envelope, pictured, png, said, takeAsk } from "./console-fixture.ts";
import { consoleOps } from "./hub-console.ts";
import { runTurnsOps } from "./hub-run-turns.ts";

const REPO = join(import.meta.dirname, "../..");
const TAG = "v0.34.0";

const SCRIPT = `
const [{ connect }, { OPS }] = await Promise.all([
  import(process.argv[1] + "/loops/store/hub-db.ts"), import(process.argv[1] + "/loops/store/hub-ops.ts")]);
const db = await connect(process.argv[2]);
const entry = { id: "old-1", from: { project: "mill", machine: "pantry", session: "miller" }, to: "bakery",
  text: "the flour is in", sentAt: new Date().toISOString() };
await OPS["messages.sync"](db, { entries: [entry] });
const untaken = await OPS["messages.untaken"](db, { project: "bakery" });
await OPS["messages.taken"](db, { ids: ["old-1"] });
const after = await OPS["messages.untaken"](db, { project: "bakery" });
const turn = { project: "bakery", session: "scout", run: "conversation-of-bakery", n: 0, role: "user", text: "hello" };
const added = await OPS["turns.append"](db, { machine: "galley", turns: [turn] });
const last = await OPS["turns.last"](db, { machine: "galley", ...turn });
const texts = (v) => v.records.map((m) => m.text);
await db.end();
console.log(JSON.stringify({ untaken: texts(untaken), after: texts(after), added, last, console: "console.send" in OPS }));
`;

it(`${TAG} files, takes and reads its messages and turns on a hub with phone chat's tables`, async () => {
  const old = unpackRelease(TAG);
  onTestFinished(() => removeTemp(old));
  const db = ["-c", 'git -C "$1" archive "$2" db | tar -x -C "$3"', "unpack", REPO, TAG, old];
  expect(runGroup("bash", db, { encoding: "utf8" }).status).toBe(0);
  // The old tree has no node_modules of its own.
  runGroup("ln", ["-s", join(REPO, "node_modules"), join(old, "node_modules")], { encoding: "utf8" });
  const hub = await freshHub(testTempDir("old-release-hub"));
  onTestFinished(hub.drop);
  /** What ASK answers on the hub, by this release. @template T @param {(db: import("../store/hub-db.ts").Db) => Promise<T>} ask */
  const here = async (ask) => {
    const now = await connect(hub.url);
    try {
      return await ask(now);
    } finally {
      await now.end();
    }
  };
  const phone = envelope();
  await here(async (now) => {
    await consoleOps["console.switch"](now, { project: "bakery" });
    await consoleOps["console.send"](now, phone);
    await runTurnsOps["run_turns.append"](now, appendAsk("bakery", { entries: [said("e1", "hot")] }));
  });
  const r = runGroup(process.execPath, ["--input-type=module", "-e", SCRIPT, old, hub.url], {
    encoding: "utf8",
    env: childEnv({ PATH: process.env.PATH, RISA_CONFIG: process.env.RISA_CONFIG }),
  });
  expect(r.status, r.stderr).toBe(0);
  expect(JSON.parse(r.stdout)).toEqual({
    untaken: ["the flour is in"],
    after: [],
    added: 1,
    last: 0,
    console: false,
  });
  const { rows } = await here((now) => consoleOps["console.queued"](now, { projects: ["bakery"] }));
  expect(rows.map((q) => q.id)).toEqual([phone.id]);
  const [turns] = await here((now) => now.query("select count(*)::int as n from run_turns"));
  expect(turns.n).toBe(1);
});

const TAKE = `
const [{ connect }, { OPS }] = await Promise.all([
  import(process.argv[1] + "/loops/store/hub-db.ts"), import(process.argv[1] + "/loops/store/hub-ops.ts")]);
const db = await connect(process.argv[2]);
const [text, ask] = JSON.parse(process.argv[3]);
const sent = await OPS["console.send"](db, text);
const got = await OPS["console.take"](db, ask);
await db.end();
console.log(JSON.stringify([sent.state, got]));
`;

it("a courier of v0.63.1, which knows no pictures, gives what was sent before a message with some, and neither that nor what it sent after", async () => {
  const old = unpackRelease("v0.63.1");
  onTestFinished(() => removeTemp(old));
  const files = ["-c", 'git -C "$1" archive "$2" db | tar -x -C "$3"', "unpack", REPO, "v0.63.1", old];
  expect(runGroup("bash", files, { encoding: "utf8" }).status).toBe(0);
  runGroup("ln", ["-s", join(REPO, "node_modules"), join(old, "node_modules")], { encoding: "utf8" });
  const hub = await freshHub(testTempDir("old-release-pictures"));
  onTestFinished(hub.drop);
  const db = await connect(hub.url);
  onTestFinished(() => db.end());
  const m = pictured([png()], { project: "bakery" });
  const before = envelope();
  await consoleOps["console.switch"](db, { project: "bakery" });
  await consoleOps["console.send"](db, before);
  await consoleOps["console.send"](db, { ...m.e, data: m.data });
  /** The old release sends TEXT, then takes. */
  const oldTake = (/** @type {any} */ text) => {
    const args = [old, hub.url, JSON.stringify([text, takeAsk("bakery")])];
    const r = runGroup(process.execPath, ["--input-type=module", "-e", TAKE, ...args], {
      encoding: "utf8",
      env: childEnv({ PATH: process.env.PATH, RISA_CONFIG: process.env.RISA_CONFIG }),
    });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  };
  const [first, second] = [envelope(), envelope()];
  expect(oldTake(first)).toEqual(["queued", { messages: [before] }]);
  expect(oldTake(second)).toEqual(["queued", { messages: [] }]);
  const { messages } = await consoleOps["console.take"](db, takeAsk("bakery", { ready: [m.e.id] }));
  expect(messages).toEqual([m.e, first, second]);
});
