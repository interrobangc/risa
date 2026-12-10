// A message waiting for a project whose pickup watcher isn't running (its dispatcher is
// stopped: a drain): `risa messages` runs one pickup pass itself (message-pickup.mjs
// pickupPass), and `message --sent` names the stopped watcher (RISA-2567). A temp bare repo
// stands in for the inbox store, a fake call (op, args) for the hub. The project (sample) and
// machines (alpha, beta) are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { HubDown } from "./store/hub-db.mjs";
import { HOMES_FILE } from "./home.mjs";
import { MARKER_FILE, markerText } from "./store/live-backend.mjs";
import { sentList } from "./message.mjs";
import { pickupPass, watchLockOf } from "./message-pickup.mjs";
import { appendQueue, listMessages, mailboxDir, parseQueue, storeFileFor } from "./messages.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("./message.mjs", import.meta.url));
const FILE = storeFileFor("sample");

/** Project sample on machine alpha, its home; messages on the hub when HUB is true. */
function project(hub = false) {
  const dir = testTempDir("messages-no-watcher-");
  const remote = join(dir, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const main = join(dir, "sample");
  mkdirSync(join(main, ".loops"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, file: "sample.md" } }),
  );
  const machineFile = join(dir, "machine.json");
  writeFileSync(machineFile, JSON.stringify({ repos: [{ path: main }] }));
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Fleet Test",
    GIT_AUTHOR_EMAIL: "fleet@example.invalid",
    GIT_COMMITTER_NAME: "Fleet Test",
    GIT_COMMITTER_EMAIL: "fleet@example.invalid",
    HOME: join(dir, "home"),
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: machineFile,
    RISA_MACHINE_NAME: "alpha",
    RISA_INBOX_STORE: join(dir, "clones"),
    RISA_SESSION: "",
    RISA_SESSION_NAME: "",
    RISA_SESSIONS_DIR: "",
    RISA_MESSAGES_DIR: "",
    RISA_MESSAGES_WATCH: "",
    RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
  };
  const store = storeFor(remote, { env });
  const quiet = () => {};
  store.write(HOMES_FILE, () => `${JSON.stringify({ sample: { machine: "alpha" } })}\n`, "homes", {
    log: quiet,
  });
  if (hub) store.write(MARKER_FILE, () => markerText(["messages"]), "marker", { log: quiet });
  const queue = (/** @type {string} */ id, /** @type {string} */ text) =>
    store.write(FILE, (t) => appendQueue(t, row(id, text), FILE), "queue", { log: quiet });
  const queued = () => parseQueue(storeFor(remote, { env }).read(FILE), FILE).map((m) => m.id);
  const cli = (/** @type {string[]} */ args) =>
    runGroup(process.execPath, [CLI, ...args, "--main", main], { encoding: "utf8", env });
  /** A live watcher: the lock names this (live) test process. */
  const watcherUp = () => writeFileSync(watchLockOf(main), `${process.pid}\n`);
  return { dir, main, env, queue, queued, cli, watcherUp, stateDir: join(dir, "state") };
}

const row = (/** @type {string} */ id, /** @type {string} */ text) => ({
  id,
  from: { project: "other", machine: "beta", session: "backlog" },
  to: "sample",
  text,
  sentAt: new Date().toISOString(),
});

describe("risa messages with no pickup watcher", () => {
  it("picks up the store's queued message itself, once; beside a live watcher it reads as before", () => {
    const p = project();
    p.queue("beta-1-aaaaaa", "the fictional wave is landed");
    p.watcherUp();
    const before = p.cli(["messages"]);
    expect(before.status).toBe(0);
    expect(before.stdout).not.toContain("the fictional wave is landed");
    expect(p.queued()).toEqual(["beta-1-aaaaaa"]);

    writeFileSync(watchLockOf(p.main), "999999999\n");
    const first = p.cli(["messages"]);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("the fictional wave is landed");
    expect(p.queued()).toEqual([]);
    const second = p.cli(["messages"]);
    expect(second.status).toBe(0);
    expect(listMessages(mailboxDir(p.main)).map((m) => m.storeId)).toEqual(["beta-1-aaaaaa"]);
  });

  it("on the hub: files the row and stamps it taken once; a hub that can't serve says so", async () => {
    const p = project(true);
    const rows = [row("beta-1-bbbbbb", "is the fictional wave landed?")];
    /** @type {string[][]} */
    const taken = [];
    let down = false;
    const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
      if (down) throw new HubDown("connection refused");
      if (op === "messages.untaken") {
        const gone = new Set(taken.flat());
        return { records: rows.filter((m) => !gone.has(m.id)), imported: rows.map((m) => m.id) };
      }
      if (op === "messages.taken") {
        taken.push(args.ids);
        return { taken: args.ids.length };
      }
      throw new Error(`fake hub: no ${op}`);
    };
    /** @type {string[]} */
    const err = [];
    const pass = () =>
      pickupPass({ main: p.main, env: p.env, hub, stateDir: p.stateDir, err: (l) => err.push(l) });

    p.watcherUp();
    expect(await pass()).toBeNull();
    expect(taken).toEqual([]);

    writeFileSync(watchLockOf(p.main), "999999999\n");
    await pass();
    await pass();
    expect(taken).toEqual([["beta-1-bbbbbb"]]);
    expect(listMessages(mailboxDir(p.main)).map((m) => m.storeId)).toEqual(["beta-1-bbbbbb"]);
    const filed = err.length;

    rows.push(row("beta-2-cccccc", "and the next one?"));
    down = true;
    expect((await pass())?.hubDown).toBe(true);
    expect(err.length).toBeGreaterThan(filed);
    // Quiet after its first line, the shared hub state still says down: the pass says so again.
    const said = err.length;
    expect((await pass())?.hubDown).toBe(true);
    expect(err.length).toBeGreaterThan(said);
    expect(listMessages(mailboxDir(p.main)).map((m) => m.storeId)).toEqual(["beta-1-bbbbbb"]);
  });
});

describe("message --sent for a project with no pickup watcher", () => {
  it("notes the stopped watcher on a row still queued, and not beside a live one", () => {
    const p = project(true);
    const sent = (/** @type {string} */ id, /** @type {string} */ state) => ({
      record: { ...row(id, id), from: { project: "sample", machine: "alpha", session: null } },
      seq: 1,
      state,
      dropReason: null,
    });
    const hub = (/** @type {string} */ op) => {
      if (op === "messages.sent") return { rows: [sent("h1", "queued"), sent("h2", "delivered")] };
      throw new Error(`fake hub: no ${op}`);
    };
    const opts = {
      main: p.main,
      env: p.env,
      hub,
      log: () => {},
      outbox: join(p.dir, "outbox"),
      stateDir: p.stateDir,
    };
    const notes = () => sentList(opts).rows.map((r) => [r.id, r.note]);
    expect(notes()).toEqual([
      ["h1", expect.any(String)],
      ["h2", null],
    ]);
    p.watcherUp();
    expect(notes()).toEqual([
      ["h1", null],
      ["h2", null],
    ]);
  });
});
