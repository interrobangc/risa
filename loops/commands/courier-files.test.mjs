// The files an agent sends the user, by the courier (messaging's courier-files.ts) with its real facts (`courier-facts.ts`), run files and
// hub. The test writes the conversation file as Claude Code does.
import { readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { sentFile } from "../messaging/console-fixture.ts";
import { sentFilesDir, stage, waiting } from "../messaging/sent-file-store.ts";
import { HubDown } from "../store/hub-db.ts";
import { call, db, hub, machine, soon, useCourierHub } from "../test-support/courier-fixture.ts";
import {
  gate,
  jsonl,
  rowsOf,
  sendsFile,
  talker,
  textsOf,
  typed,
  answer,
} from "../test-support/talk-fixture.ts";

useCourierHub();
const aged = (/** @type {number} */ days) => new Date(Date.now() - days * 86_400_000);
beforeAll(() =>
  db.query("update schema_migrations set applied_at = now() - interval '1 year' where name = 'sent-files'"),
);

const filesOf = (/** @type {any} */ m) =>
  db.query(
    `select f.*, encode(b.bytes, 'escape') as text from fleet_read.sent_files f
     left join fleet_read.sent_file_bytes b using (id) where f.project = $1 order by f.at, f.entry, f.n`,
    [m.project],
  );
const seen = async (/** @type {any} */ m) =>
  (await filesOf(m)).map((/** @type {any} */ f) => [f.name, f.state, f.text]);
/** A file NAME in M's home that holds TEXT: its path. */
function put(/** @type {any} */ m, /** @type {string} */ name, text = `the ${name}`) {
  const path = join(m.home, name);
  writeFileSync(path, text);
  return path;
}
/** FILES' operations through FN, every other as it is. */
const onFiles =
  (/** @type {(op: string, args: any) => unknown} */ fn) =>
  async (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) => {
    if (op === "files.put") await fn(op, args);
    return call(on, op, args);
  };

describe("a file an agent sends", () => {
  it("is on the hub with its line and time, and nothing of it is left here; its path is nowhere there", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("show me")]);
    await m.start();
    await soon(() => textsOf(m)).toEqual(["show me"]);
    const [sends, result] = sendsFile([put(m, "loaf.png"), put(m, "bill.pdf")], { caption: "fresh" });
    // Mostly the two lines come in two reads.
    scout.add(sends);
    scout.add(result, answer("there"));
    await soon(() => seen(m)).toEqual([
      ["loaf.png", "kept", "the loaf.png"],
      ["bill.pdf", "kept", "the bill.pdf"],
    ]);
    const rows = await filesOf(m);
    expect(rows[1]).toMatchObject({
      session: "scout",
      conversation: scout.conversation,
      machine: m.name,
      entry: sends.uuid,
      n: 1,
      caption: "fresh",
    });
    expect(new Date(rows[1].at).toISOString()).toBe(sends.timestamp);
    await soon(() => readdirSync(sentFilesDir(m.env))).toEqual([]);
    expect(JSON.stringify([rows, await rowsOf(m)])).not.toContain(m.home);
    expect(await textsOf(m)).toEqual(["show me", "there"]);
  });

  it("comes once the hub is back, its source long deleted, through a restart too; read again it is one row", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("show me")]);
    const down = onFiles(() => {
      throw new HubDown("nobody answers");
    });
    const first = await m.start({ seam: down });
    const path = put(m, "loaf.png");
    scout.add(...sendsFile([path]));
    await soon(() => waiting(m.env)).toHaveLength(1);
    rmSync(path);
    await soon(() => first.lines.join()).toContain("nobody answers");
    await first.stop();
    expect(await seen(m)).toEqual([]);
    const second = await m.start();
    await soon(() => seen(m)).toEqual([["loaf.png", "kept", "the loaf.png"]]);
    await second.stop();
    // The same conversation in a file of another launch is read from its start.
    await db.query("update run_logs set position = 0 where conversation = $1", [scout.conversation]);
    const third = await m.start();
    await soon(() => third.called).toContain("files.put");
    await soon(() => waiting(m.env)).toEqual([]);
    expect(await seen(m)).toEqual([["loaf.png", "kept", "the loaf.png"]]);
  });

  it("is found in the last line of a file whose writer is gone, and in the file of an older launch", async () => {
    const m = await machine();
    const lines = [typed("show me"), ...sendsFile([put(m, "loaf.png")])];
    await talker(m, "scout", lines);
    const other = join(m.home, "moved.jsonl");
    const sent = jsonl([typed("show me"), ...sendsFile([put(m, "bun.png")])]);
    writeFileSync(other, sent.trimEnd());
    utimesSync(other, new Date(), new Date(Date.now() - 60_000));
    await talker(m, "scout", lines, { launch: "launch-again", transcript: other });
    await m.start();
    await soon(async () => (await seen(m)).map(([name]) => name).sort()).toEqual(["bun.png", "loaf.png"]);
  });

  it("whose put hangs holds up no turn and no take", async () => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("show me")]);
    const { held, open } = gate();
    const courier = await m.start({ seam: onFiles(() => held) });
    scout.add(...sendsFile([put(m, "loaf.png")]));
    await soon(() => courier.called).toContain("files.put");
    scout.add(answer("there"));
    await soon(() => textsOf(m)).toEqual(["show me", "there"]);
    await m.send("is it hot?");
    expect(await scout.take()).toEqual(["is it hot?"]);
    expect(await seen(m)).toEqual([]);
    open();
    await soon(() => seen(m)).toEqual([["loaf.png", "kept", "the loaf.png"]]);
  });

  it.each([
    ["with a fault of its own", () => new Error("no such luck")],
    ["and takes the connection with it", () => new HubDown("it took over 120 s")],
  ])("whose put always fails, %s, holds up no other", async (_, fault) => {
    const m = await machine();
    const scout = await talker(m, "scout", [typed("show me")]);
    const seam = onFiles((_op, args) => {
      if (args.file === "bad.png") throw fault();
    });
    await m.start({ seam });
    scout.add(...sendsFile([put(m, "bad.png"), put(m, "loaf.png")]), ...sendsFile([put(m, "bun.png")]));
    await soon(async () => (await seen(m)).map(([name]) => name).sort()).toEqual(["bun.png", "loaf.png"]);
    expect(waiting(m.env)).toHaveLength(1);
  });

  it("that waited past its days has its row all the same, which says so, and no copy", async () => {
    const m = await machine();
    const loaf = { path: put(m, "loaf.png"), size: 12, sha256: null };
    const who = { project: m.project, name: "scout", machine: m.name, conversation: "talk" };
    const sent = { entry: "e1", at: aged(15).toISOString(), caption: null, files: [loaf] };
    expect(stage(who, sent, m.env)).toEqual([]);
    for (const name of readdirSync(sentFilesDir(m.env)))
      utimesSync(join(sentFilesDir(m.env), name), aged(15), aged(15));
    await m.start();
    await soon(() => seen(m)).toEqual([["loaf.png", "expired", null]]);
    await soon(() => readdirSync(sentFilesDir(m.env))).toEqual([]);
  });

  it("in a project that isn't switched on is neither copied nor put", async () => {
    const m = await machine({ on: false });
    await talker(m, "scout", [typed("show me"), ...sendsFile([put(m, "loaf.png")])]);
    const on = await machine();
    const scout = await talker(on, "scout", [typed("show me"), ...sendsFile([put(on, "bun.png")])]);
    const courier = await m.start();
    await on.start();
    await soon(() => seen(on)).toEqual([["bun.png", "kept", "the bun.png"]]);
    expect(scout.conversation).toContain(on.project);
    expect([waiting(m.env), await seen(m), courier.called.includes("files.put")]).toEqual([[], [], false]);
  });
});

describe("the courier", () => {
  it("drops a copy past its days with nobody sending anything", async () => {
    const m = await machine();
    const old = sentFile(m.project);
    await call(db, "files.put", old);
    await db.query("update sent_files set at = $2 where entry = $1", [old.entry, aged(15)]);
    const copies = () =>
      db.query("select 1 from sent_file_bytes b join sent_files f using (id) where f.entry = $1", [
        old.entry,
      ]);
    expect(await copies()).toHaveLength(1);
    await m.start();
    await soon(copies).toEqual([]);
    expect((await filesOf(m))[0].state).toBe("expired");
  });

  it("gives a file's calls 120 seconds however low the limit is set, and the others theirs", async () => {
    const m = await machine();
    m.env.RISA_HUB_QUERY_SECS = "7";
    /** @type {string[]} */
    const limits = [];
    const connectTo = async (/** @type {any[]} */ ...[, { env }]) => {
      limits.push(env.RISA_HUB_QUERY_SECS);
      return { ...db, end: async () => {}, abort: undefined };
    };
    expect(hub.url).toBe(m.env.RISA_HUB_URL);
    await m.start({ connectTo: /** @type {any} */ (connectTo) });
    await soon(() => [...limits].sort()).toEqual(["120", "7"]);
  });
});
