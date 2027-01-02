// The facts a send is handed (message-facts.ts), against what is on disk in a throwaway checkout: its
// sessions' records and heartbeats, a job's owner, the backlog's topics, the store's projects and claims.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { processOf } from "../shared/processes.ts";
import { HubDown } from "../store/hub-db.ts";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub, setClaims } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { putLead } from "../sessions/door.ts";
import { leadRow } from "../test-support/lead-fixture.ts";
import { sharedOf } from "./shared-facts.ts";
import { addressFacts, callerOf, cliTo, consoleFacts, holderOf, sendFacts } from "./message-facts.ts";

vi.mock("./shared-facts.ts", async (real) => {
  const own = /** @type {typeof import("./shared-facts.ts")} */ (await real());
  return { ...own, sharedOf: vi.fn(own.sharedOf) };
});

const AT = "2026-12-01T09:00:00.000Z";
/** @type {string} */ let main;
/** @type {Record<string, string | undefined>} */ let env;
/** @type {ReturnType<typeof storeFor>} */ let store;
/** @type {string} */ let started;

/** VALUE as JSON at PATH in the checkout. */
const put = (/** @type {string} */ path, /** @type {unknown} */ value) => {
  mkdirSync(dirname(join(main, path)), { recursive: true });
  writeFileSync(join(main, path), JSON.stringify(value));
};
/** The record of the session NAME, running as this process unless EXTRA says otherwise. */
const session = (/** @type {string} */ name, extra = {}) =>
  put(`.loops/.sessions/${name}.json`, { pid: process.pid, started, ...extra });
const slice = (/** @type {string} */ name, extra = {}) =>
  session(name, { kind: "slice", topic: "rye", headless: "true", ...extra });
const claimOn = (/** @type {string} */ machine, renewedAt = new Date().toISOString(), state = "running") =>
  setClaims(hub, [{ project: "bakery", topic: "oats", machine, at: renewedAt, renewedAt, state }]);

let hub = "";
let dropHub = async () => {};
const hubDir = tempDir("message-facts-hub-");
beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(hubDir));
});
afterAll(async () => {
  await dropHub();
  removeTemp(hubDir);
});

beforeEach(async () => {
  await setClaims(hub, []);
  const root = testTempDir("message-facts");
  const remote = join(root, "store.git");
  expect(runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]).status).toBe(0);
  main = join(root, "bakery");
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  // Its config is named bakery-app, its store's file bakery.
  put("risa.json", { ...fixture, name: "bakery-app", inbox: { repo: remote, file: "bakery.md" } });
  mkdirSync(join(main, "plans"));
  writeFileSync(
    join(main, "plans", "backlog.md"),
    "# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| `rye` | — | — | — | — |\n",
  );
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
  const git = { NAME: "Fleet Test", EMAIL: "fleet@example.invalid" };
  env = {
    ...process.env,
    HOME: join(root, "home"),
    ...Object.fromEntries(
      Object.entries(git).flatMap(([k, v]) => [
        [`GIT_AUTHOR_${k}`, v],
        [`GIT_COMMITTER_${k}`, v],
      ]),
    ),
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_MACHINE_NAME: "alpha",
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MESSAGES_DIR: "",
    RISA_SESSIONS_DIR: "",
    RISA_SESSION: "",
    RISA_SESSION_NAME: "",
    RISA_JOB_ID: "",
    RISA_HUB_URL: hub,
  };
  store = storeFor(remote, { env });
  started = new Date(processOf(process.pid)?.startedMs ?? NaN).toISOString();
});

describe("a send's routes", () => {
  /** A project's file in the store, written through the clones folder CLONES (the checkout's own). */
  const projectFile = (/** @type {string} */ name, clones = env.RISA_INBOX_STORE) =>
    storeFor(join(dirname(main), "store.git"), { env: { ...env, RISA_INBOX_STORE: clones } }).write(
      `${name}.md`,
      () => `# ${name}\n`,
      `fixture ${name}`,
      { log: () => {} },
    );

  it("are this project by both its names, and the store's projects by their files", () => {
    projectFile("faraway");
    const facts = sendFacts(main, { env });
    expect(facts.routes()).toMatchObject({
      self: "bakery",
      configName: "bakery-app",
      machine: "alpha",
      own: { main, backlog: false },
      storeProjects: ["faraway"],
    });
  });

  it("know a project new in the store only after a fetch", () => {
    projectFile("faraway");
    const facts = sendFacts(main, { env });
    expect(facts.routes().storeProjects).toEqual(["faraway"]);
    projectFile("dairy", join(dirname(main), "other-clones"));
    expect(facts.routes().storeProjects).toEqual(["faraway"]);
    expect(facts.refetched().storeProjects.toSorted()).toEqual(["dairy", "faraway"]);
  });
});

