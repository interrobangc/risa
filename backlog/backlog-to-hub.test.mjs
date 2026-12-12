// The move (fleet-backlog slice 7): a fictional project whose backlog and archive are in
// the inbox store moves to an empty PGlite hub. moveToHub runs in this process on the real
// hub (hubCall, run in process: test-hub-inproc.mjs) and on fakes that wrap it for the failures; the command
// runs as a child, once from a fake installed release (HOME/.risa/releases/v9.9.9: the
// command's backlog/ and loops/ modules, found by copyBacklog and copyLoops, and db/). A hub folder is migrated once for the file
// and copied for each test, never open while a child runs. The installed release's command
// runs its own hub child.
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { loadConfig } from "../loops/config/config.mjs";
import { HubDown, HubOld, connect, migrate } from "../loops/store/hub-db.mjs";
import { hubCall } from "../loops/store/hub.mjs";
import { copyBacklog } from "../loops/test-support/test-backlog-files.mjs";
import { copyLoops } from "../loops/test-support/test-loops-files.mjs";
import { removeTemp, runGroup, tempDir } from "../loops/test-support/test-temp.mjs";
import { frozenDrift, hashOf } from "./backlog-frozen.mjs";
import { ON_HUB, archiveText, backlogText, rowsOf, snapshotOf, writeBacklog } from "./backlog-home.mjs";
import { normal, toRows, toTexts } from "./backlog-rows.mjs";
import { moveToHub, refreeze } from "./backlog-to-hub.mjs";
import * as fmt from "./format.mjs";
import { storeFor } from "./inbox-store.mjs";
import { hubInProcEnv } from "./test-hub-hook.mjs";
import { inProcHub } from "./test-hub-inproc.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const BACKLOG = new URL("./backlog.mjs", import.meta.url).pathname;
const DEAD_HUB = "postgres://fleet:none@127.0.0.1:9/fleet";
const ITEM = (
  /** @type {number} */ n,
  /** @type {string} */ title,
  status = "triaged",
) => `### B-${n} · bug · ${title}

- status: ${status}
- prd: garden
- owner:
- commit:
`;
const SEED = `# Backlog

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`fixes-x\` | standing | — | — | standing fixes |
| \`garden\` | — | — | \`beds/\` | the garden beds |

## Items

${ITEM(1, "Gate creaks in the wind")}
${ITEM(2, "Hose reel jams")}
- 2026-11-02 (keeper): the spring is bent
`;
const BACKLOG_FILE = "sample/backlog.md";
const ARCHIVE_FILE = "sample/backlog-archive.md";
const SWITCH = `sample/${ON_HUB}`;
const OK = { running: "9.9.9", digests: { sample: { machine: "shed-mac", running: "9.9.9" } }, machines: [] };

/** @param {string} cwd @param {string[]} args */
function git(cwd, ...args) {
  const r = runGroup("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
}

/** @type {string} */ let root;
/** @type {string} */ let template;
/** @type {{ backlog: string, archive: string }} */ let texts;
/** @type {{ base: string, dir: string, remote: string, config: string, clones: string }} */
let side;

const hubUrl = () => `pglite:${join(root, "hub")}`;
/** The in-process environment: this checkout's clone of the store, the test's hub. */
const envOf = (/** @type {Record<string, string>} */ over = {}) => ({
  ...process.env,
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
  RISA_INBOX_STORE_BACKOFF_MS: "0",
  RISA_MACHINE_CONFIG: join(root, "machine.json"),
  RISA_MACHINE_NAME: "shed-mac",
  RISA_CONFIG: side.config,
  RISA_INBOX_STORE: side.clones,
  RISA_HUB_URL: hubUrl(),
  ...hubInProcEnv(),
  ...over,
});
const config = () => loadConfig({ path: side.config, env: envOf() }).config;
/** The real hub, as the move calls it. */
const real = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: hubUrl() } });
const state = (project = "sample") => real("backlog.state", { project });
const hubIds = () =>
  real("backlog.read", { project: "sample", archived: true }).items.map((/** @type {any} */ x) => x.id);
