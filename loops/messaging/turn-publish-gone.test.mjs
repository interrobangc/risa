// The turn publisher's gone rule (loops/messaging/turn-publish.ts, RISA-4304, RISA-4307) on one
// freshHub for the file: a failed scan loses no session, and a gone Codex session is set aside
// before any hub call. Projects, machines, sessions and runs are fictional.
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HubDown, HubOld, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { publishTurns } from "./turn-publish.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const MACHINE = "galley";
const T0 = Date.parse("2026-11-30T09:00:00.000Z");
const at = (/** @type {number} */ s) => new Date(T0 + s * 1000).toISOString();

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("turn-publish-gone");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

const call = (/** @type {string} */ op, /** @type {any} */ args) => OPS[op](db, args);
/** A call whose `turns.draft` with `text: null` (a clear), or with ALL any draft, fails. */
const failingDraft =
  (all = false) =>
  async (/** @type {string} */ op, /** @type {any} */ args) => {
    if (op === "turns.draft" && (all || args.text === null)) throw new Error("hub down");
    return call(op, args);
  };

let p = 0;
/** A project no other test uses, with one Codex session `cellar-cask`'s files. */
function project() {
  const name = `cellar-${p++}`;
  const sessions = join(dir, name, ".sessions");
  const headless = join(sessions, ".headless");
  mkdirSync(headless, { recursive: true });
  /** @type {Map<string, any>} */
  const cursors = new Map();
  const line = (/** @type {string} */ run, /** @type {number} */ n, /** @type {string} */ text) =>
    JSON.stringify({ run, n, role: "assistant", text, at: at(n) }) + "\n";
  return {
    name,
    headless,
    cursors,
    turns: join(headless, "cellar-cask.codex.turns.jsonl"),
    draft: join(headless, "cellar-cask.codex.draft.json"),
    rows: [{ name: "cellar-cask", cli: "codex" }],
    line,
    writeDraft: (/** @type {string} */ run, /** @type {number} */ n, /** @type {string} */ text) =>
      writeFileSync(
        join(headless, "cellar-cask.codex.draft.json"),
        JSON.stringify({ run, n, text, at: at(n) }),
      ),
    asides: () => readdirSync(headless).filter((f) => f.includes(".kept-")),
    /** One round; SCANNED false leaves the project out of `scanned` (its scan failed). */
    scan: (/** @type {any[]} */ rows, /** @type {any} */ { scanned = true, ...opts } = {}) =>
      publishTurns({
        scanned: scanned ? [[name, rows]] : [],
        dirs: new Map([[name, sessions]]),
        machine: MACHINE,
        cursors,
        call,
        log: () => {},
        ...opts,
      }),
    stored: async () =>
      (
        await db.query("select run, n, text from session_turns where project = $1 order by run, n", [name])
      ).map((/** @type {any} */ r) => `${r.run} ${r.n} ${r.text}`),
    drafts: async () =>
      (await db.query("select run, n, text from session_drafts where project = $1", [name])).map(
        (/** @type {any} */ r) => `${r.run} ${r.n} ${r.text}`,
      ),
  };
}

