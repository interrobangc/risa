// The word of a new Risa release (RISA-5650): the pure releaseDue, sortNotices and releaseWord, and a
// dispatcher tick in this process over dispatch/dispatch-fixture.mjs's repo, with an injected release listing,
// marks and home. Projects and releases are fictional.
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { HubDown } from "../store/hub-db.ts";
import { releaseDue, releaseWord, sortNotices } from "./pin-bump.ts";
import { createMessage, listMessages, MAX_TEXT, ownMailbox } from "../messaging/messages.ts";
import { env, main, scripts, useDispatchRepo } from "../dispatch/dispatch-fixture.mjs";
import { leadDoor, ledBy } from "../test-support/test-lead.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const mark = (version = "0.2.0", extra = {}) => ({ project: "bakery", version, at: "2026-01-01", ...extra });
const from = (/** @type {string} */ session, /** @type {string} */ id, /** @type {string} */ text) => ({
  ...{ id, text },
  from: { project: "risa", machine: "mac-a", session },
});
const notice = (/** @type {string} */ id, /** @type {string} */ v, what = "RISA-7 (a fix)") =>
  from("ship", id, `risa v${v} carries ${what}, which you wait on or reported`);

describe("releaseDue", () => {
  /** @type {{ project: string, pin: string | null, newest: string | null, marks: any[], self: boolean }} */
  const facts = { project: "bakery", pin: "0.1.0", newest: "0.2.0", marks: [], self: false };

  it("names the newest version when it is above the pin and nobody was told", () => {
    expect(releaseDue(facts)).toBe("0.2.0");
    expect(releaseDue({ ...facts, pin: "0.9.1", newest: "v0.10.0" })).toBe("0.10.0");
    const others = [mark("0.2.0", { project: "pantry" }), mark("0.1.5"), mark("0.2.0", { refusedAt: "x" })];
    expect(releaseDue({ ...facts, marks: others })).toBe("0.2.0");
  });

  it("is null for Risa's own repo, no pin, no release, a pin not below it, and one told of however long ago", () => {
    for (const not of [
      ...[{ self: true }, { pin: null }, { newest: null }, { pin: "0.2.0" }, { pin: "0.3.0" }],
      { marks: [mark()] },
    ])
      expect(releaseDue({ ...facts, ...not })).toBeNull();
  });
});

describe("the messages of releases", () => {
  it("those at or below the pin are past; the ship's up to the newest and older words are carried", () => {
    const messages = [
      ...[notice("m1", "0.1.0"), notice("m2", "0.2.0"), notice("m3", "0.3.0"), notice("m4", "0.4.0")],
      from("dispatch", "m5", releaseWord("0.2.0", "0.1.0").text),
      from("dispatch", "m6", releaseWord("0.3.0", "0.1.0").text),
      from("backlog", "m7", "risa v0.1.0 carries news, which you wait on or reported"),
    ];
    const { past, carried } = sortNotices({ messages, pin: "0.1.0", newest: "0.3.0" });
    expect(past.map((m) => m.id)).toEqual(["m1"]);
    expect(carried.map((m) => m.id)).toEqual(["m2", "m3", "m5"]);
  });

  it("an unread word's items go into the next one", () => {
    const old = from(
      "dispatch",
      "m1",
      releaseWord("0.2.0", "0.1.0", [notice("", "0.2.0", "RISA-7 (a fix. Yes)")]).text,
    );
    const word = releaseWord("0.3.0", "0.1.0", [old, notice("m2", "0.3.0", "RISA-9 (a crumb)")]);
    expect(word.text).toContain("It carries RISA-9 (a crumb), RISA-7 (a fix. Yes), which");
    expect(word.told.map((m) => m.id)).toEqual(["m2", "m1"]);
  });

  it("a long notice goes in by its ids, and one that doesn't fit isn't told, the newest first", () => {
    const many = (/** @type {number} */ from) =>
      Array.from({ length: 70 }, (_, i) => `RISA-${from + i} (a fix)`).join(", ");
    const [old, last] = [notice("m1", "0.2.0", many(100)), notice("m2", "0.3.0", many(300))];
    const { text, told } = releaseWord("0.3.0", "0.1.0", [old, last]);
    expect(told).toEqual([last]);
    expect(text).toContain("It carries RISA-300, RISA-301,");
    expect(text).toContain("RISA-369, which");
    expect(text.length).toBeLessThan(MAX_TEXT);
  });
});

