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
  watchDecision,
  settleRequest,
} from "../sessions/door.ts";
import { readRequest } from "../sessions/request-store.ts";
import { HARBOUR, leadProject } from "../test-support/lead-fixture.ts";
import { entries, listMessages, outboxDir, sessionMailbox } from "../messaging/door.ts";
import { createMessage } from "../messaging/messages.ts";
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
  expect(door().putLead(/** @type {any} */ (r), NOW)).toBeNull();
  settleRequest(dir, r.id, { state: "opened", now: NOW });
  return readRequest(dir, r.id);
};
const door = () => leadDoor({ ...process.env }, { requests: dir, main: made.main });
const row = (/** @type {string} */ area) => leadOf(HARBOUR, area, { env: made.env });

describe("a lead closed before it was confirmed", () => {
  it("isn't opened again by its start watch", () => {
    const r = opened("tides");
    expect(door().putLead({ ...r, retried: 1 }, NOW)).toBeNull();
    closeLead(HARBOUR, "tides", { env: made.env });
    expect(door().putLead({ ...r, retried: 1 }, NOW)).toEqual(expect.any(String));
    expect(row("tides")).toBeNull();
    // A start cut off before its request was settled is no first one either.
    expect(door().putLead({ ...r, retried: undefined }, NOW)).toEqual(expect.any(String));
    expect(row("tides")).toBeNull();
  });
});

it("a lead opens with none of the mail an earlier one of its area left unread", () => {
  const box = sessionMailbox(made.main, "lead-weirs", made.env);
  const from = { project: HARBOUR, machine: "galley", session: "backlog" };
  for (const lead of ["r-earlier", undefined])
    createMessage(box, {
      from,
      to: HARBOUR,
      session: "lead-weirs",
      text: `for ${lead}`,
      lead,
      storeId: `s-${lead}`,
    });
  opened("weirs");
  expect(listMessages(box).map((m) => m.text)).toEqual(["for undefined"]);
  // Its sender hears that nobody read it.
  const told = entries({ dir: outboxDir(process.env) }).filter((e) => e.inReplyTo === "s-r-earlier");
  expect(told).toMatchObject([{ to: HARBOUR, session: "backlog" }]);
});

describe("the keep-alive's opening of a lead", () => {
  it("takes its request's start watch to this machine, which alone confirms it or gives it up", () => {
    const r = opened("piers");
    vi.stubEnv("RISA_MACHINE_NAME", "skiff");
    const later = NOW + 20 * 60_000;
    expect(door().takeLead(/** @type {any} */ (row("piers")), later)).toBeNull();
    const taken = /** @type {any} */ (readRequest(dir, r.id));
    expect(taken).toMatchObject({ machine: "skiff", state: "opened" });
    // Not confirmed by the take-over: its launch may still fail.
    expect(taken.confirmedAt).toBeUndefined();
    vi.stubEnv("RISA_MACHINE_NAME", "galley");
    try {
      applyWatch(dir, [{ action: "fail", request: r, why: "late" }], later);
    } catch {
      // The row is no longer the old machine's to change.
    }
    expect(readRequest(dir, r.id)?.state).toBe("opened");
    vi.stubEnv("RISA_MACHINE_NAME", "skiff");
    const at = (/** @type {number} */ min, /** @type {any[]} */ sessions) =>
      watchDecision({ requests: [taken], sessions, claims: [], now: later + min * 60_000 })[0];
    const up = { started: new Date(later + 1000).toISOString() };
    const live = [{ name: "lead-piers", live: true, record: up }];
    expect([at(2, live)?.action, at(4, [])?.action]).toEqual(["confirm", "retry"]);
    applyWatch(dir, [/** @type {any} */ (at(2, live))], later);
    expect(readRequest(dir, r.id)?.confirmedAt).toBeTruthy();
  });

  it("isn't taken once its request failed", () => {
    const failed = opened("locks");
    applyWatch(dir, [{ action: "fail", request: failed, why: "twice" }], NOW);
    expect(door().takeLead(/** @type {any} */ (row("locks")), NOW)).toContain("failed");
  });

  it("isn't taken once it was closed since it was read", () => {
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