describe("a send's address", () => {
  const address = () => sendFacts(main, { env }).address(main, "bakery");

  it("reads the live sessions, the topics, and an ended slice's restart", () => {
    slice("slice-rye-1");
    slice("slice-rye-2", { ended: AT });
    session("prd-rye", { kind: "prd", pid: 99_999_999 });
    const facts = address();
    expect([...facts.live]).toEqual(["slice-rye-1"]);
    expect([...facts.topics()]).toEqual(["rye"]);
    expect(facts.ended("slice-rye-2")).toContain("slice rye 2 --restart");
    for (const name of ["slice-rye-1", "prd-rye", "nobody"]) expect(facts.ended(name)).toBeNull();
  });

  it("reads a live slice as idle by its heartbeat, never one at work or one that takes posts", () => {
    const beat = { pid: process.pid, firstAt: AT, busyAt: AT, stoppedAt: AT, running: {} };
    slice("slice-rye-1");
    slice("slice-rye-2");
    slice("slice-rye-3", { inboxSocket: "/run/fictional.sock" });
    slice("slice-rye-4");
    put(".loops/.heartbeat/slice-rye-1/session.json", beat);
    put(".loops/.heartbeat/slice-rye-2/session.json", { ...beat, running: { c1: { tool: "Bash", at: AT } } });
    put(".loops/.heartbeat/slice-rye-3/session.json", beat);
    const { idle } = addressFacts(main, true, env);
    expect(idle("slice-rye-1")).toMatchObject({ since: AT });
    expect(idle("slice-rye-1")?.restart).toContain("slice rye 1 --restart");
    for (const n of [2, 3, 4]) expect(idle(`slice-rye-${n}`)).toBeNull();
  });

  it("reads another machine's running claim on a name's topic, a stale one too, never this machine's", async () => {
    await claimOn("beta");
    expect(address().elsewhere("slice-oats-3")).toBe(true);
    for (const name of ["slice-rye-3", "hotfix-oats"]) expect(address().elsewhere(name)).toBe(false);
    await claimOn("alpha");
    expect(address().elsewhere("prd-oats")).toBe(false);
    await claimOn("beta", AT);
    expect(address().elsewhere("prd-oats")).toBe(true);
  });

  it("finds a name with no topic by what another machine lists on the hub, and throws where that can't be asked (RISA-6036)", () => {
    const fact = { store: "bakery", session: "hotfix-oats" };
    const rows = [
      { machine: "beta", fact },
      { machine: "alpha", fact: { ...fact, session: "hotfix-here" } },
      { machine: "beta", fact: { ...fact, store: "dairy", session: "hotfix-milk" } },
    ];
    const listed = (/** @type {any} */ answer) =>
      sendFacts(main, { env, hub: () => answer }).address(main, "bakery").elsewhere;
    const elsewhere = listed({ ready: true, rows });
    const names = ["hotfix-oats", "hotfix-here", "hotfix-milk", "hotfix-none"];
    expect(names.filter(elsewhere)).toEqual(["hotfix-oats"]);
    expect(() => listed({ ready: false, rows: [] })("hotfix-oats")).toThrow("no session list");
  });

  it("throws where the topics can't be read", () => {
    writeFileSync(join(main, "risa.json"), "not json");
    expect(() => addressFacts(main, true, env).topics()).toThrow();
  });
});

