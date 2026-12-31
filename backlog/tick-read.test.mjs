// The reads made in a caller's process (tick-read.ts), on a project on the hub: they start no
// process but git's, and a close-out's runs share what they find for the caller to send. What each
// gives is the command's own: blocked.test.mjs and loops/commands/backlog-front.test.mjs compare them.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { expect, it, onTestFinished, vi } from "vitest";
import { loadConfig } from "../loops/config/config.ts";
import { withDeadline } from "../loops/shared/deadline.ts";
import { storeFor } from "../loops/store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { testTempDir } from "../loops/test-support/test-temp.mjs";
import { listedItems } from "./command-items.ts";
import { heldText } from "./questions.ts";
import { newRun } from "./run.ts";
import { backlogTexts, current } from "./storage/homes.ts";
import { ON_HUB } from "./storage/store-home.ts";
import { markRefused, markTold, unfiled } from "./storage/queue.ts";
import { changeOf } from "./storage/write.ts";
import { closeOut, heldTopics, sliceRead, tickRead, topicItems } from "./tick-read.ts";
import {
  backlog,
  call,
  entry,
  envOf,
  git,
  hubItems,
  put,
  side,
  useQueueFixture,
} from "./test-backlog-queue-fixture.mjs";

useQueueFixture("tick-read-");

/** No item carries an order. */
const orderItems = () => ({ items: new Map(), unread: [] });

/** The programs this process starts from now on, by name; what the synchronous ones print goes to OUT, each one's time to LIMITS. */
function programs(/** @type {string[]} */ out = [], /** @type {number[]} */ limits = []) {
  const cp = createRequire(import.meta.url)("node:child_process");
  /** @type {Set<string>} */
  const seen = new Set();
  for (const name of ["execFileSync", "spawnSync", "spawn", "execFile", "fork"]) {
    const real = cp[name];
    cp[name] = (/** @type {any[]} */ ...a) => {
      seen.add(name === "fork" ? "fork" : String(a[0]));
      limits.push(a[2]?.timeout ?? Infinity);
      const r = real(...a);
      if (name === "execFileSync") out.push(String(r));
      return r;
    };
    onTestFinished(() => {
      cp[name] = real;
      syncBuiltinESMExports();
    });
  }
  syncBuiltinESMExports();
  return seen;
}

it("starts no process but git, for every read and a sweep", () => {
  const env = envOf();
  const config = loadConfig({ path: side.config, env });
  const given = { env, orderItems, planned: () => ["garden"], areas: () => null };
  put(side.queue, entry(["set", "B-2", "status=in-progress"]));
  put(side.queue, entry(["set", "B-1", "prd=gone"]));
  const seen = programs();

  const tick = tickRead(config, side.dir, { ...given, fetch: true, digest: true });
  expect(tick.rows.map((r) => [r.topic, r.state])).toContainEqual(["garden", "planned"]);
  expect(tick.items.map((i) => i.id)).toEqual(["B-1", "B-2", "B-3"]);
  expect(sliceRead(config, side.dir, "garden", given).items?.map((i) => i.id)).toEqual(["B-2", "B-3"]);

  const close = closeOut(config, side.dir, given);
  try {
    expect(close.rows()).toHaveLength(2);
    expect(close.sweep("garden")).toEqual(["B-2"]);
    expect(close.items("garden").find((i) => i.id === "B-2")?.status).toBe("landed");
    // Found by each of the three runs, given once.
    expect(close.notices().map((n) => n.ids)).toEqual([["f2"]]);
    expect(close.notices()).toEqual([]);
  } finally {
    close.drop();
  }
  expect([...seen]).toEqual(["git"]);
  expect(hubItems().find((/** @type {any} */ i) => i.id === "B-2").status).toBe("landed");
});

it("gives each git call of a topic's items no more than its caller's time has left (RISA-5694)", () => {
  // A clone this process has not read yet, so that nothing of it is cached.
  const clones = testTempDir("tick-read-clones-");
  cpSync(side.clones, clones, { recursive: true });
  const env = { ...envOf(), RISA_INBOX_STORE: clones };
  const config = loadConfig({ path: side.config, env });
  /** @type {number[]} */
  const limits = [];
  programs([], limits);
  const most = (/** @type {() => unknown} */ read) => {
    limits.length = 0;
    withDeadline(25_000, read);
    expect(limits).not.toEqual([]);
    return Math.max(...limits);
  };
  expect(most(() => topicItems(config, side.dir, "garden", { env, orderItems }))).toBeLessThanOrEqual(25_000);
});

/** The rows of RUN, as `list --json` prints them, less the archived. */
const listed = (/** @type {any} */ config, /** @type {any} */ env, /** @type {string} */ prd) =>
  listedItems(newRun(config, { env, orderItems, here: side.dir, warn: () => {} }), { all: true, prd })
    .filter((/** @type {any} */ i) => !i.archived)
    .map(({ notes: _notes, ...i }) => i);

/**
 * The fixture's project with its backlog in HOME: garden has an item in the trunk by its commit and not yet
 * archived, an archived one, and an open one.
 */
