// What the tick does to the open leads of areas (lead-door.ts) on a migrated hub: a request opened again after its
// lead was closed, and a lead's opening taken over from its request's start watch; and a lead asked of the coordinator
// taken through the tick's own steps, its session opened by the real launcher, a stand-in for the provider. Fictional areas.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { inProcHub } from "../../backlog/test-hub-inproc.mjs";
import {
  applyWatch,
  closeLead,
  createRequest,
  leadOf,
  openLeads,
  readAllRequests,
  sessionCommand,
  settleRequest,
  stampRequest,
  writeRecord,
} from "../sessions/door.ts";
import { readRequest } from "../sessions/request-store.ts";
import { bgClaudeStub, forgetBgCalls } from "../test-support/bg-claude-stub.ts";
import { HARBOUR, leadProject } from "../test-support/lead-fixture.ts";
import { entries, listMessages, outboxDir, sessionMailbox } from "../messaging/door.ts";
import { createMessage } from "../messaging/messages.ts";
import { onHeldHub } from "../test-support/held-calls.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { recordsNow } from "./facts-sessions.ts";
import { runGroup, spawnGroup } from "../test-support/test-temp.mjs";
import { leadDoor } from "./lead-door.ts";
import { pathsOf } from "./state.ts";
import { areaLeadsStep } from "./step-area-leads.ts";
import { keepAliveStep } from "./step-keep-alive.ts";
import { requestsStep } from "./step-requests.ts";
import { seatsBy } from "./step-seats-fixture.ts";
import { watchStep } from "./step-watch.ts";
import { takeStep } from "./step.ts";

/** The commands the steps run, only launches of a session here: each is REAL's, run and noted. */
const { launch, real } = vi.hoisted(() => ({
  launch: vi.fn((/** @type {any[]} */ ..._ask) => /** @type {any} */ (null)),
  real: { run: /** @type {any} */ (null) },
}));
vi.mock("../store/tick-hub.ts", async (/** @type {() => Promise<any>} */ real) =>
  (await import("../test-support/held-calls.ts")).heldCalls(await real()),
);
vi.mock("./run.ts", async (/** @type {() => Promise<any>} */ own) => {
  const module = await own();
  real.run = module.run;
  return { ...module, run: launch };
});

const NOW = Date.now();
// The commands' hub calls, a process each, run in this one; a hub that is down keeps its process.
afterAll(inProcHub());
/** @type {Awaited<ReturnType<typeof leadProject>>} */ let made;
let dir = "";