describe("a researcher's name from before researchers had their own (RISA-5749)", () => {
  const renamed = (name = "backlog-rye") => sendFacts(main, { env }).renamed(main, "bakery", name);
  const live = { kind: "backlog", role: "researcher", pid: process.pid };

  it("is the live one asked for anew, while no session answers to the old name", () => {
    expect(renamed()).toBeNull();
    session("researcher-rye", live);
    // With no record of the old name, whose it was isn't known.
    expect(renamed()).toBe("researcher-rye");
    for (const other of ["backlog", "task-rye", "researcher-rye", "backlog-oats"])
      expect(renamed(other), other).toBeNull();
    session("backlog-rye", { ...live, ended: AT });
    expect(renamed()).toBe("researcher-rye");
    session("backlog-rye", live);
    expect(renamed()).toBeNull();
  });

  it("is one handing over, its last run ended, and none while the old name's is", () => {
    const over = {
      ...live,
      ended: new Date().toISOString(),
      rotating: true,
      rotatingAt: new Date().toISOString(),
    };
    session("researcher-rye", over);
    session("backlog-rye", { ...live, ended: AT });
    expect(renamed()).toBe("researcher-rye");
    session("backlog-rye", over);
    expect(renamed()).toBeNull();
  });

  it("is none for a plain extra backlog session's, nor once the researcher has ended", () => {
    session("researcher-rye", live);
    session("backlog-rye", { kind: "backlog", pid: process.pid, ended: AT });
    expect(renamed()).toBeNull();
    session("backlog-rye", { ...live, ended: AT });
    session("researcher-rye", { ...live, ended: AT });
    expect(renamed()).toBeNull();
  });
});

describe("a topic's holder", () => {
  const holder = (topic = "oats") =>
    holderOf(topic, "bakery", { store: () => store, machine: "alpha" }, { env });

  it("is the machine of the running claim, one renewed long ago too", async () => {
    await claimOn("beta");
    expect(holder()).toBe("beta");
    await claimOn("beta", AT);
    expect(holder()).toBe("beta");
    await claimOn("alpha", AT);
    expect(holder()).toBe("alpha");
  });

  it("is nobody with no claim on the topic, a landed one, or no store", async () => {
    expect(holder()).toBeNull();
    await claimOn("beta");
    expect(holder("rye")).toBeNull();
    await claimOn("beta", undefined, "landed");
    expect(holder()).toBeNull();
    await claimOn("beta");
    expect(holderOf("oats", "bakery", { store: () => null, machine: "alpha" }, { env })).toBeNull();
  });
});

describe("a send with no address, to the own project", () => {
  const to = (extra = {}, text = "the wave landed") =>
    sendFacts(main, { env: { ...env, ...extra } }).defaultTo(text);
  const JOB = { RISA_JOB_ID: "j1" };

  it("goes to the backlog session from the live coordinator and from what the backlog session runs", () => {
    session("backlog", { kind: "backlog" });
    session("coordinator", { kind: "coordinator" });
    session("side", { kind: "backlog", role: "task" });
    put("jobs/j1.json", { id: "j1", owner: "backlog" });
    const jobs = { ...JOB, RISA_JOBS_DIR: join(main, "jobs") };
    for (const from of [{ RISA_SESSION_NAME: "coordinator" }, { RISA_SESSION_NAME: "side" }, jobs])
      expect(to(from)).toBe("backlog");
    expect(to({ RISA_SESSION_NAME: "coordinator" }, "Report (bug) from rye: a fault")).toBeNull();
    expect(to({ RISA_SESSION_NAME: "prd-rye" })).toBeNull();
  });

  it("goes to the project's mailbox while no backlog session is live", () => {
    session("coordinator", { kind: "coordinator" });
    session("backlog", { kind: "backlog", ended: AT });
    expect(to({ RISA_SESSION_NAME: "coordinator" })).toBeNull();
  });
});

it("a lead is closed for a reply to a message older than the one open now (RISA-1427)", () => {
  const { leadRequest } = sendFacts(main, { env: { ...env, RISA_HUB_URL: hub } });
  const byConsole = consoleFacts(main, { env: { ...env, RISA_HUB_URL: hub } }).leadRequest;
  expect([byConsole("lead-ovens"), byConsole("prd-rye")]).toEqual([null, undefined]);
  const at = (/** @type {string | null} */ sent) => leadRequest("bakery", "lead-ovens", sent);
  expect([at(null), leadRequest("bakery", "prd-rye", null)]).toEqual([null, undefined]);
  putLead(leadRow("bakery", "ovens"), { env: { ...process.env, ...env, RISA_HUB_URL: hub } });
  expect([at(null), at("2027-01-15T12:30:00Z"), at("2027-01-15T11:30:00Z")]).toEqual(["r1", "r1", null]);
  expect(byConsole("lead-ovens")).toBe("r1");
});