function projectOn(/** @type {"hub" | "store" | "trunk"} */ home) {
  const env = envOf();
  const commit = git(side.dir, "rev-parse", "--short", "HEAD");
  const { rev, items } = call("backlog.read", { project: "sample", archived: true });
  const at = (/** @type {number} */ n) => items.find((/** @type {any} */ i) => i.n === n);
  const landed = { ...at(2), status: "landed", commit, owner: "keeper", notes: "- 2026-11-20: cut" };
  const leak = { ...at(2), n: 4, id: "B-4", title: "Hose leaks", type: "bug" };
  const put = [landed, { ...at(3), status: "dropped", archived: true }, leak];
  expect(call("backlog.write", { project: "sample", rev, put }).ok).toBe(true);
  if (home === "hub") return { env, config: loadConfig({ path: side.config, env }) };

  const now = backlogTexts(loadConfig({ path: side.config, env }).config, side.dir, { env, orderItems });
  const texts = [now.backlog, now.archive];
  const raw = JSON.parse(readFileSync(side.config, "utf8"));
  if (home === "trunk") {
    delete raw.inbox;
    const paths = loadConfig({ path: side.config, env }).config.paths;
    [paths.backlog, paths.archive].forEach((p, i) => {
      mkdirSync(join(side.dir, p, ".."), { recursive: true });
      writeFileSync(join(side.dir, p), texts[i] ?? "");
    });
  } else {
    raw.inbox.repo = join(side.root, "t", "files.git");
    git(side.root, "init", "-q", "--bare", raw.inbox.repo);
    storeFor(raw.inbox.repo, { env }).writeFiles(
      ["sample/backlog.md", "sample/backlog-archive.md"],
      () => ({ "sample/backlog.md": texts[0], "sample/backlog-archive.md": texts[1] }),
      "seed",
      { log: () => {} },
    );
  }
  writeFileSync(side.config, JSON.stringify(raw));
  return { env, config: loadConfig({ path: side.config, env }) };
}

it.each(/** @type {const} */ (["hub", "store", "trunk"]))(
  "a topic's items are the list's without the archived, a finished one among them, on the %s",
  (home) => {
    const { env, config } = projectOn(home);
    const want = listed(config, env, "garden");
    const seen = programs();
    const { items } = topicItems(config, side.dir, "garden", { env, orderItems });
    expect([...seen].filter((p) => p !== "git")).toEqual([]);
    expect(items).toEqual(want);
    expect(items.map((i) => [i.id, i.owner])).toEqual([
      ["B-2", "keeper"],
      ["B-4", ""],
    ]);
    expect(items[0].status).not.toBe("in-progress");
  },
);

it("a tick that wants no archived item gives the same rows and items", () => {
  const { env, config } = projectOn("hub");
  const given = { env, orderItems, planned: () => ["garden"], areas: () => null };
  const read = (/** @type {any} */ how) => tickRead(config, side.dir, { ...given, ...how });
  expect(read({ open: true })).toEqual(read({}));
  // The digest needs the archive's ids, whoever asks.
  const digest = read({ open: true, digest: true });
  expect(digest).toEqual(read({ digest: true }));
  expect(digest.closed).toContain("B-3");
});

it("an After on an archived topic is met without the archived items read", () => {
  const env = envOf();
  const read = () => call("backlog.read", { project: "sample", archived: true });
  const { rev, topics, archivePreamble } = read();
  const done = { ...topics[1], topic: "shed", after: [], hot: [], pos: 0, archived: true };
  const garden = { ...topics[1], after: ["shed"] };
  call("backlog.write", {
    project: "sample",
    rev,
    put: [],
    drop: [],
    topics: [topics[0], garden, done],
    archivePreamble: archivePreamble ?? "# Archive\n",
  });
  const config = loadConfig({ path: side.config, env });
  const { rows } = tickRead(config, side.dir, {
    env,
    orderItems,
    planned: () => [],
    areas: () => null,
    open: true,
  });
  expect(rows.find((r) => r.topic === "garden")?.after).toEqual([]);
});

it("the topics on hold come without the done ones", () => {
  const env = envOf();
  const { rev, topics } = call("backlog.read", { project: "sample", archived: true });
  const held = { date: "2026-12-01", why: "the frost" };
  const [fixes, garden] = topics;
  call("backlog.write", {
    project: "sample",
    rev,
    put: [],
    drop: [],
    topics: [
      { ...fixes, flags: ["standing"] },
      { ...garden, flags: ["hold"], held },
      { ...garden, topic: "pond", pos: 2, flags: ["hold", "done"], held },
    ],
  });
  const asked = vi.spyOn(Worker.prototype, "postMessage");
  onTestFinished(() => asked.mockRestore());
  const got = heldTopics(loadConfig({ path: side.config, env }), side.dir, { env, orderItems });
  expect(got.held.map((r) => [r.topic, heldText(r)])).toEqual([["garden", "2026-12-01: the frost"]]);
  expect(got.notices).toEqual([]);
  const reads = asked.mock.calls.map(([m]) => m.ask).filter((a) => a?.op === "backlog.read");
  expect(reads.map((a) => a.args.items)).toEqual([false]);
});

