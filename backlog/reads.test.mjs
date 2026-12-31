// Backlog's reads for other areas (reads.ts, through the door): the same rows and items from each
// home, files on the trunk, the git store and the hub, on the config handed in. A temp bare repo
// stands in for the store and a database on the test Postgres for the hub; all of it is fictional.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { loadConfig } from "../loops/config/config.ts";
import { SAMPLE_CONFIG } from "../loops/sample-project/repo.mjs";
import { connect } from "../loops/store/hub-db.ts";
import { OPS } from "../loops/store/hub-ops.ts";
import { hubCall } from "../loops/store/hub.ts";
import { ageClone } from "../loops/test-support/private-store-fixture.mjs";
import { freshHub } from "../loops/test-support/test-hub.ts";
import { runGroup, testTempDir } from "../loops/test-support/test-temp.mjs";
import { put, queueDir } from "./storage/queue.ts";
import { toRows } from "./storage/rows.ts";
import {
  hubStatuses,
  newInboxLines,
  onHub,
  openTopics,
  openTopicsOn,
  readBacklog,
  stillQueued,
  subjectIds,
  topicState,
  unfiledEntries,
} from "./door.ts";
import { cloneName } from "../loops/store/private-store-read.ts";
import { storeFor } from "../loops/store/private-store-write.ts";
import { FORM } from "./test-form.mjs";

const table = (/** @type {string[]} */ ...rows) =>
  [
    "## PRDs",
    "",
    "| PRD | Flags | After | Hot files | Doc and notes |",
    "| --- | ----- | ----- | --------- | ------------- |",
    ...rows,
  ].join("\n");
const item = (/** @type {string} */ id, /** @type {string} */ status, prd = "", note = "") =>
  [
    `### ${id} · bug · Task ${id}`,
    "",
    `- status: ${status}`,
    `- prd: ${prd}`.trimEnd(),
    "- owner:",
    "- commit:",
    ...(note ? ["", note] : []),
  ].join("\n");
const doc = (/** @type {string} */ head, /** @type {string} */ rows, /** @type {string[]} */ ...items) =>
  [head, "", rows, "", "## Items", "", items.join("\n\n"), ""].join("\n");

const BACKLOG = doc(
  "# Backlog",
  table(
    "| `garden` | hold (2026-01-02: frost) | `shed` | `beds/` | the beds |",
    "| `orchard` | done | — | — | — |",
    "| `pond` | — | `garden`, `shed` | — | — |",
  ),
  item("B-1", "triaged", "garden"),
  item("B-2", "in-progress"),
);
const ARCHIVE = doc("# Backlog archive", table("| `shed` | done | — | — | — |"), item("B-3", "live", "shed"));

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let remote;
/** @type {Record<string, string | undefined>} */ let env;

/** The sample's config with CHANGE made to it. */
const configWith = (/** @type {(raw: any) => void} */ change) => {
  const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  delete raw.inbox;
  raw.backlog = { idPrefix: "B", prdsHeading: "## PRDs" };
  change(raw);
  const path = join(root, "cfg.json");
  writeFileSync(path, JSON.stringify(raw));
  return loadConfig({ path }).config;
};
const trunk = () =>
  configWith((raw) => {
    raw.paths = { ...raw.paths, backlog: "work/tasks.md", archive: "work/old-tasks.md" };
  });
const planning = () =>
  configWith((raw) => {
    raw.inbox = { repo: remote, planning: true };
  });
const onTrunk = (backlog = BACKLOG, archive = ARCHIVE) => {
  mkdirSync(join(main, "work"), { recursive: true });
  writeFileSync(join(main, "work/tasks.md"), backlog);
  if (archive) writeFileSync(join(main, "work/old-tasks.md"), archive);
};
const inStore = (/** @type {Record<string, string>} */ files) =>
  storeFor(remote, { env }).writeFiles(Object.keys(files), () => files, "seed", { log: () => {} });