it("the chat a project shares is named, its own old one still closing or not (RISA-5878)", () => {
  const chatOf = (by = "coordinator") => sendFacts(main, { env }).chatOf(by);
  expect(chatOf()).toBeNull();
  vi.mocked(sharedOf).mockReturnValue({ on: true, main: "mill" });
  onTestFinished(() => void vi.mocked(sharedOf).mockReset());
  expect(chatOf()).toBe("mill");
  // A lead's words to the user go there too; any other session's may go by the coordinator.
  expect([chatOf("lead-tides"), chatOf("prd-rye")]).toEqual(["mill", null]);
  session("backlog", { kind: "backlog" });
  expect(chatOf()).toBe("mill");
});

describe("the command's --to", () => {
  it("is the one given, else backlog for another project's message that is no report", () => {
    vi.stubEnv("RISA_CONFIG", env.RISA_CONFIG);
    onTestFinished(() => void vi.unstubAllEnvs());
    const report = "Report (bug) from rye: a fault";
    expect(cliTo("mill", "the wave landed", "prd-rye")).toBe("prd-rye");
    expect(cliTo("mill", report, "coordinator")).toBe("coordinator");
    expect(cliTo("mill", "the wave landed", undefined)).toBe("backlog");
    expect(cliTo("mill", report, undefined)).toBeNull();
    for (const own of ["bakery", "bakery-app"]) expect(cliTo(own, "the wave landed", undefined)).toBeNull();
  });
});

describe("a console's facts", () => {
  it("are each session's topic by its record and whether it is live, and nobody leading with no lease in use", () => {
    session("prd-rye", { kind: "prd", topic: "rye" });
    session("plan-oats", { kind: "plan", ended: AT });
    // Ended idle with its worktree kept, so its topic is down until a message (RISA-5336); another's is gone.
    const down = { kind: "prd", pid: 0, started: AT, ended: AT, idleEnd: { at: AT, items: [] } };
    for (const topic of ["bran", "spelt"]) session(`prd-${topic}`, { ...down, topic });
    mkdirSync(join(main, ".loops", "bran"), { recursive: true });
    const facts = consoleFacts(main, { env });
    const names = ["prd-rye", "plan-oats", "prd-bran", "prd-spelt", "prd-millet"];
    expect(Object.fromEntries(names.map((name) => [name, facts.record(name)]))).toEqual({
      "prd-rye": { topic: "rye", live: true, idle: false },
      "plan-oats": { topic: null, live: false, idle: false },
      "prd-bran": { topic: "bran", live: false, idle: true },
      "prd-spelt": { topic: "spelt", live: false, idle: false },
      "prd-millet": undefined,
    });
    expect([facts.self(), facts.reader("coordinator")]).toEqual([
      { project: "bakery", machine: "alpha" },
      { lead: null },
    ]);
  });

  it("say a lead that can't be read isn't known, a send's too, and nobody's where no hub is set (RISA-5465)", async () => {
    const down = () => {
      throw new HubDown("nothing listens");
    };
    const lost = { lead: null, unread: expect.stringMatching(/\S/) };
    const log = () => {};
    // Kept by this machine as its own from here on, which is no answer once the hub is away.
    await claimOn("alpha");
    expect(sendFacts(main, { env, log }).reader("bakery", "prd-oats")).toEqual({ holder: "alpha" });
    expect(consoleFacts(main, { env, hub: down, log }).reader("coordinator")).toEqual(lost);
    const facts = sendFacts(main, { env, hub: down, log });
    for (const to of [null, "prd-oats"]) {
      expect(facts.reader("bakery", to), String(to)).toEqual(lost);
      expect(await facts.reader("bakery", to, async () => down()), String(to)).toEqual(lost);
    }
    // A hub from before there were leases.
    const old = async (/** @type {string} */ op) => (op === "leads.list" ? { ready: false } : { claims: [] });
    expect(await facts.reader("bakery", null, old)).toEqual(lost);
    const hubless = { ...env, RISA_HUB_URL: "" };
    expect(consoleFacts(main, { env: hubless, log }).reader("coordinator")).toEqual({ lead: null });
    for (const to of [null, "prd-oats"]) {
      const none = sendFacts(main, { env: hubless, log });
      expect(none.reader("bakery", to)).toEqual({ lead: null });
      expect(await none.reader("bakery", to, async () => down())).toEqual({ lead: null });
    }
  });
});