beforeAll(async () => {
  made = await leadProject();
  // The launcher asks git for its main checkout.
  const git = runGroup("git", ["init", "-q", "-b", "main", made.main], { encoding: "utf8" });
  expect(git.status, git.stderr).toBe(0);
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
  /** AREA's lead, asked for by the backlog session and opened by the coordinator on its message, on skiff where MORE words ask for it: the request. */
  const asked = async (/** @type {string} */ area, /** @type {string[]} */ ...more) => {
    const brief = join(made.root, "brief.md");
    writeFileSync(brief, `Fictional: keep the ${area} right.\n`);
    writeRecord(String(made.env.RISA_SESSIONS_DIR), "backlog", { kind: "backlog" });
    await session("backlog", "request", "lead", area, "--brief", brief, ...more);
    const [message] = sent.splice(0);
    expect(message).toMatchObject({ project: HARBOUR, session: "backlog", to: "coordinator" });
    const id = /session open (r\d+)/.exec(message.text)?.[1] ?? "";
    expect(readRequest(dir, id)).toMatchObject({ state: "asked", role: "lead", from: "backlog" });
    if (more.length) vi.stubEnv("RISA_MACHINE_NAME", "skiff");
    await session("coordinator", "open", id);
    return id;
  };

  /** The records of MACHINE's sessions: each machine has its own. */
  const recordsOf = (/** @type {string} */ machine) => join(made.root, machine, ".sessions");
  /** The process behind the provider's next session, and those before it. @type {ReturnType<typeof spawnGroup>[]} */
  let processes = [];
  /** Whether MACHINE goes down as it launches: the launch is never seen to end or to have started anything. */
  let lost = false;
  /** One tick's lead steps on MACHINE at the time AT, in the tick's order, over the sessions its records say are live: the launches made. */
  const tick = (
    /** @type {string} */ machine,
    /** @type {number} */ at,
    /** @type {string | null} */ notLead = null,
  ) => onHeldHub(() => steps(machine, at, notLead));
  const steps = (
    /** @type {string} */ machine,
    /** @type {number} */ at,
    /** @type {string | null} */ notLead,
  ) => {
    vi.stubEnv("RISA_MACHINE_NAME", machine);
    vi.stubEnv("RISA_SESSIONS_DIR", recordsOf(machine));
    launch.mockImplementation((...ask) => {
      if (lost) return { ok: true, code: 0, out: "", err: "" };
      return real.run(...ask);
    });
    processes.push(spawnGroup("sleep", ["600"], { stdio: "ignore" }));
    vi.stubEnv("STUB_PID", String(processes.at(-1)?.pid));
    const env = { ...process.env };
    const p = { ...pathsOf(made.main, env), state: join(made.root, machine, "state.json") };
    const up = ["backlog", "inbox", "tender", "coordinator"].map((name) => ({ name, live: true }));
    const records = recordsNow(p.sessions);
    const g = {
      records,
      processes: Object.assign(() => new Map(), { stale() {} }),
      facts: {
        now: at,
        sessions: [...up, ...records.map(({ name, live }) => ({ name, live }))],
        work: { on: true },
      },
    };
    const facts = /** @type {any} */ ({
      ...{ p, g, env, handed: { sessionsLiveOnHub: () => new Set() } },
      mode: { dryRun: false, notLead, limited: false, workOff: null, paused: false, hubDown: false },
      tell: (/** @type {string} */ text, /** @type {string} */ to) => void told.push({ text, to }),
    });
    /** STEP's result: a step that threw said so and gave none. @type {(step: any, earlier: any) => any} */
    const took = (step, earlier) => {
      const { result, lines } = takeStep(step, facts, earlier);
      expect(result, `${step.name}: ${lines.join("; ")}`).not.toBeNull();
      return result;
    };
    const { kept: leads } = took(areaLeadsStep, { hub: null });
    const none = { logins: null, inboxHeld: null, away: !!notLead, seats: seatsBy(), shared: false };
    const drain = { state: "normal", why: "" };
    const { opening } = took(keepAliveStep, { drain, tick: { accountAt: null }, ...none, leads });
    took(watchStep, {});
    took(requestsStep, { opening });
    return launch.mock.calls.splice(0).map(([, args]) => args.join(" "));
  };
  /** The session MACHINE's record of NAME says it opened, as the dispatcher reads it. */
  const up = (/** @type {string} */ machine, /** @type {string} */ name) =>
    recordsNow(recordsOf(machine)).find((x) => x.name === name);
  afterEach(() => {
    for (const p of processes.splice(0)) p.kill("SIGKILL");
  });
  beforeEach(() => {
    lost = false;
    vi.stubEnv("RISA_CLAUDE_BIN", bgClaudeStub(made.root));
    // The other cases' leads and requests: none is this one's to open or watch.
    for (const { area } of openLeads(HARBOUR, { env: made.env })) closeLead(HARBOUR, area, { env: made.env });
    onHeldHub(() => {
      const watched = readAllRequests(dir).filter((r) => r.state === "opened" && !r.confirmedAt);
      applyWatch(dir, /** @type {any} */ (watched.map((request) => ({ action: "confirm", request }))), NOW);
    });
  });
  // Each opening is the real launcher, a process.
  const long = { timeout: scaledWait(BASE.testTimeout * 2) };

  it(
    "opens in its role with its row on the hub, the one refused before it holding up nothing",
    long,
    async () => {
      const [first, second] = [await asked("moles"), await asked("quays")];
      const now = Date.now();
      vi.stubEnv("STUB_BG_FAIL", "moles");
      expect(tick("galley", now)).toHaveLength(1);
      const refused = readRequest(dir, first);
      expect(refused).toMatchObject({ state: "refused", why: expect.stringContaining("refused for moles") });
      expect(row("moles")).toBeNull();
      expect(told).toEqual([{ text: expect.stringContaining("refused for moles"), to: "backlog" }]);

      expect(tick("galley", now + 1000)).toEqual([expect.stringMatching(/ lead-quays .*--role lead /)]);
      expect(row("quays")).toMatchObject({ session: "lead-quays", request: second, charteredAt: null });
      expect(up("galley", "lead-quays")).toMatchObject({
        live: true,
        record: { kind: "backlog", role: "lead", leadRequest: second, pid: processes.at(-1)?.pid },
      });
      expect(told).toHaveLength(1);
      expect(tick("galley", now + 2 * MIN)).toEqual([]);
      expect(readRequest(dir, second)?.confirmedAt).toBeTruthy();
      expect(told.slice(1)).toEqual([{ text: expect.stringContaining("lead-quays is up"), to: "backlog" }]);
    },
  );

  it(
    "left by its machine, is another's to open, to open again when it dies early, and to tell of",
    long,
    async () => {
      const id = await asked("berths");
      const now = Date.now();
      lost = true;
      expect(tick("galley", now - 20 * MIN)).toHaveLength(1);
      const left = /** @type {any} */ (readRequest(dir, id));
      expect(left).toMatchObject({ machine: "galley", state: "opened", askedAt: expect.any(String) });

      // Taken by the keep-alive once any watch of galley's would have given it up.
      lost = false;
      // Ahead of its process's start by more than the second Linux's ps may put that too early: a record from
      // before the opening is no session of it.
      expect(tick("skiff", now - 5000)).toEqual([
        expect.stringMatching(/open-session\.sh lead-berths --main-checkout$/),
      ]);
      const lead = { kind: "backlog", role: "lead", leadRequest: id };
      expect(up("skiff", "lead-berths")).toMatchObject({ live: true, record: lead });
      const taken = readRequest(dir, id);
      expect(taken).toMatchObject({ machine: "skiff", state: "opened" });
      expect(taken?.confirmedAt).toBeUndefined();
      // Galley, back, no longer settles it.
      vi.stubEnv("RISA_MACHINE_NAME", "galley");
      expect(applyWatch(dir, [{ action: "fail", request: left, why: "late" }], now)).toEqual([]);
      expect(readRequest(dir, id)?.state).toBe("opened");

      // Dead within its first minute: opened once more, by its request.
      const died = processes.at(-1);
      died?.kill("SIGKILL");
      await new Promise((gone) => died?.once("exit", gone));
      forgetBgCalls(made.root);
      expect(up("skiff", "lead-berths")).toMatchObject({ live: false });
      const again = Date.now();
      expect(tick("skiff", again)).toEqual([expect.stringMatching(/ lead-berths .*--role lead /)]);
      expect(readRequest(dir, id)).toMatchObject({ state: "opened", retried: 1, machine: "skiff" });
      expect(up("skiff", "lead-berths")).toMatchObject({
        live: true,
        record: { ...lead, pid: processes.at(-1)?.pid },
      });
      expect(row("berths")?.request).toBe(id);
      expect(told).toEqual([]);

      expect(tick("skiff", again + 2 * MIN)).toEqual([]);
      expect(readRequest(dir, id)?.confirmedAt).toBeTruthy();
      expect(told).toEqual([{ text: expect.stringContaining("lead-berths is up"), to: "backlog" }]);
    },
  );

  it(
    "asked for with --here opens and comes back on that machine alone, though another leads the project (RISA-6379)",
    long,
    async () => {
      const away = "skiff leads harbour";
      const id = await asked("slips", "--here");
      const now = Date.now();
      // Opened by the coordinator on skiff, it stays galley's.
      expect(readRequest(dir, id)).toMatchObject({ machine: "galley", here: "galley", state: "pending" });
      expect(tick("skiff", now)).toEqual([]);
      expect(tick("galley", now, away)).toEqual([expect.stringMatching(/ lead-slips .*--role lead /)]);
      expect(row("slips")).toMatchObject({ request: id, here: "galley" });
      expect(up("galley", "lead-slips")).toMatchObject({ live: true, record: { leadHere: "galley" } });
      tick("galley", now + 2 * MIN, away);
      expect(readRequest(dir, id)?.confirmedAt).toBeTruthy();

      // Down, and long past any watch.
      const died = processes.find((p) => p.pid === up("galley", "lead-slips")?.record.pid);
      died?.kill("SIGKILL");
      await new Promise((gone) => died?.once("exit", gone));
      forgetBgCalls(made.root);
      const later = now + 60 * MIN;
      expect(tick("skiff", later)).toEqual([]);
      expect(tick("galley", later, away)).toEqual([
        expect.stringMatching(/open-session\.sh lead-slips --main-checkout$/),
      ]);
      expect(up("galley", "lead-slips")).toMatchObject({ live: true, record: { leadHere: "galley" } });
    },
  );

  it("asked for without it waits where another machine leads the project", async () => {
    await asked("weirs-2");
    expect(tick("galley", Date.now(), "skiff leads harbour")).toEqual([]);
  });
});