/** The store as another machine's clone sees it. */
const elsewhere = () => storeFor(side.remote, { env: { RISA_INBOX_STORE: join(side.base, "other-clones") } });
const tipOf = (/** @type {string} */ file) => elsewhere().read(file);
const quiet = { log: () => {} };
/** moveToHub in this process, OK's release facts unless OPTS says otherwise. */
const move = (/** @type {Record<string, any>} */ opts = {}, /** @type {Record<string, string>} */ env = {}) =>
  moveToHub(config(), { ...OK, env: envOf(env), ...opts });
/** A hub that answers as the real one, but OVERRIDE[op] first. */
const fake =
  (/** @type {Record<string, (args: any) => any>} */ override) =>
  (/** @type {string} */ op, /** @type {any} */ args) => (override[op] ? override[op](args) : real(op, args));
/** The live hub's rows, rendered, equal the frozen files the switch on the tip names. */
function hubIsSwitch() {
  expect(state().live).toBe(true);
  const files = { backlog: tipOf(BACKLOG_FILE), archive: tipOf(ARCHIVE_FILE) };
  const sw = JSON.parse(/** @type {string} */ (tipOf(SWITCH)));
  expect({ backlog: sw.backlog, archive: sw.archive }).toEqual({
    backlog: hashOf(files.backlog),
    archive: hashOf(files.archive),
  });
  expect(toTexts(rowsOf(real("backlog.read", { project: "sample", archived: true })))).toEqual(files);
}
/** A newer backlog on the store's tip: B-4 added. */
const pushNewer = () =>
  elsewhere().write(
    BACKLOG_FILE,
    (t) => fmt.render(fmt.parse(`${t}\n${ITEM(4, "Moles under the lawn")}`)),
    "newer",
    quiet,
  );
/** Nothing moved: no switch on the store's tip, the project not live. */
function notMoved() {
  expect(tipOf(SWITCH)).toBeNull();
  expect(state().live).toBe(false);
}

/** `backlog …` as a child in the project's checkout. */
function backlog(
  /** @type {string[]} */ args,
  /** @type {Record<string, string>} */ env = {},
  cli = BACKLOG,
) {
  const r = runGroup("node", [cli, ...args], {
    cwd: side.dir,
    encoding: "utf8",
    env: { ...envOf(env), BACKLOG_BY: "keeper", BACKLOG_PICKUP: "off" },
  });
  return { status: r.status, out: String(r.stdout).trim(), err: String(r.stderr).trim() };
}

/** @type {() => void} */ let ownHub;
beforeAll(async () => {
  ownHub = inProcHub();
  root = realpathSync(tempDir("backlog-to-hub-"));
  const b = fmt.parse(SEED);
  const a = fmt.parse(`${fmt.ARCHIVE_PREAMBLE}\n\n## Items\n\n${ITEM(3, "Rake the gravel path", "landed")}`);
  texts = { backlog: fmt.render(b), archive: fmt.render(a) };
  expect(normal(texts)).toBe(true);
  template = join(root, "template-hub");
  const db = await connect(`pglite:${template}`);
  try {
    await migrate(db);
  } finally {
    await db.end();
  }
}, 180_000);
afterAll(() => {
  ownHub?.();
  removeTemp(root);
});

