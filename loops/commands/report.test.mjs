// The report command (report.ts) and attention's reports: reportMessage, reportTarget and isDuplicate, pure,
// over made-up facts; then the CLI from a temp main checkout with fictional peers in a
// temp machine config whose projects share an inbox store with `messages` on the hub and no
// hub reachable, each test's own run log, outbox and asks folder: a report is the signed
// envelope in the outbox. Nothing reads ~/.risa or the real .loops.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listAsks } from "../attention/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { storeFor } from "../store/private-store-write.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { createMessage, listMessages } from "../messaging/messages.ts";
import { entries, outboxDir } from "../messaging/outbox.ts";
import { DEDUPE_MS, isDuplicate, reportHash, reportMessage, reportTarget } from "../attention/report.ts";
import { readRunLog } from "../landing/run-log.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { unnoticed } from "../test-support/hub-notice.ts";

const CLI = join(new URL(".", import.meta.url).pathname, "report.ts");
// Nothing listens on port 1: every send queues in the outbox.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const fixture = () => JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));

describe("reportMessage", () => {
  it("carries the kind, what, evidence, workaround and the reporter", () => {
    const text = reportMessage({
      kind: "inefficiency",
      what: "the sync waits  a minute\non a lease",
      evidence: "sync took 64s",
      workaround: "ran it again",
      session: "prd-widgets",
      project: "sample",
    });
    expect(text).toBe(
      [
        "Report (inefficiency) from prd-widgets in sample",
        "What: the sync waits a minute on a lease",
        "Evidence: sync took 64s",
        "Workaround: ran it again",
      ].join("\n"),
    );
  });

  it("says so when there is no evidence or workaround", () => {
    const text = reportMessage({ kind: "fault", what: "x", session: "s", project: "p" });
    expect(text).toContain("Evidence: none given");
    expect(text).toContain("Workaround: none");
  });
});

describe("reportTarget", () => {
  const sample = { ...fixture(), name: "sample" };
  const tool = { ...fixture(), name: "toolsmith", tool: { ...fixture().tool, self: true } };
  const repos = [
    { path: "/repos/sample", config: sample },
    { path: "/repos/toolsmith", config: tool },
  ];

  it("is the own project without --risa", () => {
    expect(reportTarget({ config: sample, repos })).toEqual({ project: "sample", risa: false });
  });

  it("is the tool.self repo's project with --risa", () => {
    expect(reportTarget({ config: sample, risa: true, repos })).toEqual({ project: "toolsmith", risa: true });
  });

  it("is the own project with --risa when it sets tool.self", () => {
    expect(reportTarget({ config: tool, risa: true, repos })).toEqual({ project: "toolsmith", risa: false });
  });

  it("refuses --risa with the reason when no repo sets tool.self", () => {
    const r = reportTarget({ config: sample, risa: true, repos: [repos[0]] });
    expect(r).toHaveProperty("refused");
    expect(/** @type {any} */ (r).refused).toContain("tool.self");
  });
});

describe("isDuplicate", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const hash = reportHash({ kind: "fault", what: "land hangs", target: "sample" });
  const entry = (time, extra = {}) => ({ time, kind: "report", hash, machine: "mac-a", ...extra });

  it("matches the same hash from the same machine within 24 hours", () => {
    const e = entry("2026-11-30T02:00:00Z");
    expect(isDuplicate([e], { hash, machine: "mac-a", now })).toBe(e);
  });

  it("lets it through after 24 hours, from another machine, or for another hash", () => {
    expect(
      isDuplicate([entry(new Date(now - DEDUPE_MS).toISOString())], { hash, machine: "mac-a", now }),
    ).toBe(null);
    expect(
      isDuplicate([entry("2026-11-30T02:00:00Z", { machine: "mac-b" })], { hash, machine: "mac-a", now }),
    ).toBe(null);
    expect(
      isDuplicate([entry("2026-11-30T02:00:00Z", { kind: "rotate" })], { hash, machine: "mac-a", now }),
    ).toBe(null);
    expect(isDuplicate([entry("2026-11-30T02:00:00Z")], { hash: "other", machine: "mac-a", now })).toBe(null);
  });

  it("hashes kind, what and target only", () => {
    expect(reportHash({ kind: "fault", what: "land  hangs", target: "sample" })).toBe(hash);
    expect(reportHash({ kind: "inefficiency", what: "land hangs", target: "sample" })).not.toBe(hash);
    expect(reportHash({ kind: "fault", what: "land hangs", target: "toolsmith" })).not.toBe(hash);
  });
});