describe("a dispatcher tick tells the coordinator of a new release", () => {
  useDispatchRepo();

  // The tick reads some facts through process.env and the current folder, as a dispatcher
  // in the fixture's main checkout would (dispatch/dispatch-hold.test.mjs does the same).
  /** @type {NodeJS.ProcessEnv} */
  let saved = {};
  let cwd = "";
  let config = "";
  beforeEach(() => {
    saved = { ...process.env };
    // The fixture project, pinning 0.1.0.
    config = sampleFoldersConfig(testTempDir("pin-bump-config-"));
    const raw = JSON.parse(readFileSync(config, "utf8"));
    writeFileSync(config, `${JSON.stringify({ ...raw, risaVersion: "0.1.0" }, null, 2)}\n`);
    Object.assign(process.env, env, { RISA_CONFIG: config });
    cwd = process.cwd();
    process.chdir(main);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  const rel = (/** @type {string} */ version, project = "risa") => ({
    project,
    version,
    commit: `c0ffee${version.replace(/\D/g, "")}`,
    items: [],
  });

  /** An in-memory hub of pin-bump marks. */
  const hub = () => {
    /** @type {Map<string, any>} */
    const rows = new Map();
    return {
      rows,
      list: () => [...rows].map(([key, record]) => ({ key, record })),
      put: (/** @type {{ key: string, record: any }} */ { key, record }) => void rows.set(key, record),
    };
  };

  /** One tick in this process; its lines, and what the coordinator was told. */
  const tickWith = async (
    /** @type {() => any[]} */ releases,
    /** @type {ReturnType<typeof hub>} */ marks,
    opts = {},
  ) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const e = { ...env, RISA_CONFIG: config, RISA_MACHINE_NAME: "mac-a" };
    /** @type {string[]} */
    const told = [];
    const tell = (/** @type {string} */ t) => told.push(t);
    const how = { env: e, say: () => {}, releases, pinMarks: marks, tell, ...opts };
    return { lines: tick(pathsOf(main, e), how).lines.join("\n"), told };
  };

  it(
    "once, of the newest alone, its older messages set aside; the next release is another word",
    async () => {
      const box = ownMailbox(main, env);
      const post = (/** @type {any} */ m) =>
        createMessage(box, { from: m.from, to: "fixture", text: m.text });
      for (const v of ["0.1.0", "0.2.0", "0.3.0"]) post(notice("", v));
      const peer = post(from("backlog", "", "risa v0.2.0 carries news, which you wait on or reported"));
      const marks = hub();
      const releases = () => [rel("0.2.0"), rel("0.1.0"), rel("0.3.0"), rel("9.0.0", "pantry")];
      const first = await tickWith(releases, marks);
      expect(first.told).toEqual([expect.stringMatching(/^Risa v0\.3\.0 is out[\s\S]*RISA-7/)]);
      expect(listMessages(box).map((m) => m.id)).toEqual([peer?.id]);
      expect([...marks.rows]).toEqual([
        ["fixture@0.3.0", expect.objectContaining({ version: "0.3.0", from: "0.1.0", machine: "mac-a" })],
      ]);

      // Told already: nothing more, and a notice that comes late is left for the coordinator.
      const late = post(notice("", "0.3.0"));
      expect((await tickWith(releases, marks)).told).toEqual([]);
      expect(listMessages(box).map((m) => m.id)).toEqual([peer?.id, late?.id]);

      const next = await tickWith(() => [...releases(), rel("0.4.0")], marks);
      expect(next.told).toEqual([expect.stringMatching(/^Risa v0\.4\.0 is out/)]);
      expect(listMessages(box).map((m) => m.id)).toEqual([peer?.id]);
    },
    scaledWait(60_000),
  );

  it(
    "tells again after a word that didn't go, and nothing where another machine leads",
    async () => {
      const marks = hub();
      const home = leadDoor(
        {
          INBOX_LEAD: "inbox",
          targetOf: () => ({ project: "fixture", store: { read: () => null, write: () => null } }),
          inboxKeeper: () => null,
        },
        { fixture: ledBy("mac-b") },
        "mac-a",
      );
      const releases = () => [rel("0.2.0")];
      expect((await tickWith(releases, marks, { home })).told).toEqual([]);
      const tell = () => {
        throw new Error("no mailbox");
      };
      await tickWith(releases, marks, { tell });
      expect(marks.rows.size).toBe(0);
      expect((await tickWith(releases, marks)).told).toHaveLength(1);
      expect(marks.rows.size).toBe(1);
    },
    scaledWait(60_000),
  );

  it(
    "a word whose mark failed goes again, with the notice that came meanwhile in it",
    async () => {
      const box = ownMailbox(main, env);
      const marks = hub();
      const unmarked = {
        ...marks,
        put: () => {
          throw new Error("the hub is down");
        },
      };
      /** @type {Map<string, string>} */
      const arrived = new Map();
      // As the hub's: a row whose id it has already is dropped.
      const tell = (/** @type {string} */ t, /** @type {any} */ _to, /** @type {string} */ id) =>
        void (arrived.has(id) || arrived.set(id, t));
      const releases = () => [rel("0.2.0")];
      const post = (/** @type {string} */ what) => {
        const { from, text } = notice("", "0.2.0", what);
        createMessage(box, { from, to: "fixture", text });
      };
      post("RISA-5 (a fix)");
      for (let i = 0; i < 2; i++) await tickWith(releases, unmarked, { tell });
      expect(arrived.size).toBe(1);
      post("RISA-7 (a fix)");
      await tickWith(releases, marks, { tell });
      expect(arrived.size).toBe(2);
      expect([...arrived.values()].filter((t) => t.includes("RISA-7"))).toHaveLength(1);
      expect(listMessages(box).filter((m) => m.from?.session === "ship")).toEqual([]);
      expect(marks.rows.size).toBe(1);
    },
    scaledWait(60_000),
  );

  it(
    "tells nothing for a pin at the newest release, and skips the step with one line when the hub is down",
    async () => {
      const marks = hub();
      expect((await tickWith(() => [rel("0.1.0")], marks)).told).toEqual([]);
      const down = await tickWith(() => {
        throw new HubDown("the hub can't serve the releases");
      }, marks);
      expect(down.told).toEqual([]);
      expect(down.lines.split("\n").filter((l) => l.startsWith("new release"))).toEqual([
        "new release: couldn't read the hub (the hub can't serve the releases)",
      ]);
    },
    scaledWait(60_000),
  );
});