describe("whether a standing session is up, for a send's line (RISA-5461)", () => {
  const presence = { fact: { store: "bakery", session: "backlog" }, machine: "beta" };
  /** A hub whose presence list is LISTED. */
  const hubOf = (/** @type {any} */ listed) => (/** @type {string} */ op) => {
    if (op !== "facts.list")
      return { ready: true, claims: [], seats: [], leads: [{ project: "bakery", machine: "alpha" }] };
    if (listed instanceof Error) throw listed;
    return listed;
  };
  const up = async (/** @type {string} */ session, /** @type {any} */ listed) => {
    const hub = hubOf(listed);
    const facts = sendFacts(main, { env, hub, log: () => {} });
    const readers = [
      facts.reader("bakery", session),
      await facts.reader("bakery", session, async (op) => hub(op)),
    ];
    expect(readers[1]).toEqual(readers[0]);
    return readers[0];
  };

  it("is told by the machines' list, and one that can't be read leaves the lead known", async () => {
    const listed = { ready: true, rows: [presence] };
    expect(await up("backlog", listed)).toEqual({ lead: "alpha", up: true });
    expect(await up("coordinator", listed)).toEqual({ lead: "alpha", up: false });
    for (const none of [{ ready: false }, new Error("the hub is slow")])
      expect(await up("backlog", none)).toEqual({ lead: "alpha", up: false });
    expect(await up("prd-oats", listed)).toEqual({ lead: "alpha" });
  });

  it("is its coordinator for the backlog's mail of a project that shares the main chat", async () => {
    vi.mocked(sharedOf).mockReturnValue({ on: true, main: "mill" });
    onTestFinished(() => void vi.mocked(sharedOf).mockReset());
    const coordinator = {
      ready: true,
      rows: [{ ...presence, fact: { ...presence.fact, session: "coordinator" } }],
    };
    expect(await up("backlog", coordinator)).toEqual({ lead: "alpha", up: true });
    expect(await up("backlog", { ready: true, rows: [presence] })).toEqual({ lead: "alpha", up: false });
  });
});

it("whoever sits in a role's seat reads its mail, and nobody's goes to the first of them at work", async () => {
  const seat = (/** @type {string} */ role, /** @type {string | null} */ machine, lapsed = false) => ({
    ...{ project: "bakery", role, machine, lapsed },
  });
  const reader = async (/** @type {string | null} */ session, /** @type {any[]} */ seats) => {
    const hub = (/** @type {string} */ op) =>
      op === "facts.list"
        ? { ready: true, rows: [] }
        : { ready: true, claims: [], seats, leads: [{ project: "bakery", machine: "alpha" }] };
    const facts = sendFacts(main, { env, hub, log: () => {} });
    const read = facts.reader("bakery", session);
    expect(await facts.reader("bakery", session, async (op) => hub(op))).toEqual(read);
    return read;
  };
  const apart = [seat("coordinator", "beta"), seat("backlog", "gamma"), seat("tender", "delta")];
  expect(await reader("coordinator", apart)).toEqual({ holder: "beta", up: false });
  expect(await reader("backlog", apart)).toEqual({ holder: "gamma", up: false });
  expect(await reader("tender", apart)).toEqual({ holder: "delta" });
  expect(await reader(null, apart)).toEqual({ holder: "beta" });
  expect(await reader(null, [seat("coordinator", "beta", true), apart[1]])).toEqual({ holder: "gamma" });
  expect(await reader(null, [seat("coordinator", null)])).toEqual({ lead: "alpha" });
  // A session with no seat goes by the lead, as ever.
  expect(await reader("prd-oats", apart)).toEqual({ lead: "alpha" });
});

describe("a caller", () => {
  it("reads the project's mailbox as its role holder or with no session, its own folder else", () => {
    const own = (/** @type {string} */ name) => join(main, ".loops", ".messages-to", name);
    const project = join(main, ".loops", ".messages");
    const of = (/** @type {string} */ name) =>
      callerOf(main, { ...env, RISA_SESSION_NAME: name, RISA_NO_SESSION: "1" });
    expect(of("prd-rye")).toEqual({ dir: own("prd-rye"), folder: own("prd-rye") });
    expect(of("tender")).toEqual({ dir: project, folder: own("tender") });
    expect(of("coordinator")).toEqual({ dir: project, folder: project });
    expect(of("")).toEqual({ dir: project, folder: null });
  });
});
