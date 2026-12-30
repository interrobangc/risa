// The move (fleet-backlog slice 7): what it copies, what it refuses, and how a run cut short
// is finished (test-to-hub-fixture.mjs).
import { readFileSync } from "node:fs";
import { lineWith } from "../../loops/test-support/line-with.ts";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../../loops/test-support/config-fixture.mjs";
import { HubDown, HubOld } from "../../loops/store/hub-db.ts";
import { scaledWait } from "../../loops/test-support/test-limits.mjs";
import { snapshotOf } from "../storage/confirm.ts";
import { frozenDrift, hashOf } from "../storage/frozen.ts";
import { archiveText, backlogText, writeBacklog } from "../storage/homes.ts";
import { toRows } from "../storage/rows.ts";
import { ON_HUB } from "../storage/store-home.ts";
import { moveToHub } from "./backlog-to-hub.ts";
import * as fmt from "../items.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import {
  ITEM,
  BACKLOG_FILE,
  ARCHIVE_FILE,
  SWITCH,
  OK,
  releasesOf,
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
  hubIsSwitch,
  pushNewer,
  useToHubFixture,
} from "./test-to-hub-fixture.mjs";
import { FORM } from "../test-form.mjs";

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
        [
          "no planning store",
          () => moveToHub(unplanned, { releases: releasesOf(), env: envOf() }),
          /to-store/,
        ],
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
              (t) => fmt.render(FORM, fmt.parse(FORM, `${t}\n${ITEM(4, "Moles under the lawn")}`)),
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
          (t) => ({
            backlog: fmt.render(FORM, fmt.parse(FORM, `${t.backlog}\n${ITEM(4, "Moles under the lawn")}`)),
          }),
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
        (t) => ({
          backlog: fmt.render(FORM, fmt.parse(FORM, `${t.backlog}\n${ITEM(4, "Moles under the lawn")}`)),
        }),
        "add",
        { env: envOf() },
      );
      expect(move({}, second)).toEqual({ already: true });
      expect(hubIds()).toContain("B-4");
    },
    scaledWait(60_000),
  );
});

// RISA-1932: a crash between the switch and its confirm, then another machine's older import
// (without B-4, which only the switch's frozen files hold): a write naming B-4 is refused by
// its own edit before any backlog.write, so only that refusal can trigger the repair.
describe("a write on a moved project whose hub holds an older import", () => {
  const olderImport = () => {
    pushNewer();
    const paused = fake({
      "backlog.confirm": () => {
        throw new Error("paused");
      },
    });
    expect(() => move({ hub: paused })).toThrow("paused");
    real("backlog.import", {
      project: "sample",
      ...toRows(FORM, texts),
      snapshot: snapshotOf({ backlog: hashOf(texts.backlog), archive: hashOf(texts.archive) }),
    });
    expect(hubIds()).not.toContain("B-4");
  };
  const claim = (/** @type {string} */ id, /** @type {any} */ hub = undefined) =>
    writeBacklog(
      config(),
      (t) => {
        const b = fmt.parse(FORM, /** @type {string} */ (t.backlog));
        fmt.setField(FORM, fmt.find(FORM, b, id), "owner", "keeper");
        return { backlog: fmt.render(FORM, b) };
      },
      "claim",
      { env: envOf(), ...(hub ? { hub } : {}) },
    );
  const counting = () => {
    const calls = { confirm: 0 };
    const hub = fake({
      "backlog.confirm": (args) => {
        calls.confirm++;
        return real("backlog.confirm", args);
      },
    });
    return { calls, hub };
  };
  const ownerOf = (/** @type {string} */ id) =>
    real("backlog.read", { project: "sample" }).items.find((/** @type {any} */ x) => x.id === id)?.owner;

  it(
    "an edit naming an item only the switch's files hold confirms them, then applies",
    () => {
      olderImport();
      claim("B-4");
      expect(state().live).toBe(true);
      expect(ownerOf("B-4")).toBe("keeper");
    },
    scaledWait(120_000),
  );

  it(
    "an edit naming an item that exists nowhere still throws, writing nothing; live, no repair",
    () => {
      olderImport();
      const { calls, hub } = counting();
      expect(() => claim("B-9", hub)).toThrow(/no item B-9/);
      expect(calls.confirm).toBeGreaterThan(0);
      // The repair's confirm: the switch's rows, nothing of the edit.
      hubIsSwitch();
      const { rev } = state();
      // Live: refused on the first try, no confirm.
      const live = counting();
      expect(() => claim("B-9", live.hub)).toThrow(/no item B-9/);
      expect(live.calls.confirm).toBe(0);
      expect(state().rev).toBe(rev);
    },
    scaledWait(120_000),
  );

  it(
    "a switch whose frozen files changed since names the confirm, not the item",
    () => {
      olderImport();
      elsewhere().write(
        BACKLOG_FILE,
        (t) => t.replace("the spring is bent", "the spring snapped"),
        "edit",
        quiet,
      );
      expect(() => claim("B-4")).toThrow(lineWith(/\bmove\b.*\bconfirmed\b/));
      expect(state().live).toBe(false);
      expect(hubIds()).not.toContain("B-4");
    },
    scaledWait(120_000),
  );
});