beforeEach(() => {
  root = testTempDir("backlog-reads-");
  main = join(root, "main");
  mkdirSync(main);
  remote = join(root, "store.git");
  expect(runGroup("git", ["init", "-q", "--bare", remote]).status).toBe(0);
  env = {
    ...process.env,
    RISA_INBOX_STORE: join(root, "clones"),
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
});

/** What a read of the whole backlog gives, cut to what the cases tell apart. */
const seen = (/** @type {ReturnType<typeof readBacklog>} */ r) => ({
  topics: r.topics().map((t) => [t.topic, t.flags, t.held?.why, t.after]),
  items: r.items().map((i) => [i.id, i.status, i.prd]),
  archived: [r.archivedTopics().map((t) => t.topic), r.archivedItems().map((i) => i.id)],
});
const WHOLE = {
  topics: [
    ["garden", ["hold"], "frost", ["shed"]],
    ["orchard", ["done"], undefined, []],
    ["pond", [], undefined, ["garden", "shed"]],
  ],
  items: [
    ["B-1", "triaged", "garden"],
    ["B-2", "in-progress", ""],
  ],
  archived: [["shed"], ["B-3"]],
};
const OPEN = [
  { topic: "garden", after: [] },
  { topic: "pond", after: ["garden"] },
];

describe("readBacklog", () => {
  it("gives the rows and items of the config's own files on the trunk, the archive only when asked", () => {
    onTrunk();
    const config = trunk();
    expect(seen(readBacklog(config, main, { archived: true }))).toEqual(WHOLE);
    expect(seen(readBacklog(config, main))).toEqual({ ...WHOLE, archived: [[], []] });
    expect(openTopics(config, main)).toEqual(OPEN);
    expect(onHub(config)).toBe(false);
  });

  it("gives the same from the git store, a write seen at the next fetch", () => {
    const config = planning();
    inStore({ "sample/backlog.md": BACKLOG, "sample/backlog-archive.md": ARCHIVE });
    expect(seen(readBacklog(config, main, { archived: true, env }))).toEqual(WHOLE);
    expect(openTopics(config, main, { env })).toEqual(OPEN);
    const elsewhere = { ...env, RISA_INBOX_STORE: join(root, "clones-b") };
    storeFor(remote, { env: elsewhere }).write(
      "sample/backlog.md",
      (t) => `${t}\n${item("B-9", "triaged")}\n`,
      "another machine's",
      { log: () => {} },
    );
    const count = (fetch) => readBacklog(config, main, { env, fetch }).items().length;
    expect(count(false)).toBe(2);
    expect(count(true)).toBe(3);
  });

  it("gives the same from the hub, for a project moved there", async () => {
    const config = planning();
    inStore({ "sample/backlog-on-hub.json": '{ "v": 1 }\n' });
    const { url, drop } = await freshHub(join(root, "hub"));
    onTestFinished(drop);
    const db = await connect(url);
    try {
      await OPS["backlog.import"](db, {
        project: "sample",
        ...toRows(FORM, { backlog: BACKLOG, archive: ARCHIVE }),
      });
      await OPS["backlog.confirm"](db, { project: "sample" });
    } finally {
      await db.end();
    }
    const there = { ...env, RISA_HUB_URL: url };
    expect(seen(readBacklog(config, main, { archived: true, env: there }))).toEqual(WHOLE);
    /** @type {any[]} */
    const reads = [];
    const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
      const r = hubCall(op, args, { env: /** @type {any} */ (there) });
      reads.push([op, r.items.length, r.topics.length]);
      return r;
    };
    // The topics come without the items, in one read (RISA-5323).
    expect(openTopics(config, main, { env: there, hub })).toEqual(OPEN);
    expect(reads).toEqual([["backlog.read", 0, 4]]);
    // Another project's reader, by its name alone (RISA-5754): the archived ones too.
    const all = readBacklog(config, main, { archived: true, env: there });
    const known = [...all.items(), ...all.archivedItems()].map(
      (i) =>
        /** @type {const} */ ([
          Number(i.id.split("-")[1]),
          { status: i.status, commit: i.commit || null },
        ]),
    );
    const statuses = hubStatuses("sample", [...known.map(([n]) => n), 999], { env: there });
    expect(statuses).toEqual(new Map(known));
    expect(hubStatuses("elsewhere", [1], { env: there })).toBeNull();
    // A loop's own connection: the same answer, in one call.
    const held = await connect(url);
    onTestFinished(() => held.end());
    /** @type {any[]} */
    const calls = [];
    const call = async (/** @type {string} */ op, /** @type {any} */ args) => {
      calls.push([op, args]);
      return OPS[op](held, args);
    };
    expect(await openTopicsOn(config, main, call, { env: there })).toEqual(OPEN);
    expect(calls).toEqual([["backlog.read", { project: "sample", archived: true, items: false }]]);
    const down = async () => {
      throw new Error("the hub went away");
    };
    await expect(openTopicsOn(config, main, down, { env: there })).rejects.toThrow("the hub went away");
    expect(onHub(config, { fetch: false, env: there })).toBe(true);
  });

  it("gives nothing where there is no backlog, and says which table is in the old form", () => {
    const config = trunk();
    expect(seen(readBacklog(config, main, { archived: true }))).toEqual({
      topics: [],
      items: [],
      archived: [[], []],
    });
    const old =
      "## PRDs\n\n| PRD | Doc | Depends on | Hot files |\n| - | - | - | - |\n| garden | x | y | z |";
    onTrunk(doc("# Backlog", old, item("B-1", "triaged")), "");
    const read = readBacklog(config, main);
    expect([read.oldTable(), read.topics(), read.items().length]).toEqual([true, [], 1]);
  });

  it("reads an id written twice as two items, and throws only for the part it can't parse", () => {
    const config = trunk();
    onTrunk(doc("# Backlog", table(), item("B-1", "triaged"), item("B-1", "triaged")), "torn\n");
    const read = readBacklog(config, main, { archived: true });
    expect(read.items().map((i) => i.id)).toEqual(["B-1", "B-1"]);
    expect(() => read.archivedItems()).toThrow(/Items/);
  });
});

