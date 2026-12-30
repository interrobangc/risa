// What the tick does to the open leads of areas (lead-door.ts) on a migrated hub: a request opened again after its
// lead was closed, and a lead's opening taken over from its request's start watch; and a lead asked of the coordinator
// taken through the tick's own steps, only the launch of its session stood in for. Fictional areas.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyWatch,
  closeLead,
  createRequest,
  leadOf,
  openLeads,
  readAllRequests,
  readRecord,
  readRecords,
  sessionCommand,
  settleRequest,
  stampRequest,
  writeRecord,
} from "../sessions/door.ts";
import { readRequest } from "../sessions/request-store.ts";
import { HARBOUR, leadProject } from "../test-support/lead-fixture.ts";
import { entries, listMessages, outboxDir, sessionMailbox } from "../messaging/door.ts";
import { createMessage } from "../messaging/messages.ts";
import { onHeldHub } from "../test-support/held-calls.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { leadDoor } from "./lead-door.ts";
import { pathsOf } from "./state.ts";
import { areaLeadsStep } from "./step-area-leads.ts";
import { keepAliveStep } from "./step-keep-alive.ts";
import { requestsStep } from "./step-requests.ts";
import { watchStep } from "./step-watch.ts";
import { takeStep } from "./step.ts";

/** A command the steps run: only the launch of a session is, here. */
const launch = vi.hoisted(() =>
  vi.fn((/** @type {string} */ _cmd, /** @type {string[]} */ _args) => /** @type {any} */ (null)),
);
vi.mock("../store/tick-hub.ts", async (/** @type {() => Promise<any>} */ real) =>
  (await import("../test-support/held-calls.ts")).heldCalls(await real()),
);
vi.mock("./run.ts", async (/** @type {() => Promise<any>} */ real) => ({ ...(await real()), run: launch }));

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
const opened = (/** @type {string} */ area) => onHeldHub(() => openedOf(area));
const openedOf = (/** @type {string} */ area) => {
  const r = createRequest(dir, { name: area, role: "lead", model: "opus", from: "backlog", now: NOW });
  stampRequest(dir, r.id, NOW);
  expect(door().putLead(/** @type {any} */ (r), NOW)).toBeNull();
  settleRequest(dir, r.id, { state: "opened", now: NOW });
  return readRequest(dir, r.id);
};
const door = () => leadDoor({ ...process.env }, { requests: dir, main: made.main });
const row = (/** @type {string} */ area) => onHeldHub(() => leadOf(HARBOUR, area, { env: made.env }));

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

