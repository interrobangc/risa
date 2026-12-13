// The move (fleet-backlog slice 7): what it copies, what it refuses, and how a run cut short
// is finished (test-to-hub-fixture.mjs).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { HubDown, HubOld } from "../loops/store/hub-db.mjs";
import { scaledWait } from "../loops/test-support/test-limits.mjs";
import { frozenDrift, hashOf } from "./backlog-frozen.mjs";
import { ON_HUB, archiveText, backlogText, writeBacklog } from "./backlog-home.mjs";
import { moveToHub } from "./backlog-to-hub.mjs";
import * as fmt from "./format.mjs";
import { storeFor } from "./inbox-store.mjs";
import {
  ITEM,
  BACKLOG_FILE,
  ARCHIVE_FILE,
  SWITCH,
  OK,
  git,
  texts,
  side,
  envOf,
  config,
  real,
  state,
  hubIds,
  elsewhere,
  tipOf,
  quiet,
  move,
  fake,
  notMoved,
  useToHubFixture,
} from "./test-to-hub-fixture.mjs";

useToHubFixture();

describe("moveToHub", () => {
  it(
    "copies and checks the files, writes the switch over them unchanged, and a second run is already",
    () => {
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
    },
    scaledWait(120_000),
  );

  it(
    "refuses, moving nothing, for each thing that isn't ready",
    () => {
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
      expect(move()).toEqual({
        refused: expect.stringMatching(/not in normal form \(first at B-1\).*doctor/),
      });
      notMoved();
    },
    scaledWait(180_000),
  );

  it(
    "names every machine it couldn't check, and moves all the same",
    () => {
      const r = move({ machines: ["shed-mac", "orchard-mac", "barn-mac"] });
      expect(r).toMatchObject({ unchecked: ["barn-mac", "orchard-mac"] });
      expect(tipOf(SWITCH)).not.toBeNull();
    },
    scaledWait(60_000),
  );

  it(
    "a read-back that differs is refused naming the item; the next run with a true hub moves",
    () => {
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
    },
    scaledWait(60_000),
  );

  it(
    "a push that loses the race imports again from the new tip",
    () => {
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
    },
    scaledWait(60_000),
  );

  it(
    "a crash after the import, before the switch: nothing live, and a rerun moves",
    () => {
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
    },
    scaledWait(60_000),
  );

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
    scaledWait(60_000),
  );

  it(
    "a second clone that hasn't fetched the move answers already, and the hub keeps what was filed since",
    () => {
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
    },
    scaledWait(60_000),
  );
});