describe("openTopics", () => {
  it("marks no topic archived when the archive can't be read, and says why", () => {
    onTrunk(BACKLOG, "");
    mkdirSync(join(main, "work/old-tasks.md"));
    /** @type {string[]} */
    const said = [];
    const open = openTopics(trunk(), main, { warn: (l) => said.push(l) });
    expect(open[0]).toEqual({ topic: "garden", after: ["shed"] });
    expect(said).toEqual([expect.stringContaining("archive can't be read")]);
  });

  it("marks no topic archived when the archive can't be parsed, and says why", () => {
    onTrunk(BACKLOG, "## PRDs\n\n| Not | A topic table |\n| - | - |\n| shed | x |\n");
    /** @type {string[]} */
    const said = [];
    const open = openTopics(trunk(), main, { warn: (l) => said.push(l) });
    expect(open[0]).toEqual({ topic: "garden", after: ["shed"] });
    expect(said).toEqual([expect.stringContaining("archive can't be parsed")]);
  });
});

describe("openTopicsOn", () => {
  const none = async () => {
    throw new Error("no hub call is made");
  };

  it("reads a checkout's own backlog with no hub call", async () => {
    onTrunk();
    expect(await openTopicsOn(trunk(), main, none)).toEqual(OPEN);
  });

  /** The store's clone, its last fetch, and that fetch's time set AGO ms back. */
  const clone = () => join(String(env.RISA_INBOX_STORE), cloneName(remote));
  const fetched = (/** @type {number} */ ago) => {
    expect(storeFor(remote, { env }).renew()).toBe(true);
    const at = new Date(Date.now() - ago);
    ageClone(clone(), at);
  };
  const MIN = 60_000;
  const elsewhere = (/** @type {Record<string, string>} */ files) =>
    storeFor(remote, { env: { ...env, RISA_INBOX_STORE: join(root, "clones-b") } }).writeFiles(
      Object.keys(files),
      () => files,
      "another machine's",
      { log: () => {} },
    );

  it("reads a store's clone holding no switch as last fetched, with no hub call and no fetch", async () => {
    const config = planning();
    inStore({ "sample/backlog.md": BACKLOG, "sample/backlog-archive.md": ARCHIVE });
    fetched(4 * MIN);
    elsewhere({ "sample/backlog-on-hub.json": "{}" });
    expect(await openTopicsOn(config, main, none, { env })).toEqual(OPEN);
    // The switch on the remote stays unseen: nothing fetched it.
    expect(onHub(config, { fetch: false, env })).toBe(false);
  });

  it("can't tell for a clone last fetched 5 minutes ago or more, nor for a store never cloned here", async () => {
    const config = planning();
    expect(await openTopicsOn(config, main, none, { env })).toBeNull();
    expect(existsSync(/** @type {string} */ (env.RISA_INBOX_STORE))).toBe(false);
    inStore({ "sample/backlog.md": BACKLOG });
    fetched(0);
    const at = statSync(join(clone(), "FETCH_HEAD")).mtimeMs;
    expect(await openTopicsOn(config, main, none, { env, now: at + 5 * MIN - 1 })).not.toBeNull();
    expect(await openTopicsOn(config, main, none, { env, now: at + 5 * MIN })).toBeNull();
  });

  it("answers from the hub for a clone that holds the switch, however long ago it was fetched", async () => {
    inStore({ "sample/backlog-on-hub.json": "{}" });
    fetched(60 * MIN);
    const call = vi.fn(async () => {
      throw new Error("the hub was asked");
    });
    await expect(openTopicsOn(planning(), main, call, { env })).rejects.toThrow("the hub was asked");
  });

  it("parses an unchanged commit once, and a new one again", async () => {
    const config = planning();
    inStore({ "sample/backlog.md": BACKLOG, "sample/backlog-archive.md": ARCHIVE });
    const parsed = vi.fn();
    const read = () => openTopicsOn(config, main, none, { env, parsed });
    fetched(0);
    expect(await read()).toEqual(OPEN);
    fetched(0);
    expect(await read()).toEqual(OPEN);
    expect(parsed).toHaveBeenCalledTimes(1);
    elsewhere({ "sample/backlog.md": BACKLOG.replace("| `pond` |", "| `brook` |") });
    fetched(0);
    expect((await read())?.map((t) => t.topic)).toEqual(["garden", "brook"]);
    expect(parsed).toHaveBeenCalledTimes(2);
  });

  it("reads one commit whole, though another is fetched while it reads, and that one next", async () => {
    const config = planning();
    inStore({ "sample/backlog.md": BACKLOG, "sample/backlog-archive.md": ARCHIVE });
    fetched(0);
    elsewhere({ "sample/backlog.md": BACKLOG.replace("| `pond` |", "| `brook` |") });
    const parsed = vi.fn(() => fetched(0));
    const read = () => openTopicsOn(config, main, none, { env, parsed });
    expect(await read()).toEqual(OPEN);
    expect((await read())?.map((t) => t.topic)).toEqual(["garden", "brook"]);
    expect((await read())?.map((t) => t.topic)).toEqual(["garden", "brook"]);
    expect(parsed).toHaveBeenCalledTimes(2);
  });

  it("rejects for a clone git can't read, where a plain read finds no topic", async () => {
    inStore({ "sample/backlog.md": BACKLOG });
    fetched(0);
    rmSync(join(clone(), "objects"), { recursive: true });
    mkdirSync(join(clone(), "objects"));
    await expect(openTopicsOn(planning(), main, none, { env })).rejects.toThrow(
      "couldn't read the store's clone",
    );
  });
});