describe("the CLI", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let sample;
  /** @type {string} */ let toolsmith;
  /** @type {string} */ let lonely;
  /** @type {string} */ let machineFile;
  /** @type {string} */ let remote;
  /** @type {Record<string, string | undefined>} */ let env;
  let n = 0;

  /** A project's main checkout at root/NAME: the fixture's config, renamed, with a backlog session record when BACKLOG. */
  const project = (/** @type {string} */ name, { backlog = true, self = false, inbox = true } = {}) => {
    const dir = join(root, name);
    mkdirSync(join(dir, ".git"), { recursive: true });
    const base = fixture();
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({
        ...base,
        name,
        ...(inbox ? { inbox: { repo: remote } } : {}),
        tool: { ...base.tool, ...(self ? { self: true } : {}) },
      }),
    );
    if (backlog) {
      mkdirSync(join(dir, ".loops", ".sessions"), { recursive: true });
      writeFileSync(
        join(dir, ".loops", ".sessions", "backlog.json"),
        JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
      );
    }
    return dir;
  };
  const run = (/** @type {string} */ main, /** @type {string[]} */ args, extra = {}) =>
    spawnSync("node", [CLI, ...args, "--main", main], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(main, "risa.json"), ...extra },
    });
  /** The signed envelopes in this test's outbox, to PROJECT. */
  const sent = (project = "sample") =>
    entries({ dir: outboxDir(/** @type {any} */ (env)) }).filter((e) => e.to === project);
  const own = () => sent("sample");
  const reports = () =>
    readRunLog(/** @type {string} */ (env.RISA_RUN_LOG)).filter((e) => e.kind === "report");

  beforeAll(() => {
    root = realpathSync(tempDir("report-test-"));
    remote = join(root, "store.git");
    expect(runGroup("git", ["init", "-q", "--bare", "-b", "main", remote], { limit: 30 }).status).toBe(0);
    const store = storeFor(remote, {
      env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, "store-clone") },
    });
    store.write(MARKER_FILE, () => markerText(["messages"]), "fixture marker", { log: () => {} });
    sample = project("sample");
    toolsmith = project("toolsmith", { self: true });
    lonely = project("lonely", { backlog: false, inbox: false });
    machineFile = join(root, "machine.json");
    writeFileSync(
      machineFile,
      JSON.stringify({ repos: [{ path: sample }, { path: toolsmith }, { path: lonely }] }),
    );
  });
  beforeEach(() => {
    const t = join(root, `t${++n}`);
    env = {
      ...process.env,
      ...IDENTITY,
      HOME: join(t, "home"),
      RISA_HUB_URL: DEAD,
      RISA_MACHINE_KEY: join(t, "mac-a.key"),
      RISA_MACHINE_CONFIG: machineFile,
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(t, "clones"),
      RISA_MESSAGES_DIR: join(t, "box"),
      RISA_RUN_LOG: join(t, "run-log.jsonl"),
      RISA_ASKS_DIR: join(t, "asks"),
      RISA_SESSION: "prd-widgets",
      RISA_SESSION_NAME: "",
    };
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("queues one signed message to the own backlog and logs one report run-log entry", () => {
    const r = run(sample, [
      "land hangs on the lease",
      "--evidence",
      "waited 10m",
      "--workaround",
      "killed it",
    ]);
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("queued to sample");
    const list = own();
    expect(list).toHaveLength(1);
    expect(list[0].text).toBe(
      "Report (fault) from prd-widgets in sample\nWhat: land hangs on the lease\nEvidence: waited 10m\nWorkaround: killed it",
    );
    expect(list[0].from).toMatchObject({ project: "sample", machine: "mac-a", session: "prd-widgets" });
    const logged = reports();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      report: "fault",
      target: "sample",
      session: "prd-widgets",
      machine: "mac-a",
      hash: reportHash({ kind: "fault", what: "land hangs on the lease", target: "sample" }),
    });
  });

  it("sends the same report once in 24 hours, new evidence or not, and again after", () => {
    expect(run(sample, ["the sync is slow", "--kind", "inefficiency"]).status).toBe(0);
    const again = run(sample, ["the sync is slow", "--kind", "inefficiency", "--evidence", "a new 90s run"]);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("already reported");
    expect(own()).toHaveLength(1);
    expect(reports()).toHaveLength(1);
    // A day back, it's held back no more.
    const log = /** @type {string} */ (env.RISA_RUN_LOG);
    const [old] = reports();
    writeFileSync(
      log,
      JSON.stringify({ ...old, time: new Date(Date.now() - DEDUPE_MS - 60_000).toISOString() }) + "\n",
    );
    const later = run(sample, ["the sync is slow", "--kind", "inefficiency"]);
    expect(later.status).toBe(0);
    expect(later.stdout).not.toContain("already reported");
    expect(own()).toHaveLength(2);
    expect(reports()).toHaveLength(2);
  });

  it("file --risa forwards a report's message as its reporter's, tag kept, and marks it done", () => {
    const box = /** @type {string} */ (env.RISA_MESSAGES_DIR);
    const { id } = createMessage(box, {
      from: { project: "sample", machine: "mac-a", session: "signal-jobs" },
      to: "sample",
      text: reportMessage({
        kind: "fault",
        what: "A job died [signal job-failed:quick]",
        evidence: "Risa 1.2.0",
        session: "signal-jobs",
        project: "sample",
      }),
    });
    const r = run(sample, ["file", id, "--risa"]);
    expect(r.status, r.stderr).toBe(0);
    const [m] = sent("toolsmith");
    expect(m.text).toMatch(
      /^Report \(fault\) from signal-jobs in sample\nWhat: A job died \[signal job-failed:quick\]/,
    );
    expect(listMessages(box)).toEqual([]);
  });

  it("file --risa adds no release of its own to another's report (RISA-5462)", () => {
    const { id } = createMessage(/** @type {string} */ (env.RISA_MESSAGES_DIR), {
      from: { project: "sample", machine: "mac-a", session: "prd-pump" },
      to: "sample",
      text: reportMessage({
        kind: "fault",
        what: "The pump hums",
        evidence: "on v0.34.0",
        session: "prd-pump",
        project: "sample",
      }),
    });
    expect(run(sample, ["file", id, "--risa"]).status).toBe(0);
    expect(sent("toolsmith").at(-1)?.text).toContain("Evidence: on v0.34.0\n");
  });

  it("--risa goes to the tool.self repo's backlog, and to its own from that repo", () => {
    const r = run(sample, ["the dispatcher drops a tick", "--risa"]);
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    const [m] = sent("toolsmith");
    expect(m.text).toContain("What: the dispatcher drops a tick");
    expect(m.text).toMatch(/Evidence: Risa \d+\.\d+\.\d+/);
    expect(m.from.project).toBe("sample");
    expect(own()).toHaveLength(0);
    expect(reports()[0].target).toBe("toolsmith");
    // Another program's version is no release of Risa's.
    expect(run(sample, ["the tick is late", "--risa", "--evidence", "Node v24.9.0"]).status).toBe(0);
    expect(sent("toolsmith").at(-1)?.text).toMatch(/Evidence: Node v24\.9\.0; Risa \d+\.\d+\.\d+/);
    const self = run(toolsmith, ["the check lease leaks", "--risa", "--evidence", "Risa 1 leaks"]);
    expect(self.status).toBe(0);
    expect(sent("toolsmith").at(-1)?.text).toMatch(/Evidence: Risa 1 leaks; Risa \d+\.\d+\.\d+/);
    // Without --risa its reporter's words stand alone.
    expect(run(toolsmith, ["the check lease drips", "--evidence", "on v0.34.0"]).status).toBe(0);
    expect(sent("toolsmith").at(-1)?.text).toContain("Evidence: on v0.34.0\n");
    expect(sent("toolsmith").map((e) => e.from.project)).toContain("toolsmith");
  });

  it("--upstream also files one ask report under the topic upstream", () => {
    const r = run(sample, ["the CI cache misses every run", "--kind", "inefficiency", "--upstream"]);
    expect(r.status).toBe(0);
    expect(own()).toHaveLength(1);
    const asks = listAsks(/** @type {string} */ (env.RISA_ASKS_DIR), { all: true });
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({
      kind: "report",
      topic: "upstream",
      session: "prd-widgets",
      text: own()[0].text,
    });
  });

  it("a found RISA_CONFIG naming a removed worktree reads the main checkout's; a missing pin refuses", () => {
    const gone = join(sample, ".loops/gone/risa.json");
    const r = run(sample, ["the worktree is gone"], { RISA_CONFIG: gone, RISA_CONFIG_FOUND: gone });
    expect(r.status, r.stderr).toBe(0);
    expect(own()).toHaveLength(1);
    const pin = run(sample, ["the pin is gone"], { RISA_CONFIG: gone, RISA_CONFIG_FOUND: "" });
    expect(pin.status).not.toBe(0);
    expect(pin.stderr).toContain("no project config");
  });

  it("--session names the reporter, and an unknown kind is refused", () => {
    expect(run(sample, ["the lamp hums", "--session", "prd-lamps"]).status).toBe(0);
    expect(own()[0].from.session).toBe("prd-lamps");
    const r = run(sample, ["the lamp hums", "--kind", "panic"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--kind is one of fault, inefficiency, not panic");
    expect(own()).toHaveLength(1);
  });

  it("names an unreachable target, exits non-zero and logs nothing", () => {
    // A machine whose only project has no inbox store: the other projects' store is not its.
    const alone = join(root, "alone.json");
    writeFileSync(alone, JSON.stringify({ repos: [{ path: lonely }] }));
    const r = run(lonely, ["the stack never comes up"], { RISA_MACHINE_CONFIG: alone });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("lonely can't be reached");
    expect(reports()).toHaveLength(0);
  });

  it("refuses --risa with the reason when no repo sets tool.self", () => {
    const solo = join(root, "solo.json");
    writeFileSync(solo, JSON.stringify({ repos: [{ path: sample }] }));
    const r = run(sample, ["a fault", "--risa"], { RISA_MACHINE_CONFIG: solo });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("tool.self");
    expect(own()).toHaveLength(0);
    expect(existsSync(/** @type {string} */ (env.RISA_RUN_LOG))).toBe(false);
  });
});
