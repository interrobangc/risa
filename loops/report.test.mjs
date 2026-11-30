// The report command (report.mjs): reportMessage, reportTarget and isDuplicate, pure,
// over made-up facts; then the CLI from a temp main checkout with fictional peers in a
// temp machine config (no inbox store), each test's own run log, mailbox and asks
// folder. Nothing reads ~/.risa or the real .loops.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listAsks } from "./asks.mjs";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { listMessages, mailboxDir } from "./messages.mjs";
import { DEDUPE_MS, isDuplicate, readRunLog, reportHash, reportMessage, reportTarget } from "./report.mjs";

const CLI = join(new URL(".", import.meta.url).pathname, "report.mjs");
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
  /** @type {Record<string, string | undefined>} */ let env;
  let n = 0;

  /** A project's main checkout at root/NAME: the fixture's config, renamed, with a backlog session record when BACKLOG. */
  const project = (/** @type {string} */ name, { backlog = true, self = false } = {}) => {
    const dir = join(root, name);
    mkdirSync(join(dir, ".git"), { recursive: true });
    const base = fixture();
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...base, name, tool: { ...base.tool, ...(self ? { self: true } : {}) } }),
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
  const own = () => listMessages(/** @type {string} */ (env.RISA_MESSAGES_DIR));
  const reports = () =>
    readRunLog(/** @type {string} */ (env.RISA_RUN_LOG)).filter((e) => e.kind === "report");

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "report-test-")));
    sample = project("sample");
    toolsmith = project("toolsmith", { self: true });
    lonely = project("lonely", { backlog: false });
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
      HOME: join(t, "home"),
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

  it("delivers one message to the own backlog's mailbox and one report run-log entry", () => {
    const r = run(sample, [
      "land hangs on the lease",
      "--evidence",
      "waited 10m",
      "--workaround",
      "killed it",
    ]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("sent m1 to sample");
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

  it("--risa goes to the tool.self repo's backlog, and to its own from that repo", () => {
    const r = run(sample, ["the dispatcher drops a tick", "--risa"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const [m] = listMessages(mailboxDir(toolsmith));
    expect(m.text).toContain("What: the dispatcher drops a tick");
    expect(m.from.project).toBe("sample");
    expect(own()).toHaveLength(0);
    expect(reports()[0].target).toBe("toolsmith");
    const self = run(toolsmith, ["the check lease leaks", "--risa"]);
    expect(self.status).toBe(0);
    expect(own()).toHaveLength(1);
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

  it("names an unreachable target, exits non-zero and logs nothing", () => {
    const r = run(lonely, ["the stack never comes up"]);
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
