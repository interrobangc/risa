// Away mode's step of the tick (step-away.ts, RISA-5788) on a stand-in for the hub.
import { expect, it } from "vitest";
import { awayNow } from "../sessions/door.ts";
import { HubDown } from "../store/hub-db.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { awayStep } from "./step-away.ts";
import { takeStep } from "./step.ts";

const down = () => {
  throw new HubDown("no answer");
};

it("brings a row set elsewhere into this machine's copy, and a read that fails leaves the round going", () => {
  const dir = testTempDir("step-away-");
  const at = "2026-12-29T22:00:00.000Z";
  const by = { machine: "larder", project: "orchard", session: "backlog" };
  const record = { on: true, since: at, by, why: null, cards: null, at };
  const facts = { env: process.env, mode: { dryRun: false, hubDown: false } };
  const take = (/** @type {any} */ hub, mode = facts.mode) =>
    takeStep(awayStep, { ...facts, mode }, { hub, dir });
  const list = () => [{ key: "fleet", record }];
  expect(take(list, { dryRun: true, hubDown: false }).lines).toEqual([]);
  expect(awayNow({ hub: down, dir }).row).toBeNull();
  expect(take(list).lines).toEqual([]);
  expect(awayNow({ hub: down, dir }).row).toEqual(record);
  const failed = take(down);
  expect([failed.lines.length, failed.ended]).toEqual([1, undefined]);
});
