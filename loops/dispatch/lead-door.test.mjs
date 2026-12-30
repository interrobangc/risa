// What the tick does to the open leads of areas (lead-door.ts) on a migrated hub: a request opened again after its
// lead was closed, and a lead's opening taken over from its request's start watch. Fictional areas.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyWatch,
  closeLead,
  createRequest,
  leadOf,
  stampRequest,
  settleRequest,
} from "../sessions/door.ts";
import { readRequest } from "../sessions/request-store.ts";
import { HARBOUR, leadProject } from "../test-support/lead-fixture.ts";
import { leadDoor } from "./lead-door.ts";

const NOW = Date.now();
/** @type {Awaited<ReturnType<typeof leadProject>>} */ let made;
let dir = "";

beforeAll(async () => {
  made = await leadProject();
  dir = join(made.main, ".loops", ".requests");
  mkdirSync(dir, { recursive: true });
});
afterAll(() => made.remove());
beforeEach(() => {
  for (const [k, v] of Object.entries({ ...made.env, RISA_MACHINE_NAME: "galley" })) vi.stubEnv(k, v);
});
afterEach(() => vi.unstubAllEnvs());

/** A lead of AREA asked for, stamped and its row put, as the request step does before it opens it. @returns {any} */
const opened = (/** @type {string} */ area) => {
  const r = createRequest(dir, { name: area, role: "lead", model: "opus", from: "backlog", now: NOW });
  stampRequest(dir, r.id, NOW);
  expect(door().putLead(r, NOW)).toBeNull();
  settleRequest(dir, r.id, { state: "opened", now: NOW });
  return readRequest(dir, r.id);
};
const door = () => leadDoor({ ...process.env }, dir);
const row = (/** @type {string} */ area) => leadOf(HARBOUR, area, { env: made.env });

describe("a lead closed before it was confirmed", () => {
  it("isn't opened again by its start watch", () => {
    const r = opened("tides");
    expect(door().putLead({ ...r, retried: 1 }, NOW)).toBeNull();
    closeLead(HARBOUR, "tides", { env: made.env });
    expect(door().putLead({ ...r, retried: 1 }, NOW)).toEqual(expect.any(String));
    expect(row("tides")).toBeNull();
  });
});

describe("the keep-alive's opening of a lead", () => {
  it("ends its request's start watch, whichever machine asked, so nothing gives the lead up later", () => {
    const r = opened("piers");
    vi.stubEnv("RISA_MACHINE_NAME", "skiff");
    expect(door().takeLead(/** @type {any} */ (row("piers")), NOW)).toBeNull();
    expect(readRequest(dir, r.id)).toMatchObject({ machine: "skiff", confirmedAt: expect.any(String) });
    applyWatch(dir, [{ action: "fail", request: r, why: "late" }], NOW);
    expect(readRequest(dir, r.id)?.state).toBe("opened");
  });

  it("isn't taken once its request failed, or it was closed since it was read", () => {
    const failed = opened("locks");
    applyWatch(dir, [{ action: "fail", request: failed, why: "twice" }], NOW);
    expect(door().takeLead(/** @type {any} */ (row("locks")), NOW)).toContain("failed");
    opened("buoys");
    const read = /** @type {any} */ (row("buoys"));
    closeLead(HARBOUR, "buoys", { env: made.env });
    expect(door().takeLead(read, NOW)).toEqual(expect.any(String));
  });

  it("isn't taken while the hub can't be read", () => {
    const lead = /** @type {any} */ ({ project: HARBOUR, area: "reefs", request: "r99" });
    vi.stubEnv("RISA_HUB_URL", "postgres://fleet:secret@127.0.0.1:1/fleet");
    vi.stubEnv("HOME", join(made.root, "down"));
    expect(door().takeLead(lead, NOW)).toContain("can't be read");
  });
});
