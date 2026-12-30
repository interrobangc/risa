// The backlog's home on the hub (fleet-backlog slice 3): a fictional project whose store
// holds the switch file (`sample/backlog-on-hub.json`) runs every backlog command on a
// hub imported from the same texts as a git-form copy of it, and prints what the copy
// prints. Temp bare repos stand in for the two stores and the projects' origins; the clones,
// the machine config and the hub are the test's own: each test's hub is a database of its own
// on the test Postgres (freshHub).
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../../loops/test-support/config-fixture.mjs";
import { loadConfig } from "../../loops/config/config.ts";
import { connect } from "../../loops/store/hub-db.ts";
import { OPS } from "../../loops/store/hub-ops.ts";
import { hubCall } from "../../loops/store/hub.ts";
import { freshHub } from "../../loops/test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../../loops/test-support/test-temp.mjs";
import { writeBacklog } from "./homes.ts";
import { snapshotOf } from "./confirm.ts";
import { hashOf } from "./frozen.ts";
import { toRows } from "./rows.ts";
import { ON_HUB } from "./store-home.ts";
import * as fmt from "../items.ts";
import * as inboxFmt from "../inbox/inbox-format.ts";
import { HUB_DOWN_LINE } from "../inbox/inbox-commands.ts";
import { BRANCH } from "../../loops/store/private-store-read.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import { withTickMemo } from "../../loops/shared/tick-memo.ts";
import { tickRead } from "../tick-read.ts";
import { hubHookEnv, hubInProcEnv } from "../test-hub-hook.mjs";
import { inProcHub } from "../test-hub-inproc.mjs";
import { scaledWait } from "../../loops/test-support/test-limits.mjs";
import { FORM } from "../test-form.mjs";

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../test-backlog-inproc.mjs");
const BACKLOG = new URL("../../loops/commands/backlog-front.ts", import.meta.url).pathname;
const STORE_CLI = new URL("../inbox/inbox-store-cli.ts", import.meta.url).pathname;
const STORE_BACKLOG = "sample/backlog.md";
const STORE_ARCHIVE = "sample/backlog-archive.md";
const STORE_INBOX = "sample.md";
const SWITCH = `sample/${ON_HUB}`;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const SEED = `# Backlog

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`fixes-x\` | standing | — | — | standing fixes |
| \`garden\` | — | — | \`beds/\` | the garden beds |

## Items

### B-1 · bug · Gate creaks in the wind

- status: triaged
- prd: fixes-x
- owner:
- commit:

### B-2 · feature · Raised beds for the herbs

- status: triaged
- prd: garden
- owner:
- commit:

### B-3 · bug · Hose reel jams

- status: triaged
- prd: garden
- owner:
- commit:

### B-4 · chore · Rake the gravel path

- status: triaged
- prd: garden
- owner:
- commit:
`;
const INBOX = "# Inbox\n\n## Bugs\n\n- The shed door sticks\n- Compost bin lid cracked\n";
const DEAD_HUB = "postgres://fleet:none@127.0.0.1:9/fleet";
/** A git child, run in a process group of its own (runGroup); a failure throws with its stderr. */
function gitRun(/** @type {string[]} */ args) {
  const r = runGroup("git", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} exited ${r.status ?? r.signal}: ${r.stderr}`);
  return String(r.stdout).trim();
}
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => gitRun(["-C", cwd, ...a]);

/** @type {string} */ let root;
/** @type {string} this test's hub */ let hubUrl = "";
/** @type {() => Promise<void>} */ let dropHub;
/** @type {{ backlog: string, archive: string }} */ let texts;

/**
 * One side: a bare store at root/NAME.git and the project's checkout root/NAME/sample with
 * its own origin and clones folder.
 * @param {string} base @param {string} name
 */
function makeSide(base, name) {
  const remote = join(base, `${name}.git`);
  gitRun(["init", "-q", "--bare", remote]);
  const dir = join(base, name, "sample");
  const origin = join(base, name, "origin.git");
  gitRun(["init", "-q", "--bare", "-b", "dev", origin]);
  gitRun(["init", "-q", "-b", "dev", dir]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  git(dir, "remote", "add", "origin", origin);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const config = join(dir, "risa.json");
  writeFileSync(
    config,
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, planning: true } }, null, 2),
  );
  writeFileSync(join(dir, "quarantine.txt"), "# the quarantine\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "push", "-q", "origin", "dev");
  const clones = join(base, name, "clones");
  return { name, remote, dir, config, clones, sha: git(dir, "rev-parse", "--short", "HEAD") };
}
/** @typedef {ReturnType<typeof makeSide>} Side */

/** The store as another machine sees it (its own clone). @param {Side} side */
const elsewhere = (side) =>
  storeFor(side.remote, { env: { RISA_INBOX_STORE: join(side.dir, "..", "other") } });

/** The base environment of a side's commands. */
const baseEnv = (/** @type {Side} */ side, /** @type {Record<string, string>} */ over = {}) => ({
  ...process.env,
  ...IDENTITY,
  BACKLOG_BY: "",
  BACKLOG_PICKUP: "off",
  RISA_INBOX_STORE_BACKOFF_MS: "0",
  RISA_MACHINE_CONFIG: join(root, "machine.json"),
  RISA_CONFIG: side.config,
  RISA_INBOX_STORE: side.clones,
  RISA_HUB_URL: hubUrl,
  ...hubInProcEnv(),
  ...over,
});

/** `backlog …` on SIDE, as a child: the door itself. @param {Side} side @param {string[]} args */
function backlogChild(side, args, { input = "", env = /** @type {Record<string, string>} */ ({}) } = {}) {
  const r = runGroup("node", [BACKLOG, ...args], {
    cwd: side.dir,
    encoding: "utf8",
    input,
    env: baseEnv(side, env),
  });
  return { status: r.status, out: String(r.stdout).trim(), err: String(r.stderr).trim() };
}

/**
 * `backlog …` on SIDE in this process (RISA-3631), as the child would run it, without the
 * child's node start and module loads; its hub calls go to this file's in-process hub.
 * @param {Side} side @param {string[]} args
 */
const backlog = (side, args, { env = /** @type {Record<string, string>} */ ({}) } = {}) =>
  runInProc(BACKLOG, args, { cwd: side.dir, env: baseEnv(side, env) });

/** SIDE's output with its store and HEAD named alike, to compare with the other side's. */
const same = (/** @type {Side} */ side, /** @type {string} */ text) =>
  text.split(side.remote).join("<store>").split(side.sha).join("<sha>");

/** @type {Side} */ let hubSide;
/** @type {Side} the git-form copy: the same seed with no switch */ let gitForm;
/** @type {string} each test's folder, the same path for every test */ let caseBase;
/** @type {{ url: string, drop: () => Promise<void> }} the hub holding the texts, copied for each test */ let templateHub;
/** @type {string} the case's sides as made once, copied to caseBase for each test */ let template;

/** Each of LIST on both sides, in order. @param {string[][]} list */
async function pairs(list) {
  const done = [];
  for (const args of list)
    done.push({ args: args.join(" "), g: await backlog(gitForm, args), h: await backlog(hubSide, args) });
  return done;
}

/** Each of LIST on both sides: stdout and status alike; the hub side's results. @param {string[][]} list */
async function both(list) {
  const done = await pairs(list);
  for (const { args, g, h } of done)
    expect({ status: h.status, out: same(hubSide, h.out) }, args).toEqual({
      status: g.status,
      out: same(gitForm, g.out),
    });
  return done.map((d) => d.h);
}

/** Both sides' items and topics alike, as list --all --json and prd list --json print them. */
async function sameState() {
  for (const { args, g, h } of await pairs([
    ["list", "--all", "--json"],
    ["prd", "list", "--json"],
  ])) {
    expect(h.status, `${args}: ${h.err}`).toBe(0);
    expect(JSON.parse(same(hubSide, h.out))).toEqual(JSON.parse(same(gitForm, g.out)));
  }
}

/** A seed write of FILES to SIDE's store. */
const seed = (/** @type {Side} */ side, /** @type {Record<string, string>} */ files) =>
  elsewhere(side).writeFiles(Object.keys(files), () => files, "seed", { log: () => {} });

/** The hub side's config, loaded, and its in-process environment. */
const hubConfig = () => loadConfig({ path: hubSide.config, env: baseEnv(hubSide) }).config;
const hubEnv = () => baseEnv(hubSide);
const call = (/** @type {string} */ op, /** @type {any} */ args) => hubCall(op, args, { env: hubEnv() });
const hubIds = () =>
  call("backlog.read", { project: "sample", archived: true }).items.map((/** @type {any} */ x) => x.id);

/** @type {() => void} */ let ownHub;
beforeAll(async () => {
  ownHub = inProcHub();
  root = realpathSync(tempDir("backlog-hub-"));
  // No git maintenance after each fetch and push and no fsync: neither changes what a test reads.
  Object.assign(process.env, IDENTITY, {
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: "maintenance.auto",
    GIT_CONFIG_VALUE_0: "false",
    GIT_CONFIG_KEY_1: "gc.auto",
    GIT_CONFIG_VALUE_1: "0",
    GIT_CONFIG_KEY_2: "core.fsync",
    GIT_CONFIG_VALUE_2: "none",
  });
  // The texts: the seed with one item and one done row archived by the git-form commands.
  const made = makeSide(join(root, "template"), "made");
  seed(made, { [STORE_BACKLOG]: fmt.render(FORM, fmt.parse(FORM, SEED)), [STORE_INBOX]: INBOX });
  for (const args of [
    ["set", "B-3", "status=dropped"],
    ["archive", "B-3"],
    ["prd", "add", "old-shed", "flags=done"],
    ["prd", "archive"],
    ["note", "B-2", "the cedar boards are in"],
    ["set", "B-4", "status=dropped"],
  ]) {
    const r = await backlog(made, args);
    expect(r.status, `${args.join(" ")}: ${r.err}`).toBe(0);
  }
  texts = {
    backlog: /** @type {string} */ (elsewhere(made).read(STORE_BACKLOG)),
    archive: /** @type {string} */ (elsewhere(made).read(STORE_ARCHIVE)),
  };
  // The case's two sides, made once at caseBase (their clones' remotes are paths there) and kept
  // as the template each test starts from.
  caseBase = join(root, "case");
  hubSide = makeSide(caseBase, "hub");
  seed(hubSide, {
    [STORE_BACKLOG]: texts.backlog,
    [STORE_ARCHIVE]: texts.archive,
    [STORE_INBOX]: INBOX,
    [SWITCH]: '{ "v": 1 }\n',
  });
  gitForm = makeSide(caseBase, "git");
  seed(gitForm, { [STORE_BACKLOG]: texts.backlog, [STORE_ARCHIVE]: texts.archive, [STORE_INBOX]: INBOX });
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: hubSide.dir, work: true }] }));
  template = join(root, "case-template");
  cpSync(caseBase, template, { recursive: true });
  templateHub = await freshHub(join(root, "template-hub"));
  const db = await connect(templateHub.url);
  try {
    await OPS["backlog.import"](db, { project: "sample", ...toRows(FORM, texts) });
    await OPS["backlog.confirm"](db, { project: "sample" });
  } finally {
    await db.end();
  }
}, scaledWait(180_000));
afterAll(async () => {
  ownHub?.();
  await templateHub?.drop();
  removeTemp(root);
});

beforeEach(async () => {
  rmSync(caseBase, { recursive: true, force: true });
  cpSync(template, caseBase, { recursive: true });
  ({ url: hubUrl, drop: dropHub } = await freshHub(join(caseBase, "case-hub"), undefined, {
    template: templateHub.url,
  }));
});

afterEach(() => dropHub());

/** The hub side's store backlog and archive are the frozen texts. */
const frozen = () => {
  expect(elsewhere(hubSide).read(STORE_BACKLOG)).toBe(texts.backlog);
  expect(elsewhere(hubSide).read(STORE_ARCHIVE)).toBe(texts.archive);
};

describe("a moved project's reads", () => {
  it(
    "print what the git-form copy prints",
    async () => {
      const hub = await both([
        ["list"],
        ["list", "--all", "--json"],
        ["show", "B-2"],
        ["show", "B-3"],
        ["similar", "hose", "reel"],
        ["prd", "list", "--json"],
        ["prd", "show", "garden"],
        ["prd", "show", "old-shed"],
      ]);
      expect(hub.at(-1)?.out).toMatch(/archived in/);
      expect((await backlog(hubSide, ["path"])).out.split("\n")[0]).toBe("the hub (sample)");
      expect((await backlog(hubSide, ["commit"])).out).toBe("nothing to commit: the backlog is on the hub");
    },
    scaledWait(180_000),
  );
});

describe("a moved project's writes", () => {
  it(
    "change the hub as the git-form copy's files change, and leave the store's files frozen",
    async () => {
      const commits = Number(git(hubSide.remote, "rev-list", "--count", BRANCH));
      await both([
        ["add", "feature", "Trellis for the beans", "--prd", "garden"],
        ["set", "B-1", "prd=garden", "--note", "it is the garden gate"],
        ["note", "B-2", "B-5", "screws bought"],
        ["claim", "B-2", "--as", "prd/garden"],
        ["release", "B-2"],
        ["done", "B-1", "--commit", "HEAD"],
        ["reopen", "B-3", "--why", "it jams again"],
        ["archive", "B-4"],
        ["prd", "add", "orchard"],
        ["prd", "set", "garden", "flags+=hold", "why=frost"],
        ["prd", "move", "orchard", "--first"],
        ["prd", "add", "pond", "flags=done"],
        ["prd", "archive"],
        ["claim", "B-5", "--as", "prd/garden"],
        ["prd", "sweep", "garden"],
      ]);
      await sameState();
      // The archive of one item kept the items archived before it.
      expect(hubIds()).toEqual(expect.arrayContaining(["B-3", "B-4"]));
      frozen();
      expect(Number(git(hubSide.remote, "rev-list", "--count", BRANCH))).toBe(commits);
    },
    scaledWait(300_000),
  );

  it(
    "set waits= with --note blocks the item, waiting, with the note (RISA-4489)",
    async () => {
      const r = await backlog(hubSide, ["set", "B-2", "waits=B-1", "--note", "after the gate"]);
      expect(r.status, r.err).toBe(0);
      const it = call("backlog.read", { project: "sample" }).items.find(
        (/** @type {any} */ x) => x.id === "B-2",
      );
      expect(it).toMatchObject({ status: "blocked", waits: "B-1" });
      expect(it.notes).toMatch(/: after the gate$/);
      const shown = JSON.parse((await backlog(hubSide, ["list", "--all", "--json"])).out).find(
        (/** @type {any} */ x) => x.id === "B-2",
      );
      expect(shown).toMatchObject({ status: "blocked", waits: "B-1" });
    },
    scaledWait(120_000),
  );

  it(
    "prd add brings an archived standing topic back as its one row, live (RISA-3593)",
    async () => {
      const done = await both([
        ["prd", "set", "fixes-x", "flags+=done"],
        ["prd", "archive"],
        ["prd", "add", "fixes-x"],
      ]);
      expect(done.map((r) => r.status)).toEqual([0, 0, 0]);
      expect(done[2].out).toBe("reopened fixes-x");
      await sameState();
      const { topics } = call("backlog.read", { project: "sample", archived: true });
      expect(topics.filter((/** @type {any} */ t) => t.topic === "fixes-x")).toEqual([
        expect.objectContaining({ archived: false, flags: ["standing"], notes: "standing fixes" }),
      ]);
    },
    scaledWait(180_000),
  );
});

describe("a git-form write's git children (RISA-3645)", () => {
  it(
    "starts at most half the git children it did, and no auto maintenance",
    async () => {
      // The store's own maintenance after it takes a push is the server's, not the command's.
      git(gitForm.remote, "config", "receive.autogc", "false");
      // A read first makes the store's clone, as any earlier command has.
      expect((await backlog(gitForm, ["list"])).status).toBe(0);
      const trace = join(caseBase, "trace.json");
      // GIT_CONFIG_COUNT 0: the command's git runs as it does outside this file (auto maintenance on).
      const r = backlogChild(gitForm, ["set", "B-1", "prd=garden"], {
        env: { GIT_TRACE2_EVENT: trace, GIT_CONFIG_COUNT: "0" },
      });
      expect(r, r.err).toMatchObject({ status: 0, out: "updated B-1" });
      const starts = readFileSync(trace, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((e) => e.event === "start");
      // The command's own children (a session id with no parent's): 33 before RISA-3645, 13 after.
      expect(starts.filter((e) => !e.sid.includes("/")).length).toBeLessThanOrEqual(16);
      expect(starts.filter((e) => e.argv.includes("maintenance") || e.argv.includes("gc")).length).toBe(0);
      const item = fmt
        .parse(FORM, /** @type {string} */ (elsewhere(gitForm).read(STORE_BACKLOG)))
        .items.find((i) => i.id === "B-1");
      expect(item?.prd).toBe("garden");
    },
    scaledWait(60_000),
  );
});

describe("the hub write", () => {
  const by = { by: "dev keeper", date: "2026-12-03" };
  /** An edit adding an item TITLE and a note on B-1. */
  const adding =
    (/** @type {string} */ title) =>
    (/** @type {{ backlog: string | null, archive: string | null }} */ t) => {
      const b = fmt.parse(FORM, /** @type {string} */ (t.backlog));
      b.reserved = t.archive ? fmt.parse(FORM, t.archive).items.map((i) => i.id) : [];
      fmt.add(FORM, b, { type: "bug", title, prd: "garden", ...by });
      fmt.addNote(fmt.find(FORM, b, "B-1"), { text: `seen with ${title}`, ...by });
      return { backlog: fmt.render(FORM, b), archive: null };
    };

  it(
    "keeps two writes made on one read: the second gets the next id, and both notes stay",
    async () => {
      const config = hubConfig();
      const env = hubEnv();
      let between = true;
      const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
        if (op === "backlog.write" && between) {
          between = false;
          expect(writeBacklog(config, adding("Moles under the lawn"), "first", { env })).toBeNull();
        }
        return hubCall(op, args, { env });
      };
      expect(writeBacklog(config, adding("Slugs on the lettuce"), "second", { env, hub })).toBeNull();
      const read = call("backlog.read", { project: "sample" });
      const titles = Object.fromEntries(read.items.map((/** @type {any} */ x) => [x.id, x.title]));
      expect(titles["B-5"]).toBe("Moles under the lawn");
      expect(titles["B-6"]).toBe("Slugs on the lettuce");
      const notes = read.items.find((/** @type {any} */ x) => x.id === "B-1").notes;
      expect(notes).toContain("seen with Moles under the lawn");
      expect(notes).toContain("seen with Slugs on the lettuce");
    },
    scaledWait(120_000),
  );

  it(
    "refuses an edit holding what the rows don't carry, naming the item or topic, and writes nothing",
    async () => {
      const config = hubConfig();
      const env = hubEnv();
      const before = call("backlog.read", { project: "sample", archived: true });
      const cases = [
        {
          first: "B-1",
          edit: (/** @type {string} */ t) => t.replace("- prd: fixes-x\n", "- prd: fixes-x\n- size: big\n"),
        },
        {
          first: "garden",
          edit: (/** @type {string} */ t) => t.replace("the garden beds |", "the garden beds | spring |"),
        },
      ];
      for (const c of cases) {
        let edited = "";
        const run = () =>
          writeBacklog(
            config,
            (t) => {
              edited = c.edit(/** @type {string} */ (t.backlog));
              return { backlog: edited, archive: null };
            },
            "x",
            { env },
          );
        /** @type {any} */
        let thrown = null;
        try {
          run();
        } catch (e) {
          thrown = e;
        }
        expect(edited).not.toBe(texts.backlog);
        // By its class's name: the home loads items.ts with require, and Vitest's runner has its own copy.
        expect(thrown?.constructor.name).toBe("BacklogError");
        expect(thrown?.message).toMatch(new RegExp(`\\b${c.first}\\b`));
      }
      expect(call("backlog.read", { project: "sample", archived: true })).toEqual(before);
    },
    scaledWait(120_000),
  );

  it(
    "fails as a refused push does when the row is stale on every try",
    async () => {
      const env = hubEnv();
      const before = call("backlog.read", { project: "sample", archived: true });
      let writes = 0;
      const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
        if (op !== "backlog.write") return hubCall(op, args, { env });
        writes++;
        return { ok: false };
      };
      expect(() =>
        writeBacklog(hubConfig(), adding("Moss on the steps"), "x", { env, hub, sleep: () => {} }),
      ).toThrow(expect.objectContaining({ name: "StoreError" }));
      expect(writes).toBeGreaterThan(1);
      expect(call("backlog.read", { project: "sample", archived: true })).toEqual(before);
    },
    scaledWait(120_000),
  );

  it(
    "says when the store's inbox can't be fetched, and edits on the copy last fetched",
    () => {
      const env = hubEnv();
      storeFor(hubSide.remote, { env }).renew();
      renameSync(hubSide.remote, `${hubSide.remote}.away`);
      /** @type {string[]} */ const said = [];
      /** @type {unknown} */ let inbox;
      const edit = (/** @type {any} */ t) => ((inbox = t.inbox), { backlog: null, archive: null });
      writeBacklog(hubConfig(), edit, "x", { env, inbox: true, log: (l) => said.push(l) });
      expect(inbox).toContain("The shed door sticks");
      expect(said).toEqual([expect.stringContaining("can't be fetched")]);
    },
    scaledWait(120_000),
  );

  it(
    "a move made again after a tick's fetch is never overwritten by the first one's files, and nothing is written with the store out of reach",
    async () => {
      const { url, drop } = await freshHub(join(caseBase, "moved-again"));
      try {
        const env = { ...hubEnv(), RISA_HUB_URL: url };
        const hub = (/** @type {string} */ op, /** @type {any} */ args) => hubCall(op, args, { env });
        /** A move of BACKLOG: its files and switch in the store, its rows on the hub, not confirmed. */
        const move = (/** @type {string} */ backlog) => {
          const hashes = { backlog: hashOf(backlog), archive: hashOf(texts.archive) };
          seed(hubSide, { [STORE_BACKLOG]: backlog, [SWITCH]: JSON.stringify({ v: 1, ...hashes }) });
          const rows = toRows(FORM, { ...texts, backlog });
          hub("backlog.import", { project: "sample", ...rows, snapshot: snapshotOf(hashes) });
        };
        const title = () =>
          hub("backlog.read", { project: "sample" }).items.find((/** @type {any} */ x) => x.id === "B-2")
            .title;
        const add = () => writeBacklog(hubConfig(), adding("Moles under the lawn"), "x", { env, hub });
        withTickMemo(() => {
          move(texts.backlog);
          expect(storeFor(hubSide.remote, { env }).renew()).toBe(true);
          move(texts.backlog.replaceAll("Raised beds", "Sunken beds"));
          const away = `${hubSide.remote}.away`;
          renameSync(hubSide.remote, away);
          expect(add).toThrow(/can't be fetched/);
          renameSync(away, hubSide.remote);
          expect(title()).toMatch(/^Sunken/);
          add();
          expect(title()).toMatch(/^Sunken/);
          const titles = hub("backlog.read", { project: "sample" }).items.map(
            (/** @type {any} */ x) => x.title,
          );
          expect(titles).toContain("Moles under the lawn");
        });
      } finally {
        await drop();
      }
    },
    scaledWait(120_000),
  );
});

describe("ingest on a moved project", () => {
  it(
    "files the store inbox's lines on the hub and removes them from the store",
    async () => {
      const r = await backlog(hubSide, ["ingest"]);
      expect(r.status, r.err).toBe(0);
      expect(r.out).toMatch(/filed 2$/);
      expect(hubIds()).toEqual(expect.arrayContaining(["B-5", "B-6"]));
      expect(inboxFmt.newInboxEntries(FORM, elsewhere(hubSide).read(STORE_INBOX) ?? "")).toEqual([]);
      frozen();
    },
    scaledWait(120_000),
  );

  it(
    "removes the filed entries whole, by key, on the store's tip: another entry's like detail line stays (RISA-1885)",
    async () => {
      const env = hubEnv();
      const detailed =
        "# Inbox\n\n## Bugs\n\n- The shed door sticks\n    since the rain\n- Compost bin lid cracked\n    since the rain\n";
      seed(hubSide, { [STORE_INBOX]: detailed });
      const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
        if (op === "backlog.write")
          elsewhere(hubSide).write(
            STORE_INBOX,
            (t) =>
              String(t).replace("## Bugs", "## Features\n\n- Bird bath leaks\n    since the rain\n\n## Bugs"),
            "a third, above",
            { log: () => {} },
          );
        return hubCall(op, args, { env });
      };
      writeBacklog(
        hubConfig(),
        (t) => {
          const b = fmt.parse(FORM, /** @type {string} */ (t.backlog));
          for (const e of inboxFmt.newInboxEntries(FORM, /** @type {string} */ (t.inbox))) {
            const it = fmt.add(FORM, b, {
              type: e.type,
              title: e.text,
              status: "inbox",
              by: "k",
              date: "2026-12-03",
            });
            fmt.addNote(it, {
              text: `From the inbox ${inboxFmt.keyNote(inboxFmt.lineKey(e))}`,
              by: "k",
              date: "2026-12-03",
            });
          }
          return { backlog: fmt.render(FORM, b), archive: null, inbox: "# Inbox\n\n## Bugs\n\n" };
        },
        "ingest",
        { env, hub, inbox: true },
      );
      const left = inboxFmt.newInboxEntries(FORM, elsewhere(hubSide).read(STORE_INBOX) ?? "");
      expect(left.map((e) => [e.text, e.details])).toEqual([["Bird bath leaks", "since the rain"]]);
      expect(elsewhere(hubSide).read(STORE_INBOX)).not.toMatch(/## Bugs\n\n\s+since the rain/);
    },
    scaledWait(120_000),
  );

  it(
    "keeps an entry added between two filed ones on the tip, its blank lines doubled meanwhile",
    async () => {
      const env = hubEnv();
      seed(hubSide, { [STORE_INBOX]: "# Inbox\n\n## Bugs\n\n- Gate squeaks\n- Hose leaks\n" });
      const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
        if (op === "backlog.write")
          elsewhere(hubSide).write(
            STORE_INBOX,
            () => "# Inbox\n\n\n## Bugs\n\n- Gate squeaks\n- New unfiled report\n- Hose leaks\n",
            "a third, between",
            { log: () => {} },
          );
        return hubCall(op, args, { env });
      };
      writeBacklog(
        hubConfig(),
        (t) => {
          const b = fmt.parse(FORM, /** @type {string} */ (t.backlog));
          for (const e of inboxFmt.newInboxEntries(FORM, /** @type {string} */ (t.inbox)))
            fmt.add(FORM, b, { type: e.type, title: e.text, status: "inbox", by: "k", date: "2026-12-03" });
          return { backlog: fmt.render(FORM, b), archive: null, inbox: "# Inbox\n\n## Bugs\n\n" };
        },
        "ingest",
        { env, hub, inbox: true },
      );
      expect(
        inboxFmt.newInboxEntries(FORM, elsewhere(hubSide).read(STORE_INBOX) ?? "").map((e) => e.text),
      ).toEqual(["New unfiled report"]);
    },
    scaledWait(120_000),
  );

  it(
    "after a store write that failed past the hub write, the next ingest files nothing and removes the lines",
    async () => {
      const hook = join(hubSide.remote, "hooks", "pre-receive");
      writeFileSync(hook, "#!/bin/sh\nexit 1\n");
      chmodSync(hook, 0o755);
      const failed = await backlog(hubSide, ["ingest"]);
      expect(failed.status).toBe(1);
      expect(hubIds()).toEqual(expect.arrayContaining(["B-5", "B-6"]));
      expect(inboxFmt.newInboxEntries(FORM, elsewhere(hubSide).read(STORE_INBOX) ?? "")).toHaveLength(2);
      rmSync(hook);
      const again = await backlog(hubSide, ["ingest"]);
      expect(again).toMatchObject({ status: 0, out: "nothing new in the inbox" });
      expect(hubIds().filter((id) => /^B-\d+$/.test(id))).not.toContain("B-7");
      expect(inboxFmt.newInboxEntries(FORM, elsewhere(hubSide).read(STORE_INBOX) ?? "")).toEqual([]);
    },
    scaledWait(120_000),
  );
});

describe("finding the switch", () => {
  it(
    "a clone that hasn't fetched the switch writes to the hub, and the store gets no backlog commit",
    async () => {
      // A store with no switch yet, as this checkout's clone last saw it; the move then adds it.
      rmSync(hubSide.remote, { recursive: true, force: true });
      gitRun(["init", "-q", "--bare", hubSide.remote]);
      seed(hubSide, { [STORE_BACKLOG]: texts.backlog, [STORE_ARCHIVE]: texts.archive, [STORE_INBOX]: INBOX });
      expect((await backlog(hubSide, ["list"])).status).toBe(0);
      seed(hubSide, { [SWITCH]: '{ "v": 1 }\n' });
      const commits = Number(git(hubSide.remote, "rev-list", "--count", BRANCH));
      const r = await backlog(hubSide, ["add", "bug", "Fence post leans", "--prd", "garden"]);
      expect(r).toMatchObject({ status: 0, out: "added B-5" });
      expect(hubIds()).toContain("B-5");
      expect(Number(git(hubSide.remote, "rev-list", "--count", BRANCH))).toBe(commits);
      frozen();
    },
    scaledWait(120_000),
  );

  it(
    "a moved project's add takes no lock, and its note makes no fetch of the store",
    async () => {
      expect((await backlog(hubSide, ["list"])).status).toBe(0); // the clone holds the switch
      const lock = join(hubSide.dir, ".git", "sample-backlog.lock");
      mkdirSync(lock);
      const added = await backlog(hubSide, ["add", "bug", "Fence post leans", "--prd", "garden"]);
      expect(added).toMatchObject({ status: 0, out: "added B-5" });
      expect(existsSync(lock)).toBe(true);
      rmSync(lock, { recursive: true });
      // Every fetch of the store from this clone leaves a mark (and fails).
      const mark = join(root, "fetched");
      rmSync(mark, { force: true });
      git(
        storeFor(hubSide.remote, { env: { RISA_INBOX_STORE: hubSide.clones } }).dir,
        "config",
        "remote.origin.uploadpack",
        `touch ${mark}; false`,
      );
      expect(await backlog(hubSide, ["note", "B-5", "the post is concrete"])).toMatchObject({ status: 0 });
      expect(existsSync(mark)).toBe(false);
      expect(
        call("backlog.read", { project: "sample" }).items.find((/** @type {any} */ x) => x.id === "B-5")
          .notes,
      ).toContain("the post is concrete");
      // The mark is real: ingest reads the store's inbox, so it fetches.
      await backlog(hubSide, ["ingest"]);
      expect(existsSync(mark)).toBe(true);
    },
    scaledWait(120_000),
  );

  it(
    "a project with no switch never asks the hub, and its writes still take the lock",
    async () => {
      const form = gitForm;
      const lock = join(form.dir, ".git", "sample-backlog.lock");
      mkdirSync(lock);
      const old = new Date(Date.now() - 120_000);
      utimesSync(lock, old, old); // stale: a writer takes it over, and removes it when done
      const r = await backlog(form, ["add", "bug", "Fence post leans", "--prd", "garden"], {
        env: { RISA_HUB_URL: DEAD_HUB },
      });
      expect(r).toMatchObject({ status: 0, out: "added B-5" });
      expect(existsSync(lock)).toBe(false);
      expect((await backlog(form, ["list"], { env: { RISA_HUB_URL: "" } })).status).toBe(0);
    },
    scaledWait(120_000),
  );
});

describe("a moved project's trunk and reads", () => {
  it(
    "ci-file works the quarantine list out on the trunk HEAD it commits onto (RISA-1887)",
    async () => {
      expect((await backlog(hubSide, ["list"])).status).toBe(0); // the clone holds the switch
      const hand = "beds.test.mjs\told flake\tB-1";
      // Between the hub's write and the trunk commit, a landing adds a line to the list.
      const landing = `cd ${JSON.stringify(hubSide.dir)} && printf '%s\\n' '${hand}' >> quarantine.txt && git commit -qam landing`;
      const findings = {
        findings: [
          {
            key: "hose-reel",
            title: "Hose reel test flakes",
            prd: "garden",
            note: "failed in CI",
            quarantine: { file: "hose.test.mjs", name: "reel spins" },
          },
        ],
      };
      const r = runGroup("node", [BACKLOG, "ci-file"], {
        cwd: hubSide.dir,
        encoding: "utf8",
        input: JSON.stringify(findings),
        env: baseEnv(hubSide, { ...hubHookEnv(), T_HUB_ON_WRITE: landing }),
      });
      expect(r.status, String(r.stderr)).toBe(0);
      const list = git(hubSide.dir, "show", "HEAD:quarantine.txt");
      expect(list).toContain(hand);
      expect(list).toMatch(/hose\.test\.mjs\treel spins\tB-\d+/);
    },
    scaledWait(120_000),
  );

  it(
    "a paired backlog and archive read comes from one hub read (RISA-1888)",
    async () => {
      const log = join(root, "hub-calls.log");
      rmSync(log, { force: true });
      const env = { ...hubHookEnv(), T_HUB_LOG: log };
      expect((await backlog(hubSide, ["list"])).status).toBe(0); // the clone holds the switch
      for (const args of [
        ["list", "--all"],
        ["show", "B-3"],
      ]) {
        writeFileSync(log, "");
        // A child: the log is the hook's, which only a child loads.
        const r = backlogChild(hubSide, args, { env });
        expect(r.status, r.err).toBe(0);
        const reads = readFileSync(log, "utf8")
          .split("\n")
          .filter((l) => l.endsWith(" backlog.read"));
        expect(reads, args.join(" ")).toHaveLength(1);
      }
    },
    scaledWait(120_000),
  );
});

describe("a moved project without its hub", () => {
  it(
    "a dead hub: a read ends in one line, exit 69, nothing from the frozen files",
    async () => {
      const r = await backlog(hubSide, ["list"], { env: { RISA_HUB_URL: DEAD_HUB } });
      expect(r.status).toBe(69);
      expect(r.out).toBe("");
      expect(r.err).toMatch(/^backlog: the hub is down \(.+\); nothing was read or written$/);
    },
    scaledWait(120_000),
  );

  it(
    "no hub configured: a read of the items or the topics, and add, end in the no-hub line, exit 69",
    async () => {
      for (const args of [["list"], ["prd", "list", "--json"], ["add", "bug", "Fence post leans"]]) {
        const r = await backlog(hubSide, args, { env: { RISA_HUB_URL: "" } });
        expect(r).toEqual({
          status: 69,
          out: "",
          err: expect.stringMatching(
            /^backlog: sample's backlog is on the hub .*hub\.url in ~\/\.risa\/machine\.json/,
          ),
        });
      }
    },
    scaledWait(60_000),
  );

  it("the dispatcher tick's read throws the hub's outage with the command's line (RISA-4473)", () => {
    const saved = { ...process.env };
    const env = baseEnv(hubSide, { RISA_HUB_URL: "" });
    Object.assign(process.env, env);
    try {
      const config = loadConfig({ path: env.RISA_CONFIG, env });
      const given = { env, fetch: true, planned: () => [], areas: () => null };
      expect(() => tickRead(config, hubSide.dir, given)).toThrow(
        expect.objectContaining({
          name: "HubDown",
          backlog: true,
          message: expect.stringMatching(
            /^backlog: sample's backlog is on the hub and this machine has no hub/,
          ),
        }),
      );
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });

  it(
    "a dead hub: both inbox adds file the line in git without the look-alike check",
    async () => {
      const env = { RISA_HUB_URL: DEAD_HUB };
      const r = await backlog(hubSide, ["inbox", "add", "bug", "Gate creaks in the wind"], { env });
      expect(r.status, r.err).toBe(0);
      expect(r.out.split("\n").at(-1)).toBe(HUB_DOWN_LINE);
      expect(r.err).not.toMatch(/\n\s+at /);
      const cwd = join(root, "outside");
      mkdirSync(cwd, { recursive: true });
      const { RISA_CONFIG: _, ...cliEnv } = baseEnv(hubSide, env);
      const c = runGroup("node", [STORE_CLI, "add", "--project", "sample", "bug", "Hose reel jams"], {
        cwd,
        encoding: "utf8",
        env: cliEnv,
      });
      expect(c.status, String(c.stderr)).toBe(0);
      expect(String(c.stdout).trim().split("\n").at(-1)).toBe(HUB_DOWN_LINE);
      expect(String(c.stderr)).not.toMatch(/\n\s+at /);
      const lines = inboxFmt
        .newInboxEntries(FORM, elsewhere(hubSide).read(STORE_INBOX) ?? "")
        .map((e) => e.text);
      expect(lines).toEqual(expect.arrayContaining(["Gate creaks in the wind", "Hose reel jams"]));
    },
    scaledWait(120_000),
  );
});
