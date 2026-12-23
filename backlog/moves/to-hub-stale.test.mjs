// The move against an older import: one landing after another machine's switch, or left by an
// interrupted move, is never made live (test-to-hub-fixture.mjs).
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scaledWait } from "../../loops/test-support/test-limits.mjs";
import { snapshotOf } from "../storage/confirm.ts";
import { hashOf } from "../storage/frozen.ts";
import { writeBacklog } from "../storage/homes.ts";
import { toRows } from "../storage/rows.ts";
import * as fmt from "../items.ts";
import {
  BACKLOG_FILE,
  texts,
  side,
  envOf,
  config,
  real,
  state,
  hubIds,
  elsewhere,
  quiet,
  move,
  fake,
  hubIsSwitch,
  pushNewer,
  backlog,
  useToHubFixture,
} from "./test-to-hub-fixture.mjs";
import { FORM } from "../test-form.mjs";

useToHubFixture();

describe("moveToHub, an older import", () => {
  // Two machines move while the backlog changes: B read the older tip, A imports the newer
  // one and pushes its switch, then B's older import lands before any confirm.
  it(
    "an older import landing after another machine's switch is never confirmed: A confirms first",
    () => {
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
    },
    scaledWait(120_000),
  );

  it(
    "an older import landing after another machine's switch is never confirmed: B confirms first",
    () => {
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
    },
    scaledWait(120_000),
  );

  it(
    "a write read on an older import, landing after the confirm imported the switch's files again, edits again",
    () => {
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
        ...toRows(FORM, texts),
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
          const b = fmt.parse(FORM, /** @type {string} */ (t.backlog));
          fmt.setField(FORM, /** @type {any} */ (b.items.find((x) => x.id === "B-2")), "owner", "keeper");
          return { backlog: fmt.render(FORM, b) };
        },
        "claim",
        { env: envOf(), hub },
      );
      const b2 = real("backlog.read", { project: "sample" }).items.find(
        (/** @type {any} */ x) => x.id === "B-2",
      );
      expect(b2).toMatchObject({ owner: "keeper", notes: expect.stringContaining("replaced the spring") });
      expect(state().live).toBe(true);
    },
    scaledWait(120_000),
  );

  it(
    "a write as a child, after an interrupted move and an older import, imports the switch's files again",
    () => {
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
      // The child loads no mover: the stale answer's repair loads with the backlog's home.
      const r = backlog(["note", "B-2", "the cedar boards are in"]);
      expect(r, r.err).toMatchObject({ status: 0, out: "noted B-2" });
      expect(hubIds()).toContain("B-4");
      const b2 = real("backlog.read", { project: "sample" }).items.find(
        (/** @type {any} */ x) => x.id === "B-2",
      );
      expect(b2.notes).toContain("the cedar boards are in");
      expect(state().live).toBe(true);
    },
    scaledWait(120_000),
  );
});