describe("the config handed in", () => {
  it("sets the ids and the table's heading, two projects read in turn", () => {
    const other = configWith((raw) => {
      raw.backlog = { idPrefix: "OAK", prdsHeading: "## Topics" };
      raw.paths = { ...raw.paths, backlog: "work/tasks.md", archive: "work/old-tasks.md" };
    });
    const swap = (/** @type {string} */ t) => t.replaceAll("B-", "OAK-").replace("## PRDs", "## Topics");
    onTrunk(swap(BACKLOG), swap(ARCHIVE));
    const read = readBacklog(other, main, { archived: true });
    expect(read.items().map((i) => i.id)).toEqual(["OAK-1", "OAK-2"]);
    expect(read.topics()).toHaveLength(3);
    expect(subjectIds(other, "fix(beds): water (OAK-7)")).toEqual(["OAK-7"]);
    expect(subjectIds(trunk(), "fix(beds): water (OAK-7, B-4)")).toEqual(["B-4"]);
    expect(readBacklog(trunk(), main).topics()).toEqual([]);
  });
});

describe("topicState", () => {
  it("works a topic's state out from the facts given", () => {
    const row = { topic: "pond", flags: [], after: [], hot: [], notes: "" };
    const facts = { plans: new Set(["pond"]), worktrees: new Set(), waiting: new Map() };
    expect(topicState(row, facts)).toBe("planned");
    expect(topicState(row, { ...facts, worktrees: new Set(["pond"]) })).toBe("running");
  });
});

describe("newInboxLines", () => {
  it("counts the store inbox's lines no item was filed from", () => {
    const config = planning();
    expect(newInboxLines(trunk(), main, { env })).toBe(0);
    const files = { "sample/backlog.md": BACKLOG, "sample/backlog-archive.md": ARCHIVE };
    inStore({ ...files, "sample.md": "# Inbox\n\n## Bugs\n\n- The gate creaks\n- The hose leaks\n" });
    expect(newInboxLines(config, main, { env, fetch: true })).toBe(2);
  });
});

describe("the filing queue", () => {
  const entry = (/** @type {string[]} */ argv) => ({
    argv,
    by: "T",
    date: "2026-01-02",
    branch: "main",
    head: "",
    commit: "",
    at: "2026-01-02T00:00:00.000Z",
  });

  it("gives the unfiled entries' commands, and an unreadable one's file", () => {
    expect(unfiledEntries(main)).toEqual([]);
    const n = put(queueDir(main), entry(["add", "bug", "The gate creaks"]));
    const torn = join(queueDir(main), `f${n + 1}.json`);
    writeFileSync(torn, "{");
    expect(unfiledEntries(main)).toEqual([
      { name: `f${n}`, file: join(queueDir(main), `f${n}.json`), argv: ["add", "bug", "The gate creaks"] },
      { name: `f${n + 1}`, file: torn, argv: null, unreadable: expect.any(String) },
    ]);
    expect([stillQueued(main, `f${n}`), stillQueued(main, "f99")]).toEqual([true, false]);
  });
});