describe("a lead the backlog session asks the coordinator for, by the tick's own steps", () => {
  const MIN = 60_000;
  /** What the dispatcher told, and to whom. @type {{ text: string, to?: string }[]} */ let told = [];
  /** The message a command sent. @type {any[]} */ let sent = [];
  beforeEach(() => {
    [told, sent] = [[], []];
    vi.stubEnv("RISA_REQUESTS_DIR", dir);
    vi.stubEnv("RISA_MAIN", made.main);
    vi.stubEnv("RISA_NO_HAND_OVER", "");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    launch.mockReset();
  });

  /** `risa session ARGS`, run by SESSION. */
  const session = (/** @type {string} */ name, /** @type {string[]} */ ...args) => {
    vi.stubEnv("RISA_SESSION_NAME", name);
    const none = /** @type {any} */ (() => null);
    const send = () => (/** @type {any} */ m) => (sent.push(m), "sent");
    return sessionCommand(args, { plans: none, send, report: none, topics: () => [], chat: none });
  };
  /** AREA's lead, asked for by the backlog session and opened by the coordinator on its message: the request. */
  const asked = async (/** @type {string} */ area) => {
    const brief = join(made.root, "brief.md");
    writeFileSync(brief, `Fictional: keep the ${area} right.\n`);
    writeRecord(String(made.env.RISA_SESSIONS_DIR), "backlog", { kind: "backlog" });
    await session("backlog", "request", "lead", area, "--brief", brief);
    const [message] = sent.splice(0);
    expect(message).toMatchObject({ project: HARBOUR, session: "backlog", to: "coordinator" });
    const id = /session open (r\d+)/.exec(message.text)?.[1] ?? "";
    expect(readRequest(dir, id)).toMatchObject({ state: "asked", role: "lead", from: "backlog" });
    await session("coordinator", "open", id);
    return id;
  };

  /** The records of MACHINE's sessions: each machine has its own. */
  const recordsOf = (/** @type {string} */ machine) => join(made.root, machine, ".sessions");
  /** One tick's lead steps on MACHINE at the time AT, in the tick's order, each session there up until its record ends: the launches made. */
  const tick = (/** @type {string} */ machine, /** @type {number} */ at) =>
    onHeldHub(() => steps(machine, at));
  const steps = (/** @type {string} */ machine, /** @type {number} */ at) => {
    vi.stubEnv("RISA_MACHINE_NAME", machine);
    const sessions = recordsOf(machine);
    mkdirSync(sessions, { recursive: true });
    launch.mockImplementation((_cmd, args) => started(sessions, at, args));
    const env = { ...process.env };
    const p = { ...pathsOf(made.main, env), sessions, state: join(made.root, machine, "state.json") };
    const up = ["backlog", "inbox", "tender", "coordinator"].map((name) => ({ name, live: true }));
    const read = () => {
      const records = readRecords(sessions).map((r) => ({ ...r, live: !!r.record.pid && !r.record.ended }));
      return {
        records,
        processes: Object.assign(() => new Map(), { stale() {} }),
        facts: {
          now: at,
          sessions: [...up, ...records.map(({ name, live }) => ({ name, live }))],
          work: { on: true },
        },
      };
    };
    const facts = /** @type {any} */ ({
      ...{ p, g: read(), env, handed: { sessionsLiveOnHub: () => new Set() } },
      mode: { dryRun: false, notLead: null, limited: false, workOff: null, paused: false, hubDown: false },
      tell: (/** @type {string} */ text, /** @type {string} */ to) => void told.push({ text, to }),
    });
    const leads = takeStep(areaLeadsStep, facts, { hub: null }).result?.kept ?? [];
    const none = { logins: null, inboxHeld: null, away: false, vacant: false, shared: false };
    const drain = /** @type {any} */ ({ state: "normal", why: "" });
    const kept = takeStep(keepAliveStep, facts, { drain, tick: { accountAt: null }, ...none, leads });
    takeStep(watchStep, facts, {});
    takeStep(requestsStep, facts, { opening: kept.result?.opening ?? [] });
    return launch.mock.calls.splice(0).map(([, args]) => args.join(" "));
  };
  /** How the next launches go: "up", its record written as session.sh does; "lost", nothing seen of it; else why it fails. */
  let goes = "up";
  const started = (
    /** @type {string} */ sessions,
    /** @type {number} */ at,
    /** @type {string[]} */ args,
  ) => {
    const line = args.join(" ");
    const name = /\blead-[a-z]+(?= )/.exec(line)?.[0] ?? "";
    if (!["up", "lost"].includes(goes)) return { ok: false, code: 1, out: "", err: goes };
    const role = /--role (\w+)/.exec(line)?.[1];
    if (goes === "up")
      writeRecord(sessions, name, {
        ...(role ? { kind: "backlog", role } : {}),
        ...{ pid: process.pid, started: new Date(at).toISOString(), ended: undefined, exit: undefined },
      });
    return { ok: true, code: 0, out: "listed", err: "" };
  };
  beforeEach(() => {
    goes = "up";
    // The other cases' leads and requests: none is this one's to open or watch.
    for (const { area } of openLeads(HARBOUR, { env: made.env })) closeLead(HARBOUR, area, { env: made.env });
    onHeldHub(() => {
      const watched = readAllRequests(dir).filter((r) => r.state === "opened" && !r.confirmedAt);
      applyWatch(dir, /** @type {any} */ (watched.map((request) => ({ action: "confirm", request }))), NOW);
    });
  });
  // A request is asked and opened by commands, whose hub calls are a process each.
  const long = { timeout: scaledWait(BASE.testTimeout * 2) };

  it(
    "opens in its role with its row on the hub, the one refused before it holding up nothing",
    long,
    async () => {
      const [first, second] = [await asked("moles"), await asked("quays")];
      goes = "no wrapper";
      expect(tick("galley", NOW)).toHaveLength(1);
      expect(readRequest(dir, first)).toMatchObject({ state: "refused", why: "no wrapper" });
      expect(row("moles")).toBeNull();
      expect(told).toEqual([{ text: expect.stringContaining("no wrapper"), to: "backlog" }]);

      goes = "up";
      expect(tick("galley", NOW + MIN)).toEqual([expect.stringMatching(/ lead-quays .*--role lead /)]);
      expect(row("quays")).toMatchObject({ session: "lead-quays", request: second, charteredAt: null });
      expect(readRecord(recordsOf("galley"), "lead-quays")).toMatchObject({
        ...{ kind: "backlog", role: "lead", leadRequest: second },
      });
      expect(told).toHaveLength(1);
      expect(tick("galley", NOW + 3 * MIN)).toEqual([]);
      expect(readRequest(dir, second)?.confirmedAt).toBeTruthy();
      expect(told.slice(1)).toEqual([{ text: expect.stringContaining("lead-quays is up"), to: "backlog" }]);
    },
  );

  it(
    "left by its machine, is another's to open, to open again when it dies early, and to tell of",
    long,
    async () => {
      const id = await asked("berths");
      goes = "lost";
      expect(tick("galley", NOW)).toHaveLength(1);
      const left = /** @type {any} */ (readRequest(dir, id));
      expect(left).toMatchObject({ machine: "galley", state: "opened", askedAt: expect.any(String) });

      // Taken by the keep-alive once any watch of galley's would have given it up.
      goes = "up";
      const later = NOW + 20 * MIN;
      expect(tick("skiff", later)).toEqual([
        expect.stringMatching(/open-session\.sh lead-berths --main-checkout$/),
      ]);
      const taken = readRequest(dir, id);
      expect(taken).toMatchObject({ machine: "skiff", state: "opened" });
      expect(taken?.confirmedAt).toBeUndefined();
      // Galley, back, no longer settles it.
      vi.stubEnv("RISA_MACHINE_NAME", "galley");
      expect(applyWatch(dir, [{ action: "fail", request: left, why: "late" }], later)).toEqual([]);
      expect(readRequest(dir, id)?.state).toBe("opened");

      // Dead within its first minute: opened once more, by its request.
      const ended = new Date(later + MIN / 2).toISOString();
      writeRecord(recordsOf("skiff"), "lead-berths", { ended, exit: 1 });
      expect(tick("skiff", later + MIN)).toEqual([expect.stringMatching(/ lead-berths .*--role lead /)]);
      expect(readRequest(dir, id)).toMatchObject({ state: "opened", retried: 1, machine: "skiff" });
      expect(row("berths")?.request).toBe(id);
      expect(told).toEqual([]);

      expect(tick("skiff", later + 3 * MIN)).toEqual([]);
      expect(readRequest(dir, id)?.confirmedAt).toBeTruthy();
      expect(told).toEqual([{ text: expect.stringContaining("lead-berths is up"), to: "backlog" }]);
    },
  );
});