describe("publishTurns' gone rule", () => {
  it("leaves a session of a project whose scan failed alone, and sets it aside once its project scans empty", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Racked."));
    pr.writeDraft("thr-1", 1, "Bung");
    expect(await pr.scan(pr.rows)).toEqual({ sent: 1, failed: 0 });
    expect(await pr.drafts()).toEqual(["thr-1 1 Bung"]);

    expect(await pr.scan([], { scanned: false })).toEqual({ sent: 0, failed: 0 });
    expect(existsSync(pr.turns)).toBe(true);
    expect(existsSync(pr.draft)).toBe(true);
    expect(pr.asides()).toEqual([]);
    expect([...pr.cursors.values()].map((c) => c.draft?.text)).toEqual(["Bung"]);
    expect(await pr.drafts()).toEqual(["thr-1 1 Bung"]);

    expect(await pr.scan([])).toEqual({ sent: 0, failed: 0 });
    expect(readdirSync(pr.headless)).toEqual([]);
    expect(pr.cursors.size).toBe(0);
    expect(await pr.drafts()).toEqual([]);
  });

  it("sets a gone session aside before its draft clear fails, and clears it and removes the file next round", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-2", 0, "Corked."));
    pr.writeDraft("thr-2", 1, "Lab");
    await pr.scan(pr.rows);

    expect(await pr.scan([], { call: failingDraft(true) })).toEqual({ sent: 0, failed: 1 });
    expect(existsSync(pr.turns)).toBe(false);
    expect(existsSync(pr.draft)).toBe(false);
    expect(pr.asides()).toHaveLength(1);
    expect(await pr.drafts()).toEqual(["thr-2 1 Lab"]);

    expect(await pr.scan([])).toEqual({ sent: 0, failed: 0 });
    expect(await pr.drafts()).toEqual([]);
    expect(readdirSync(pr.headless)).toEqual([]);
    expect(pr.cursors.size).toBe(0);
  });

  it("sends a resumed session's turns only after those its killed driver left, a failed send of them included (RISA-6043)", async () => {
    const pr = project();
    writeFileSync(pr.turns.replace(".turns.jsonl", ".turns.aside-1.jsonl"), pr.line("thr-1", 0, "Racked."));
    writeFileSync(pr.turns, pr.line("thr-1", 900, "Corked."));
    // The hub is down for the first append alone.
    let fails = 1;
    const once = async (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "turns.append" && fails-- > 0) throw new Error("hub down");
      return call(op, args);
    };
    expect(await pr.scan(pr.rows, { call: once })).toMatchObject({ sent: 0, failed: 1 });
    expect(await pr.scan(pr.rows, { call: once })).toMatchObject({ sent: 2, failed: 0 });
    expect(await pr.stored()).toHaveLength(2);
    expect(pr.asides()).toEqual([]);
  });

  /** A call that refuses the appends holding the text TEXT, as the hub does a row it can't store. */
  const refusing =
    (/** @type {string} */ text) => async (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "turns.append" && args.turns.some((/** @type {any} */ t) => t.text === text))
        throw Object.assign(new Error("no such row"), { code: "22P02" });
      return call(op, args);
    };
  const today = (
    /** @type {string} */ run,
    /** @type {number} */ n,
    /** @type {string} */ text,
    daysAgo = 0,
  ) =>
    JSON.stringify({
      run,
      n,
      role: "assistant",
      text,
      at: new Date(Date.now() - daysAgo * 24 * 60 * 60_000).toISOString(),
    }) + "\n";

  it("sends a thread's later turns past a file refused for ten minutes, and that one's still once it can be (RISA-6070)", async () => {
    const pr = project();
    const aside = pr.turns.replace(".turns.jsonl", ".turns.aside-1.jsonl");
    writeFileSync(aside, today("thr-1", 0, "Racked."));
    writeFileSync(pr.turns, today("thr-1", 900, "Corked."));
    const stuck = new Map();
    const start = Date.now();
    const scanAt = (/** @type {number} */ minute, /** @type {any} */ opts = {}) =>
      pr.scan(pr.rows, { now: start + minute * 60_000, stuck, ...opts });
    const refused = { call: refusing("Racked.") };
    for (let minute = 0; minute < 10; minute++)
      expect(await scanAt(minute, refused)).toEqual({ sent: 0, failed: 1 });
    // An older release's tender would take it for sent now, by a name it knows.
    expect(readdirSync(pr.headless).filter((f) => f.includes(".aside-"))).toEqual([]);
    expect(await scanAt(10, refused)).toEqual({ sent: 1, failed: 1 });
    // A restarted tender neither holds the later ones back anew nor takes it for stored.
    pr.cursors.clear();
    stuck.clear();
    writeFileSync(pr.turns, today("thr-1", 900, "Corked.") + today("thr-1", 901, "Sold."));
    expect(await scanAt(11, refused)).toEqual({ sent: 1, failed: 1 });
    expect(await scanAt(12)).toEqual({ sent: 1, failed: 0 });
    expect(await pr.stored()).toEqual(["thr-1 0 Racked.", "thr-1 900 Corked.", "thr-1 901 Sold."]);
    expect([pr.asides(), stuck.size]).toEqual([[], 0]);
  });

  it("keeps the order after a restart too, where a file was sent in part", async () => {
    const pr = project();
    const lines = [today("thr-1", 0, "Racked."), today("thr-1", 1, "Fined.")];
    writeFileSync(pr.turns, lines.join(""));
    await pr.scan(pr.rows);
    // The tender starts afresh, with the file set aside meanwhile.
    pr.cursors.clear();
    const aside = pr.turns.replace(".turns.jsonl", ".turns.aside-1.jsonl");
    writeFileSync(aside, lines.join("") + today("thr-1", 2, "Sold."));
    writeFileSync(pr.turns, today("thr-1", 900, "Corked."));
    expect(await pr.scan(pr.rows, { call: refusing("Sold.") })).toEqual({ sent: 0, failed: 1 });
  });

  /** Scans PR for ROWS at a minute of its clock, the stuck ones kept; `restart` starts the tender afresh. */
  const clocked = (/** @type {ReturnType<typeof project>} */ pr, /** @type {any} */ opts = {}) => {
    const stuck = new Map();
    const start = Date.now();
    return {
      scanAt: (/** @type {number} */ minute, /** @type {any} */ more = {}) =>
        pr.scan(opts.rows ?? pr.rows, { now: start + minute * 60_000, stuck, ...opts, ...more }),
      restart: () => {
        pr.cursors.clear();
        stuck.clear();
      },
    };
  };
  const setAsideFile = (/** @type {ReturnType<typeof project>} */ pr) =>
    pr.turns.replace(".turns.jsonl", ".turns.kept-1.jsonl");

  it("holds back only its own thread for an older release's file that can't be renamed, for ten minutes (RISA-6124, RISA-6131)", async () => {
    const pr = project();
    writeFileSync(pr.turns.replace(".turns.jsonl", ".turns.aside-1.jsonl"), today("thr-1", 0, "Racked."));
    writeFileSync(pr.turns, today("thr-1", 900, "Corked."));
    writeFileSync(join(pr.headless, "cellar-keg.codex.turns.jsonl"), today("thr-2", 0, "Tapped."));
    const rows = [...pr.rows, { name: "cellar-keg", cli: "codex" }];
    const { scanAt } = clocked(pr, { rows });
    // Read as ever, but no name in the folder changes.
    chmodSync(pr.headless, 0o555);
    try {
      expect(await scanAt(0)).toEqual({ sent: 1, failed: 1 });
      expect(await pr.stored()).toEqual(["thr-2 0 Tapped."]);
      for (let minute = 1; minute < 10; minute++)
        expect(await scanAt(minute)).toEqual({ sent: 0, failed: 1 });
      expect(await scanAt(10)).toEqual({ sent: 1, failed: 1 });
    } finally {
      chmodSync(pr.headless, 0o755);
    }
    expect(await scanAt(11)).toEqual({ sent: 1, failed: 0 });
    expect(await pr.stored()).toEqual(["thr-1 0 Racked.", "thr-1 900 Corked.", "thr-2 0 Tapped."]);
  });

  it("lets a thread go on past a file that can't be renamed and owes no turn (RISA-6124)", async () => {
    const pr = project();
    writeFileSync(pr.turns, today("thr-1", 0, "Racked."));
    await pr.scan(pr.rows);
    pr.cursors.clear();
    writeFileSync(pr.turns.replace(".turns.jsonl", ".turns.aside-1.jsonl"), today("thr-1", 0, "Racked."));
    writeFileSync(pr.turns, today("thr-1", 900, "Corked."));
    chmodSync(pr.headless, 0o555);
    try {
      expect(await pr.scan(pr.rows)).toEqual({ sent: 1, failed: 1 });
    } finally {
      chmodSync(pr.headless, 0o755);
    }
  });

  it("sends a thread that went past a file it can't read on at once after a restart, and one that didn't waits (RISA-6120)", async () => {
    const pr = project();
    writeFileSync(setAsideFile(pr), today("thr-1", 0, "Racked."));
    chmodSync(setAsideFile(pr), 0o000);
    writeFileSync(pr.turns, today("thr-1", 900, "Corked."));
    const { scanAt, restart } = clocked(pr);
    expect(await scanAt(0)).toEqual({ sent: 0, failed: 1 });
    restart();
    for (let minute = 0; minute < 10; minute++) expect(await scanAt(minute)).toEqual({ sent: 0, failed: 1 });
    expect(await scanAt(10)).toEqual({ sent: 1, failed: 1 });
    restart();
    writeFileSync(pr.turns, today("thr-1", 900, "Corked.") + today("thr-1", 901, "Sold."));
    expect(await scanAt(11)).toEqual({ sent: 1, failed: 1 });
    chmodSync(setAsideFile(pr), 0o644);
    expect(await scanAt(12)).toEqual({ sent: 1, failed: 0 });
  });

  it("knows an unnumbered turn the hub has gone past by its place, as the send numbers it (RISA-6132)", async () => {
    const pr = project();
    const bare = (/** @type {string} */ text) =>
      JSON.stringify({ run: "thr-1", role: "user", text, at: new Date().toISOString() }) + "\n";
    writeFileSync(setAsideFile(pr), bare("Racked."));
    writeFileSync(pr.turns, today("thr-1", 900, "Corked."));
    const { scanAt, restart } = clocked(pr, { call: refusing("Racked.") });
    for (let minute = 0; minute <= 10; minute++) await scanAt(minute);
    restart();
    writeFileSync(pr.turns, today("thr-1", 900, "Corked.") + today("thr-1", 901, "Sold."));
    expect(await scanAt(11)).toEqual({ sent: 1, failed: 1 });
  });

  it("takes no trimmed turn for one still owed, which would let later ones past (RISA-6133)", async () => {
    const pr = project();
    const lines = today("thr-1", 0, "Racked.", 31) + today("thr-1", 1, "Fined.");
    writeFileSync(pr.turns, lines);
    await pr.scan(pr.rows);
    await db.query("delete from session_turns where project = $1 and n = 0", [pr.name]);
    pr.cursors.clear();
    writeFileSync(setAsideFile(pr), lines + today("thr-1", 2, "Sold."));
    writeFileSync(pr.turns, today("thr-1", 900, "Corked."));
    expect(await pr.scan(pr.rows, { call: refusing("Sold.") })).toEqual({ sent: 0, failed: 1 });
  });

  it("says why it can't tell what went past a file, beside why that file failed (RISA-6134)", async () => {
    const pr = project();
    writeFileSync(setAsideFile(pr), today("thr-1", 0, "Racked."));
    writeFileSync(pr.turns, today("thr-1", 900, "Corked."));
    /** @type {string[]} */
    const said = [];
    let asked = 0;
    const cut = async (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "turns.stored" && asked++ > 0) throw new Error("the cellar door is shut");
      return refusing("Racked.")(op, args);
    };
    const log = (/** @type {string} */ line) => said.push(line);
    expect(await pr.scan(pr.rows, { call: cut, log })).toEqual({ sent: 0, failed: 1 });
    expect(said.some((l) => l.includes("no such row"))).toBe(true);
    expect(said.some((l) => l.includes("the cellar door is shut"))).toBe(true);
  });

  it("leaves a new session's files alone where the old one's draft couldn't be removed (RISA-6130)", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Old."));
    await pr.scan(pr.rows);
    // A folder in its place isn't removed as a file is.
    mkdirSync(pr.draft);
    expect(await pr.scan([])).toMatchObject({ failed: 1 });
    rmSync(pr.draft, { recursive: true });
    // The next scan's rows were made before the new session began.
    const at = Date.now() - 5000;
    writeFileSync(pr.turns, pr.line("thr-2", 0, "New."));
    pr.writeDraft("thr-2", 1, "Fresh");
    expect(await pr.scan([], { at })).toEqual({ sent: 0, failed: 0 });
    expect(readdirSync(pr.headless).sort()).toEqual([pr.draft, pr.turns].map((f) => basename(f)).sort());
  });

  it("leaves a draft written after the rows were made to the next scan, which knows whose it is (RISA-6224)", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Old."));
    await pr.scan(pr.rows);
    // A new session of the name began once the rows were made, and wrote its draft.
    const at = Date.now() - 5000;
    pr.writeDraft("thr-2", 1, "Fresh");
    expect(await pr.scan([], { at })).toEqual({ sent: 0, failed: 0 });
    expect(existsSync(pr.draft)).toBe(true);
    expect(pr.asides()).toEqual([]);
    await pr.scan(pr.rows);
    expect(await pr.drafts()).toEqual(["thr-2 1 Fresh"]);
    // It was the old session's last after all: the next rows are later than it.
    await pr.scan([]);
    expect(readdirSync(pr.headless)).toEqual([]);
    expect(await pr.drafts()).toEqual([]);
  });

  it("finds the time of a turn that ends one read in the next, and sends no trimmed one again (RISA-6129)", async () => {
    const pr = project();
    const bare = JSON.stringify({
      run: "thr-1",
      n: 0,
      role: "user",
      text: "x".repeat(8 * 1024 * 1024 - 200),
    });
    writeFileSync(
      pr.turns,
      bare + "\n" + today("thr-1", 1, "Racked. ".repeat(40), 31) + today("thr-1", 2, "Corked."),
    );
    const at = new Date().toISOString();
    const turn = {
      project: pr.name,
      session: "cellar-cask",
      run: "thr-1",
      n: 2,
      role: "assistant",
      text: "Corked.",
      at,
    };
    await call("turns.append", { machine: MACHINE, turns: [turn] });
    expect(await pr.scan(pr.rows)).toEqual({ sent: 0, failed: 0 });
  });

  it("lets a resumed session's turns past its old file at once when that was refused for ten minutes while it ran", async () => {
    const pr = project();
    writeFileSync(pr.turns, today("thr-1", 0, "Racked."));
    const stuck = new Map();
    /** @type {any[]} */
    const told = [];
    const start = Date.now();
    const scanAt = (/** @type {number} */ minute, /** @type {any[]} */ rows) =>
      pr.scan(rows, {
        now: start + minute * 60_000,
        at: start + minute * 60_000,
        stuck,
        call: refusing("Racked."),
        tellStuck: async (/** @type {any} */ what) => told.push(what) > 0,
      });
    for (let minute = 0; minute < 10; minute++) await scanAt(minute, pr.rows);
    expect(await scanAt(10, [])).toEqual({ sent: 0, failed: 1 });
    writeFileSync(pr.turns, today("thr-1", 900, "Corked."));
    expect(await scanAt(11, pr.rows)).toEqual({ sent: 1, failed: 1 });
    // Told once, by the name the file has now.
    expect(told.map((t) => t.file)).toEqual([join(pr.headless, pr.asides()[0])]);
  });

  it("doesn't bring back a turn the hub has trimmed, and sends one with no time that may never have been there", async () => {
    const pr = project();
    const bare = (/** @type {number} */ n) =>
      JSON.stringify({ run: "thr-1", n, role: "user", text: `turn ${n}` }) + "\n";
    writeFileSync(
      pr.turns,
      bare(0) + today("thr-1", 1, "Racked.", 31) + bare(2) + today("thr-1", 3, "Corked."),
    );
    await pr.scan(pr.rows);
    await db.query("delete from session_turns where project = $1 and n < 3", [pr.name]);
    pr.cursors.clear();
    expect(await pr.scan(pr.rows)).toEqual({ sent: 1, failed: 0 });
    expect(await pr.stored()).toEqual(["thr-1 2 turn 2", "thr-1 3 Corked."]);
  });

  it("sends no file set aside while the folder can't be listed: an older one may be in it", async () => {
    const pr = project();
    const refused = { call: refusing("Corked.") };
    writeFileSync(pr.turns, today("thr-1", 900, "Corked."));
    await pr.scan(pr.rows, refused);
    await pr.scan([], { at: Date.now() + 60_000, ...refused });
    expect(pr.asides()).toHaveLength(1);
    const [cursor] = pr.cursors.values();
    // A set-aside file known by its cursor, in a folder whose place a file has taken.
    pr.cursors.set(
      "known",
      cursor ?? {
        offset: 0,
        runs: new Map(),
        source: {
          file: join(pr.headless, pr.asides()[0]),
          cli: "codex",
          project: pr.name,
          session: "cellar-cask",
          aside: true,
        },
      },
    );
    renameSync(pr.headless, `${pr.headless}-away`);
    writeFileSync(pr.headless, "");
    const cut = await pr.scan([]);
    rmSync(pr.headless);
    renameSync(`${pr.headless}-away`, pr.headless);
    expect(cut).toEqual({ sent: 0, failed: 1 });
    pr.cursors.delete("known");
    expect(await pr.scan([])).toEqual({ sent: 1, failed: 0 });
  });

  it("stores a turn with half a character in it", async () => {
    const pr = project();
    writeFileSync(pr.turns, today("thr-1", 0, "a\ud83db"));
    expect(await pr.scan(pr.rows)).toEqual({ sent: 1, failed: 0 });
    expect(await pr.stored()).toEqual(["thr-1 0 a\ufffdb"]);
  });

  it("reads a new session's file from its start though the old one's draft file couldn't be removed", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Old."));
    await pr.scan(pr.rows);
    // A folder in its place isn't removed as a file is.
    mkdirSync(pr.draft);
    for (let i = 0; i < 2; i++) expect(await pr.scan([])).toMatchObject({ failed: 1 });
    rmSync(pr.draft, { recursive: true });
    writeFileSync(
      pr.turns,
      pr.line("thr-2", 0, "A new cask, filled and sealed.") + pr.line("thr-2", 1, "Done."),
    );
    expect(await pr.scan(pr.rows)).toEqual({ sent: 2, failed: 0 });
  });

  it("tells each day of a file that fails for ten minutes for a reason of its own, no outage of the hub counted (RISA-6070)", async () => {
    const pr = project();
    writeFileSync(pr.turns, today("thr-1", 0, "Racked."));
    const stuck = new Map();
    /** @type {any[]} */
    const told = [];
    let tells = false;
    const start = Date.now();
    const tellStuck = async (/** @type {any} */ what) => {
      told.push(what);
      return tells;
    };
    const scans = async (/** @type {number[]} */ minutes, /** @type {any} */ how) => {
      for (const m of minutes)
        expect(
          await pr.scan(pr.rows, { now: start + m * 60_000, stuck, tellStuck, call: how }),
        ).toMatchObject({ sent: 0, failed: 1 });
    };
    /** Every minute from FROM up to TO. */
    const each = (/** @type {number} */ from, /** @type {number} */ to) =>
      Array.from({ length: to - from }, (_, i) => from + i);
    await scans(each(0, 12), async () => {
      throw new HubDown("the hub is out");
    });
    expect([told, stuck.size]).toEqual([[], 0]);
    // An hour with no try between them counts as one minute.
    await scans([...each(20, 25), ...each(85, 90)], refusing("Racked."));
    expect(told).toEqual([]);
    // A telling that failed is tried again ten minutes on, one that went well a day on.
    await scans(each(90, 99), refusing("Racked."));
    expect(told).toMatchObject([
      { session: "cellar-cask", file: pr.turns, why: "no such row", since: start + 20 * 60_000 },
    ]);
    tells = true;
    await scans(each(99, 120), refusing("Racked."));
    expect(told).toHaveLength(2);
    await scans([24 * 60 + 90, 24 * 60 + 101, 24 * 60 + 102], refusing("Racked."));
    expect(told).toHaveLength(3);
  });

  it("starts a new session of the same name from offset 0 and keeps its own draft when the old one's aside is sent", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-3", 0, "Old."));
    pr.writeDraft("thr-3", 1, "Stale");
    await pr.scan(pr.rows);
    expect(await pr.scan([], { call: failingDraft() })).toEqual({ sent: 0, failed: 1 });
    expect(pr.asides()).toHaveLength(1);

    // The new session's first line is longer than the old file was: an old offset would skip it.
    writeFileSync(
      pr.turns,
      pr.line("thr-4", 0, "A new cask, filled and sealed.") + pr.line("thr-4", 1, "Done."),
    );
    pr.writeDraft("thr-4", 2, "Fresh");
    // No clear is tried while the new session holds the name: a tried one would fail here.
    expect(await pr.scan(pr.rows, { call: failingDraft() })).toEqual({ sent: 2, failed: 0 });
    expect(pr.asides()).toEqual([]);
    expect(await pr.drafts()).toEqual(["thr-4 2 Fresh"]);
    expect(await pr.stored()).toEqual([
      "thr-3 0 Old.",
      "thr-4 0 A new cask, filled and sealed.",
      "thr-4 1 Done.",
    ]);
  });

  it("finishes a repo dropped from the machine config: Claude read once more, Codex set aside and its draft cleared", async () => {
    const pr = project();
    const claude = join(dir, `${pr.name}-claude.jsonl`);
    const entry = (/** @type {string} */ text) =>
      JSON.stringify({
        type: "assistant",
        sessionId: "sid-1",
        timestamp: at(0),
        message: { role: "assistant", content: [{ type: "text", text }] },
      }) + "\n";
    writeFileSync(claude, entry("Skimmed."));
    writeFileSync(pr.turns, pr.line("thr-5", 0, "Racked."));
    pr.writeDraft("thr-5", 1, "Bung");
    const rows = [...pr.rows, { name: "claude-cask", transcript: claude }];
    await pr.scan(rows);
    expect(pr.cursors.size).toBe(2);
    expect(await pr.drafts()).toEqual(["thr-5 1 Bung"]);
    // A turn written after the last scan: only the once-more read of the gone source sends it.
    writeFileSync(claude, entry("Skimmed.") + entry("Strained."));

    const out = await publishTurns({
      scanned: [],
      dirs: new Map(),
      machine: MACHINE,
      cursors: pr.cursors,
      call,
      log: () => {},
    });
    expect(out.failed).toBe(0);
    expect(pr.cursors.size).toBe(0);
    expect(await pr.drafts()).toEqual([]);
    expect(pr.asides()).toEqual([]);
    expect(await pr.stored()).toEqual([
      `${pr.name}-claude 0 Skimmed.`,
      `${pr.name}-claude 1 Strained.`,
      "thr-5 0 Racked.",
    ]);
  });

  it("keeps a session's turns, draft file and hub draft while its repo's config can't be read", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-10", 0, "Racked."));
    pr.writeDraft("thr-10", 1, "Bung");
    await pr.scan(pr.rows);
    writeFileSync(pr.turns, pr.line("thr-10", 0, "Racked.") + pr.line("thr-10", 1, "Topped."));
    pr.writeDraft("thr-10", 2, "Seal");

    // The scan falls back to the folder's name, its rows and folder the same.
    const folder = `${pr.name}-folder`;
    const out = await publishTurns({
      scanned: [[folder, pr.rows]],
      dirs: new Map([[folder, join(dir, pr.name, ".sessions")]]),
      unread: new Set([folder]),
      machine: MACHINE,
      cursors: pr.cursors,
      call,
      log: () => {},
    });
    expect(out).toEqual({ sent: 0, failed: 0 });
    expect(existsSync(pr.turns)).toBe(true);
    expect(existsSync(pr.draft)).toBe(true);
    expect(pr.asides()).toEqual([]);
    expect(await pr.drafts()).toEqual(["thr-10 1 Bung"]);
    expect(await db.query("select run from session_turns where project = $1", [folder])).toHaveLength(0);

    // Read again, it goes on from its cursor.
    expect(await pr.scan(pr.rows)).toEqual({ sent: 1, failed: 0 });
    expect(await pr.drafts()).toEqual(["thr-10 2 Seal"]);
  });

  it("logs a session's refused draft clear once, though a later session of its name is refused again", async () => {
    const pr = project();
    const lines = /** @type {string[]} */ ([]);
    const refused = /** @type {Set<string>} */ (new Set());
    let clears = 0;
    const old = async (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op !== "turns.draft") return call(op, args);
      clears++;
      throw new HubOld(0);
    };
    const opts = { call: old, refused, log: (/** @type {string} */ l) => lines.push(l) };
    for (const run of ["thr-11", "thr-12"]) {
      writeFileSync(pr.turns, pr.line(run, 0, "Racked."));
      expect(await pr.scan(pr.rows, opts)).toEqual({ sent: 1, failed: 0 });
      expect(await pr.scan([], opts)).toEqual({ sent: 0, failed: 0 });
    }
    expect(clears).toBe(2);
    expect(lines).toHaveLength(1);
  });

  it("ends a removed repo's cursors with its folder deleted too, and no failure repeats", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-6", 0, "Racked."));
    pr.writeDraft("thr-6", 1, "Bung");
    await pr.scan(pr.rows);
    rmSync(join(dir, pr.name), { recursive: true, force: true });
    const gone = () =>
      publishTurns({
        scanned: [],
        dirs: new Map(),
        machine: MACHINE,
        cursors: pr.cursors,
        call,
        log: () => {},
      });
    expect(await gone()).toEqual({ sent: 0, failed: 0 });
    expect(pr.cursors.size).toBe(0);
    expect(await pr.drafts()).toEqual([]);
    expect(await gone()).toEqual({ sent: 0, failed: 0 });
  });

  it("clears an ended Codex session's draft when a live Claude session has its name", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-7", 0, "Old."));
    pr.writeDraft("thr-7", 1, "Stale");
    await pr.scan(pr.rows);
    const claude = join(dir, `${pr.name}-c.jsonl`);
    writeFileSync(claude, "");
    expect(await pr.scan([{ name: "cellar-cask", transcript: claude }])).toEqual({ sent: 0, failed: 0 });
    expect(await pr.drafts()).toEqual([]);
    expect(pr.asides()).toEqual([]);
  });

  it("hands the old draft's clear to a live Codex session of the name whose cursor holds none", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-8", 0, "Old."));
    pr.writeDraft("thr-8", 1, "Stale");
    await pr.scan(pr.rows);
    // The old session writes one more turn and ends; the hub refuses every append this round,
    // so its aside keeps its sent draft.
    writeFileSync(pr.turns, pr.line("thr-8", 0, "Old.") + pr.line("thr-8", 1, "Late."));
    /** @param {(args: any) => boolean} refuse */
    const refusing = (refuse) => async (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "turns.append" && refuse(args)) throw new Error("hub down");
      return call(op, args);
    };
    expect(await pr.scan([], { call: refusing(() => true) })).toEqual({ sent: 0, failed: 1 });
    expect(pr.asides()).toHaveLength(1);

    // A new session of the name, no draft yet: its draft step clears and its cursor holds none,
    // while the old session's aside still fails.
    writeFileSync(pr.turns, pr.line("thr-9", 0, "New."));
    const old = refusing((args) => args.turns.some((/** @type {any} */ t) => t.run === "thr-8"));
    expect(await pr.scan(pr.rows, { call: old })).toEqual({ sent: 1, failed: 1 });
    expect(pr.asides()).toHaveLength(1);
    expect(await pr.drafts()).toEqual([]);

    // The aside goes through: the live session, its draft none, clears the name once more.
    /** @type {any[]} */
    const clears = [];
    const recording = async (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "turns.draft" && args.text === null) clears.push(args.session);
      return call(op, args);
    };
    expect(await pr.scan(pr.rows, { call: recording })).toEqual({ sent: 1, failed: 0 });
    expect(clears).toEqual(["cellar-cask"]);
    expect(pr.asides()).toEqual([]);
    expect(await pr.drafts()).toEqual([]);
    expect(await pr.stored()).toEqual(["thr-8 0 Old.", "thr-8 1 Late.", "thr-9 0 New."]);

    pr.writeDraft("thr-9", 1, "Fresh");
    await pr.scan(pr.rows);
    expect(await pr.drafts()).toEqual(["thr-9 1 Fresh"]);
  });
});