it("a narrowed read leaves the frozen files unread, and the tick still says one changed", () => {
  const env = envOf();
  const files = {
    "sample/backlog.md": "# Frozen and changed\n",
    [`sample/${ON_HUB}`]: JSON.stringify({ v: 1, backlog: "0".repeat(64), archive: null }),
  };
  storeFor(side.remote, { env }).writeFiles(Object.keys(files), () => files, "an older release", {
    log: () => {},
  });
  const config = loadConfig({ path: side.config, env });
  /** @type {string[]} */
  const out = [];
  programs(out);
  // A refused filing stays in the queue for days, with nothing to file (RISA-5272).
  put(side.queue, entry(["set", "B-1", "prd=gone"]));
  markRefused(side.queue, 1, "no such topic", Date.now());
  markTold(side.queue, [1]);
  expect(topicItems(config, side.dir, "garden", { env, orderItems }).items).toHaveLength(2);
  expect(out.join("")).not.toContain("Frozen and changed");
  const given = { env, orderItems, planned: () => [], areas: () => null };
  const { notices } = tickRead(config, side.dir, { ...given, fetch: true, open: true });
  expect(notices.map((n) => n.ids)).toEqual([[expect.stringMatching(/^backlog:/)]]);
});

it("the held topics come from the table alone where the backlog is a file, whatever its items are (RISA-5273)", () => {
  const main = testTempDir("tick-read-file-");
  git(main, "init", "-q", "-b", "dev");
  const config = join(main, "risa.json");
  const { inbox: _inbox, ...own } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(config, JSON.stringify(own));
  const item = "### B-1 · bug · Lid sticks\n\n- status: triaged\n- prd: jam\n\n";
  mkdirSync(join(main, "plans"));
  writeFileSync(
    join(main, own.paths.backlog),
    `# Backlog\n\n${own.backlog?.prdsHeading ?? "## PRDs"}\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`jam\` | hold | — | — | small |\n\n## Items\n\n${item}${item}`,
  );
  const env = { ...process.env, RISA_CONFIG: config };
  expect(
    heldTopics(loadConfig({ path: config, env }), main, { env, orderItems }).held.map((r) => r.topic),
  ).toEqual(["jam"]);
});

it("a write refuses a copy that holds only some items", () => {
  const { env, config } = projectOn("hub");
  const run = newRun(config, { env, orderItems, here: side.dir, warn: () => {} });
  const change = { tool: "note", describe: { ids: [], text: "x" }, change: () => "changed" };
  const on = (/** @type {any} */ wanted) =>
    changeOf(run, change, current(run, { fetch: false, wanted }), { trunk: null }).result;
  for (const wanted of ["open", "none", { prd: "garden" }])
    expect(() => on(wanted)).toThrow(/never written from/);
  expect([on("all"), on(undefined)]).toEqual(["changed", "changed"]);
});

it("a queued move a command can't judge is left, with what follows it, for one that can (RISA-5891)", async () => {
  expect((await backlog(["prd", "set", "garden", "flags+=hold"])).status).toBe(0);
  const env = envOf();
  const config = loadConfig({ path: side.config, env });
  const n = put(side.queue, entry(["set", "B-1", "prd=garden"]));
  const after = put(side.queue, entry(["set", "B-2", "status=in-progress"]));
  const now = () => Object.fromEntries(hubItems().map((/** @type {any} */ i) => [i.id, i]));
  const before = now();
  const untold = () => ({ items: new Map(), unread: ["the orders"], elsewhere: true });
  expect(topicItems(config, side.dir, "garden", { env, orderItems: untold }).notices).toEqual([]);
  expect(now()).toEqual(before);
  expect(unfiled(side.queue).map((e) => e.n)).toEqual([n, after]);
  expect(topicItems(config, side.dir, "garden", { env, orderItems }).notices).toEqual([]);
  expect([now()["B-1"].prd, now()["B-2"].status]).toEqual(["garden", "in-progress"]);
  expect(unfiled(side.queue)).toEqual([]);
});

it("a queued move of an item that carries an order into a held topic is refused by the read that files it", async () => {
  expect((await backlog(["prd", "set", "garden", "flags+=hold"])).status).toBe(0);
  const env = envOf();
  const config = loadConfig({ path: side.config, env });
  put(side.queue, entry(["set", "B-1", "prd=garden"]));
  put(side.queue, entry(["set", "B-2", "status=in-progress"]));
  const carried = () => ({ items: new Map([["B-1", [{ project: "pond", lead: "One pass" }]]]), unread: [] });
  const { notices } = topicItems(config, side.dir, "garden", { env, orderItems: carried });
  expect(notices.map((n) => n.ids)).toEqual([["f1"]]);
  expect(notices[0]?.text).toContain("One pass");
  const now = Object.fromEntries(hubItems().map((/** @type {any} */ i) => [i.id, i]));
  expect([now["B-1"].prd, now["B-2"].status]).toEqual(["fixes-x", "in-progress"]);
});