beforeEach(() => {
  const base = join(root, `t-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(base);
  rmSync(join(root, "hub"), { recursive: true, force: true });
  cpSync(template, join(root, "hub"), { recursive: true });
  const remote = join(base, "store.git");
  git(base, "init", "-q", "--bare", remote);
  const dir = join(base, "sample");
  git(base, "init", "-q", "-b", "dev", dir);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const cfg = join(dir, "risa.json");
  writeFileSync(
    cfg,
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, planning: true } }, null, 2),
  );
  writeFileSync(join(dir, ".gitignore"), ".loops/\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  side = { base, dir, remote, config: cfg, clones: join(base, "clones") };
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: dir, work: true }] }));
  elsewhere().writeFiles(
    [BACKLOG_FILE, ARCHIVE_FILE, "orchard/backlog.md"],
    () => ({
      [BACKLOG_FILE]: texts.backlog,
      [ARCHIVE_FILE]: texts.archive,
      "orchard/backlog.md": texts.backlog,
    }),
    "seed",
    quiet,
  );
});

describe("moveToHub", () => {
  it("copies and checks the files, writes the switch over them unchanged, and a second run is already", () => {
    expect(move()).toEqual({ moved: { items: 2, archived: 1, topics: 2 }, unchecked: [] });
    const sw = JSON.parse(/** @type {string} */ (tipOf(SWITCH)));
    expect(sw).toMatchObject({
      v: 1,
      project: "sample",
      backlog: hashOf(texts.backlog),
      archive: hashOf(texts.archive),
    });
    expect({ backlog: tipOf(BACKLOG_FILE), archive: tipOf(ARCHIVE_FILE) }).toEqual(texts);
    const env = envOf();
    expect(backlogText(config(), side.dir, { env })).toBe(texts.backlog);
    expect(archiveText(config(), side.dir, { env })).toBe(texts.archive);
    expect(state().live).toBe(true);
    expect(frozenDrift(config(), { env })).toBeNull();

    const tip = git(side.remote, "rev-parse", "main");
    expect(move()).toEqual({ already: true });
    expect(git(side.remote, "rev-parse", "main")).toBe(tip);
    // Another project in the same store: untouched, nothing of it on the hub.
    expect(tipOf("orchard/backlog.md")).toBe(texts.backlog);
    expect(tipOf(`orchard/${ON_HUB}`)).toBeNull();
    expect(state("orchard").rows).toBe(false);
  }, 120_000);

  it("refuses, moving nothing, for each thing that isn't ready", () => {
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const unplanned = { ...fixture, name: "sample", inbox: { repo: side.remote } };
    const down = () => {
      throw new HubDown("no answer");
    };
    const old = () => {
      throw new HubOld(3, 12);
    };
    /** @type {[string, () => any, RegExp][]} */
    const cases = [
      ["no planning store", () => moveToHub(unplanned, { ...OK, env: envOf() }), /to-store/],
      ["no hub", () => move({}, { RISA_HUB_URL: "" }), /no hub configured/],
      ["a hub down", () => move({ hub: down }), /the hub is down/],
      ["a hub without the tables", () => move({ hub: old }), /risa db migrate/],
      ["from a checkout", () => move({ running: null }), /installed release/],
      [
        "an older dispatcher",
        () => move({ digests: { sample: { machine: "barn-mac", running: "9.9.8" } } }),
        /barn-mac runs 9\.9\.8/,
      ],
      [
        "a dispatcher that doesn't say",
        () => move({ digests: { sample: { machine: "barn-mac", release: "9.9.9" } } }),
        /barn-mac doesn't say/,
      ],
      ["no digest", () => move({ digests: { orchard: OK.digests.sample } }), /no digest for sample/],
      [
        // A project with no pin: its digest's release is the checkout's, raised by a ship
        // before the dispatcher's link moved; only `running` counts.
        "a no-pin project's dispatcher not relinked",
        () => move({ digests: { sample: { machine: "barn-mac", release: "9.9.9", running: "9.9.8" } } }),
        /barn-mac runs 9\.9\.8/,
      ],
    ];
    for (const [what, run, why] of cases) {
      const r = run();
      expect(r, what).toEqual({ refused: expect.stringMatching(why) });
      notMoved();
    }
    // A file not in normal form (a duplicate id): named, nothing imported live.
    elsewhere().write(BACKLOG_FILE, (t) => `${t}\n${ITEM(1, "Gate creaks again")}`, "hand edit", quiet);
    expect(move()).toEqual({ refused: expect.stringMatching(/not in normal form \(first at B-1\).*doctor/) });
    notMoved();
  }, 180_000);

  it("names every machine it couldn't check, and moves all the same", () => {
    const r = move({ machines: ["shed-mac", "orchard-mac", "barn-mac"] });
    expect(r).toMatchObject({ unchecked: ["barn-mac", "orchard-mac"] });
    expect(tipOf(SWITCH)).not.toBeNull();
  }, 60_000);

  it("a read-back that differs is refused naming the item; the next run with a true hub moves", () => {
    const hub = fake({
      "backlog.read": (args) => {
        const r = real("backlog.read", args);
        for (const x of r.items) if (x.id === "B-2") x.notes = x.notes.replace("bent", "broken");
        return r;
      },
    });
    expect(move({ hub })).toEqual({ refused: expect.stringMatching(/first at B-2/) });
    notMoved();
    expect(move()).toMatchObject({ moved: { items: 2 } });
    expect(state().live).toBe(true);
  }, 60_000);

  it("a push that loses the race imports again from the new tip", () => {
    let pushed = false;
    const hub = fake({
      "backlog.import": (args) => {
        if (!pushed) {
          pushed = true;
          elsewhere().write(
            BACKLOG_FILE,
            (t) => fmt.render(fmt.parse(`${t}\n${ITEM(4, "Moles under the lawn")}`)),
            "older",
            quiet,
          );
        }
        return real("backlog.import", args);
      },
    });
    expect(move({ hub })).toMatchObject({ moved: { items: 3 } });
    expect(hubIds()).toContain("B-4");
    const sw = JSON.parse(/** @type {string} */ (tipOf(SWITCH)));
    expect(sw.backlog).toBe(hashOf(tipOf(BACKLOG_FILE)));
  }, 60_000);

  it("a crash after the import, before the switch: nothing live, and a rerun moves", () => {
    const hub = fake({
      "backlog.read": () => {
        throw new Error("crashed");
      },
    });
    expect(() => move({ hub })).toThrow("crashed");
    expect(state()).toMatchObject({ rows: true, live: false });
    notMoved();
    expect(move()).toMatchObject({ moved: { items: 2 } });
    expect(state().live).toBe(true);
  }, 60_000);

  it.each(["a first write", "a rerun"])(
    "a crash after the switch, before the confirm: read from the hub, and %s makes it live",
    (then) => {
      const hub = fake({
        "backlog.confirm": () => {
          throw new Error("crashed");
        },
      });
      expect(() => move({ hub })).toThrow("crashed");
      expect(tipOf(SWITCH)).not.toBeNull();
      expect(state().live).toBe(false);
      const env = envOf();
      expect(backlogText(config(), side.dir, { env })).toBe(texts.backlog);
      if (then === "a rerun") expect(move()).toEqual({ already: true });
      else
        writeBacklog(
          config(),
          (t) => ({ backlog: fmt.render(fmt.parse(`${t.backlog}\n${ITEM(4, "Moles under the lawn")}`)) }),
          "add",
          { env },
        );
      expect(state().live).toBe(true);
    },
    60_000,
  );

  it("a second clone that hasn't fetched the move answers already, and the hub keeps what was filed since", () => {
    const second = { RISA_INBOX_STORE: join(side.base, "second-clones") };
    expect(storeFor(side.remote, { env: second }).read(SWITCH)).toBeNull();
    expect(move()).toMatchObject({ moved: { items: 2 } });
    writeBacklog(
      config(),
      (t) => ({ backlog: fmt.render(fmt.parse(`${t.backlog}\n${ITEM(4, "Moles under the lawn")}`)) }),
      "add",
      { env: envOf() },
    );
    expect(move({}, second)).toEqual({ already: true });
    expect(hubIds()).toContain("B-4");
  }, 60_000);

  // Two machines move while the backlog changes: B read the older tip, A imports the newer
  // one and pushes its switch, then B's older import lands before any confirm.
  it("an older import landing after another machine's switch is never confirmed: A confirms first", () => {
    const second = { RISA_INBOX_STORE: join(side.base, "second-clones") };
    /** @type {any} */ let a;
    let stale = false;
    const b = move(
      {
        hub: fake({
          "backlog.import": (bArgs) => {
            if (stale) return real("backlog.import", bArgs);
            stale = true;
            pushNewer();
            /** @type {any} */ let staleImport;
            a = move({
              hub: fake({
                "backlog.confirm": (args) => {
                  // B's older import, between A's switch and A's confirm.
                  staleImport ??= real("backlog.import", bArgs);
                  return real("backlog.confirm", args);
                },
              }),
            });
            return staleImport;
          },
        }),
      },
      second,
    );
    expect(a).toMatchObject({ moved: { items: 3 } });
    // B reads back A's live rows, not its older files: refused, nothing written.
    expect(b).toEqual({ refused: expect.stringMatching(/first at B-4/) });
    hubIsSwitch();
    expect(hubIds()).toContain("B-4");
  }, 120_000);

  it("an older import landing after another machine's switch is never confirmed: B confirms first", () => {
    const second = { RISA_INBOX_STORE: join(side.base, "second-clones") };
    let stale = false;
    const b = move(
      {
        hub: fake({
          "backlog.import": (bArgs) => {
            if (!stale) {
              stale = true;
              pushNewer();
              // A imports the newer tip and pushes its switch, then stops before its confirm.
              const paused = fake({
                "backlog.confirm": () => {
                  throw new Error("paused");
                },
              });
              expect(() => move({ hub: paused })).toThrow("paused");
              expect(state().live).toBe(false);
            }
            return real("backlog.import", bArgs);
          },
        }),
      },
      second,
    );
    // B's push lost to A's switch; its confirm found its own older rows stale, imported the
    // switch's files again and confirmed those.
    expect(b).toEqual({ already: true });
    hubIsSwitch();
    expect(hubIds()).toContain("B-4");
    // A's own confirm, run again, confirms the same rows.
    expect(move()).toEqual({ already: true });
    hubIsSwitch();
  }, 120_000);

  it("a confirm or a first write naming another snapshot leaves the project not live", () => {
    const rows = { preamble: "", archivePreamble: null, items: [], topics: [] };
    real("backlog.import", {
      project: "sample",
      ...rows,
      snapshot: snapshotOf({ backlog: "a", archive: null }),
    });
    const other = snapshotOf({ backlog: "b", archive: null });
    expect(real("backlog.confirm", { project: "sample", snapshot: other })).toEqual({
      ok: false,
      stale: true,
    });
    expect(real("backlog.write", { project: "sample", rev: 1, put: [], snapshot: other })).toEqual({
      ok: false,
      stale: true,
    });
    expect(state()).toMatchObject({ live: false, rev: 1 });
  }, 60_000);

  it("a write read on an older import, landing after the confirm imported the switch's files again, edits again", () => {
    // The newer tip changes B-2's notes; A imports it and pushes its switch, not confirmed.
    elsewhere().write(
      BACKLOG_FILE,
      (t) =>
        t.replace("the spring is bent", "the spring is bent\n- 2026-11-03 (keeper): replaced the spring"),
      "newer",
      quiet,
    );
    const paused = fake({
      "backlog.confirm": () => {
        throw new Error("paused");
      },
    });
    expect(() => move({ hub: paused })).toThrow("paused");
    // Another machine's older import lands after it.
    real("backlog.import", {
      project: "sample",
      ...toRows(texts),
      snapshot: snapshotOf({ backlog: hashOf(texts.backlog), archive: hashOf(texts.archive) }),
    });
    // A claim reads that older import; before its write lands a rerun's confirm imports the
    // switch's files again and makes them live.
    let rerun = false;
    const hub = fake({
      "backlog.write": (args) => {
        if (!rerun) {
          rerun = true;
          expect(move()).toEqual({ already: true });
        }
        return real("backlog.write", args);
      },
    });
    writeBacklog(
      config(),
      (t) => {
        const b = fmt.parse(/** @type {string} */ (t.backlog));
        fmt.setField(/** @type {any} */ (b.items.find((x) => x.id === "B-2")), "owner", "keeper");
        return { backlog: fmt.render(b) };
      },
      "claim",
      { env: envOf(), hub },
    );
    const b2 = real("backlog.read", { project: "sample" }).items.find(
      (/** @type {any} */ x) => x.id === "B-2",
    );
    expect(b2).toMatchObject({ owner: "keeper", notes: expect.stringContaining("replaced the spring") });
    expect(state().live).toBe(true);
  }, 120_000);

  it("a write as a child, after an interrupted move and an older import, imports the switch's files again", () => {
    pushNewer();
    const paused = fake({
      "backlog.confirm": () => {
        throw new Error("paused");
      },
    });
    expect(() => move({ hub: paused })).toThrow("paused");
    real("backlog.import", {
      project: "sample",
      ...toRows(texts),
      snapshot: snapshotOf({ backlog: hashOf(texts.backlog), archive: hashOf(texts.archive) }),
    });
    // The child loads no mover: the stale answer's repair loads with the backlog's home.
    const r = backlog(["note", "B-2", "the cedar boards are in"]);
    expect(r, r.err).toMatchObject({ status: 0, out: "noted B-2" });
    expect(hubIds()).toContain("B-4");
    const b2 = real("backlog.read", { project: "sample" }).items.find(
      (/** @type {any} */ x) => x.id === "B-2",
    );
    expect(b2.notes).toContain("the cedar boards are in");
    expect(state().live).toBe(true);
  }, 120_000);

  it("a direct write that finds the switch already in the clone stops before any hub call", () => {
    expect(move()).toMatchObject({ moved: {} });
    const before = state();
    const hub = fake({
      "backlog.write": () => {
        throw new Error("no hub write expected");
      },
    });
    expect(() =>
      writeBacklog(config(), (t) => ({ backlog: t.backlog }), "add", {
        env: envOf(),
        hub,
        stopOnSwitch: true,
      }),
    ).toThrow(expect.objectContaining({ name: "SwitchFound" }));
    expect(state()).toEqual(before);
  }, 60_000);

  it("refreeze records the frozen files' new hashes; on a project not moved it is refused", () => {
    expect(refreeze(config(), { env: envOf() })).toEqual({
      refused: expect.stringMatching(/not on the hub/),
    });
    expect(move()).toMatchObject({ moved: {} });
    elsewhere().write(BACKLOG_FILE, (t) => `${t}\n<!-- an older release -->\n`, "older", quiet);
    const env = envOf();
    storeFor(side.remote, { env }).read(BACKLOG_FILE); // the clone fetches the older write
    expect(frozenDrift(config(), { env })).not.toBeNull();
    const r = backlog(["to-hub", "--refreeze"]);
    expect(r, r.err).toMatchObject({
      status: 0,
      out: expect.stringMatching(/^backlog: frozen again at [0-9a-f]{7}$/),
    });
    storeFor(side.remote, { env }).read(BACKLOG_FILE);
    expect(JSON.parse(/** @type {string} */ (tipOf(SWITCH))).backlog).toBe(hashOf(tipOf(BACKLOG_FILE)));
    expect(frozenDrift(config(), { env })).toBeNull();
  }, 60_000);
});

describe("backlog to-hub, as a child", () => {
  it("from an installed release moves and names the machines not checked; again, already; a dead hub on a fresh store refuses", () => {
    const home = join(root, "home");
    const rel = join(home, ".risa", "releases", "v9.9.9");
    // The command and what it loads (the move lazily), and the hub child hubCall spawns.
    copyBacklog(rel, { roots: ["backlog/backlog.mjs", "backlog/backlog-to-hub.mjs"] });
    copyLoops(rel, { roots: ["loops/store/hub-ops.mjs", "loops/store/hub.mjs"] });
    cpSync(join(ROOT, "db"), join(rel, "db"), { recursive: true });
    cpSync(join(ROOT, "package.json"), join(rel, "package.json"));
    symlinkSync(join(ROOT, "node_modules"), join(rel, "node_modules"));
    const cli = join(rel, "backlog", "backlog.mjs");
    elsewhere().writeFiles(
      ["sample.status.json", "barn-mac.machine.json", "orchard-mac.machine.json"],
      () => ({
        "sample.status.json": JSON.stringify({
          v: 1,
          project: "sample",
          machine: "shed-mac",
          release: "9.9.9",
          running: "9.9.9",
        }),
        "barn-mac.machine.json": "{}",
        "orchard-mac.machine.json": "{}",
      }),
      "records",
      quiet,
    );
    // The release's own hub child, never this checkout's in-process run.
    const env = { HOME: home, T_HUB_INPROC: "" };
    const r = backlog(["to-hub"], env, cli);
    expect({ status: r.status, out: r.out }, r.err).toEqual({
      status: 0,
      out: [
        "backlog: moved to the hub (2 items, 1 archived, 2 topics); the git files stay, frozen",
        "not checked: barn-mac (an older release there reads the frozen copy until it is on this release)",
        "not checked: orchard-mac (an older release there reads the frozen copy until it is on this release)",
      ].join("\n"),
    });
    expect(backlog(["to-hub"], env, cli)).toMatchObject({ status: 0, out: "backlog: already on the hub" });

    // A fresh store, the hub dead.
    const fresh = join(side.base, "fresh.git");
    git(side.base, "init", "-q", "--bare", fresh);
    const cfg = JSON.parse(readFileSync(side.config, "utf8"));
    writeFileSync(side.config, JSON.stringify({ ...cfg, inbox: { repo: fresh, planning: true } }));
    const dead = backlog(["to-hub"], { RISA_HUB_URL: DEAD_HUB });
    expect(dead).toMatchObject({
      status: 1,
      err: expect.stringMatching(/^backlog: not moved: the hub is down/),
    });
  }, 180_000);
});
