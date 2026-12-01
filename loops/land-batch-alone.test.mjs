// A landing whose last batch fell back as a batch of one skips the next window once
// (RISA-1318): land-batch.mjs's alone record, set by the outcome, spent by eligible's
// refusal, cleared by a landing that gets through, and gone after ALONE_MS.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import {
  admit,
  ALONE_MS,
  BATCH_OF_ONE,
  clearAlone,
  eligible,
  emptyQueue,
  readQueue,
  recordOutcome,
  writeOutcome,
  writeQueue,
} from "./land-batch.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "land-batch.mjs");
const BRANCH = "prd/fictional-topic";
const TIP = "a".repeat(40);
const SYNCED = "c".repeat(40);
const T0 = Date.parse("2026-03-02T10:00:00Z");
const MIN = 60_000;
const PREFIX = "prd/";

const landing = (tip = SYNCED, branch = BRANCH) => ({ branch, tip, path: "pr" });
/** A batch's outcome naming BRANCH alone, fallen back with WHY. */
const fellBack = (why, branch = BRANCH, stamp = "S1") => ({
  stamp,
  members: [{ branch, tip: TIP, outcome: /** @type {const} */ ("fallback"), why }],
});

describe("a batch of one's alone record", () => {
  it("after a batch of one settles, eligible refuses the branch at a new tip once, then admits it", () => {
    const q = recordOutcome(emptyQueue(), fellBack(BATCH_OF_ONE), T0);
    expect(q.alone).toEqual({ [BRANCH]: new Date(T0).toISOString() });
    // The sync moved the tip: the record is the branch's, not the tip's.
    expect(eligible(landing(), q, PREFIX, T0 + 5 * MIN)).toBe(false);
    const first = admit(landing(), q, PREFIX, T0 + 5 * MIN);
    expect(first).toMatchObject({ eligible: false, spent: true });
    expect(first.queue.alone).toBeUndefined();
    const second = admit(landing(), first.queue, PREFIX, T0 + 30 * MIN);
    expect(second).toMatchObject({ eligible: true, spent: false });
    // Another branch never saw the record.
    expect(eligible(landing(SYNCED, "prd/other-topic"), q, PREFIX, T0 + 5 * MIN)).toBe(true);
  });

  it("a refusal for another reason leaves the record unspent", () => {
    const q = recordOutcome(emptyQueue(), fellBack(BATCH_OF_ONE), T0);
    const forced = admit({ ...landing(), force: true }, q, PREFIX, T0 + MIN);
    expect(forced).toMatchObject({ eligible: false, spent: false });
    expect(forced.queue.alone?.[BRANCH]).toBeDefined();
  });

  it.each(["the trunk moved", "conflicts with prd/other-topic", "the candidate couldn't be built"])(
    "a fallback for %j keeps today's behaviour: that tip falls back, a new tip batches",
    (why) => {
      const q = recordOutcome(emptyQueue(), fellBack(why), T0);
      expect(q.alone).toBeUndefined();
      expect(q.fallen).toEqual([`${BRANCH}@${TIP}`]);
      expect(eligible(landing(TIP), q, PREFIX, T0 + MIN)).toBe(false);
      expect(eligible(landing(), q, PREFIX, T0 + MIN)).toBe(true);
      expect(admit(landing(), q, PREFIX, T0 + MIN)).toMatchObject({ eligible: true, spent: false });
    },
  );

  it("an old record past its expiry is ignored", () => {
    const q = recordOutcome(emptyQueue(), fellBack(BATCH_OF_ONE), T0);
    expect(eligible(landing(), q, PREFIX, T0 + ALONE_MS - MIN)).toBe(false);
    expect(eligible(landing(), q, PREFIX, T0 + ALONE_MS)).toBe(true);
    expect(admit(landing(), q, PREFIX, T0 + ALONE_MS + MIN)).toMatchObject({ eligible: true, spent: false });
    // and any clear drops it.
    expect(clearAlone(q, "prd/other-topic", T0 + ALONE_MS).alone).toBeUndefined();
  });

  it("a landing that gets through clears it: a batch that lands the branch, or clearAlone", () => {
    const q = recordOutcome(emptyQueue(), fellBack(BATCH_OF_ONE), T0);
    const landed = recordOutcome(
      q,
      { stamp: "S2", members: [{ branch: BRANCH, tip: SYNCED, outcome: "land" }] },
      T0 + MIN,
    );
    expect(landed.alone).toBeUndefined();
    expect(eligible(landing(), landed, PREFIX, T0 + 2 * MIN)).toBe(true);
    expect(clearAlone(q, BRANCH, T0 + MIN).alone).toBeUndefined();
  });

  it("writeOutcome keeps it in the queue's file", () => {
    const dir = testTempDir("land-batch-alone-");
    writeOutcome(dir, fellBack(BATCH_OF_ONE));
    expect(Object.keys(readQueue(dir).alone ?? {})).toEqual([BRANCH]);
  });
});

describe("the CLI", () => {
  /** A batch dir and a config with land.batchWindow set. */
  const setUp = () => {
    const dir = testTempDir("land-batch-alone-");
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const config = join(dir, "risa.json");
    writeFileSync(config, JSON.stringify({ ...raw, land: { ...raw.land, batchWindow: 1 } }));
    const batch = join(dir, "batch");
    const env = { ...process.env, RISA_BATCH_DIR: batch, RISA_CONFIG: config };
    const run = (/** @type {string[]} */ args) => {
      const r = runGroup("node", [CLI, ...args], { env, encoding: "utf8", limit: 30 });
      return { code: r.status, out: String(r.stdout).trim() };
    };
    return { batch, run };
  };
  const eligibleArgs = ["eligible", BRANCH, `tip=${SYNCED}`, "path=pr"];

  it("eligible refuses once and spends the record; the next run is eligible", () => {
    const { batch, run } = setUp();
    writeQueue(batch, recordOutcome(emptyQueue(), fellBack(BATCH_OF_ONE), Date.now()));
    expect(run(eligibleArgs)).toEqual({ code: 1, out: "eligible=0" });
    expect(readQueue(batch).alone).toBeUndefined();
    expect(run(eligibleArgs)).toEqual({ code: 0, out: "eligible=1" });
  });

  it("clear drops the record (land.sh, once a landing gets through)", () => {
    const { batch, run } = setUp();
    writeQueue(batch, recordOutcome(emptyQueue(), fellBack(BATCH_OF_ONE), Date.now()));
    expect(run(["clear", BRANCH]).out).toBe("cleared=1");
    expect(readQueue(batch).alone).toBeUndefined();
    expect(run(["clear", BRANCH]).out).toBe("cleared=0");
    expect(run(eligibleArgs).out).toBe("eligible=1");
  });
});
