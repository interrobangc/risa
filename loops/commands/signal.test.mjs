// A signal through its real ports (report-facts.ts), in-process and by its command line (signal.ts), from
// a temp main checkout with a fictional peer in a temp machine config (no inbox store), each test's own
// run log and mailbox. The rules are loops/attention/signal.test.mjs's. Nothing reads ~/.risa.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readRunLog } from "../landing/run-log.ts";
import { entries, outboxDir } from "../messaging/outbox.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { signalReport } from "./report-facts.ts";

const CLI = join(import.meta.dirname, "signal.ts");
const fixture = () => JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));

describe("a signal through its real ports", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let sample;
  /** @type {string} */ let lonely;
  /** @type {Record<string, string | undefined>} */ let env;
  let n = 0;
  const now = Date.parse("2026-11-30T12:00:00Z");

  /** A project's main checkout at root/NAME: the fixture's config, renamed, with a backlog session record when BACKLOG. */
  const project = (/** @type {string} */ name, { backlog = true } = {}) => {
    const dir = join(root, name);
    mkdirSync(join(dir, ".git"), { recursive: true });
    writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...fixture(), name }));
    if (backlog) {
      mkdirSync(join(dir, ".loops", ".sessions"), { recursive: true });
      writeFileSync(
        join(dir, ".loops", ".sessions", "backlog.json"),
        JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
      );
    }
    return dir;
  };
  const ctx = (/** @type {string} */ main, extra = {}) => ({
    env: { ...env, RISA_CONFIG: join(main, "risa.json") },
    cwd: main,
    now,
    ...extra,
  });
  const signal = {
    source: "jobs",
    key: "job-lost:nightly-build",
    what: "a job was lost",
    evidence: "job j7 lost at 03:00",
  };
  /** The signed envelopes the sends queued in this test's outbox (the hub is dead), oldest first. */
  const own = () => entries({ dir: outboxDir(env) }).sort((x, y) => x.sentAt.localeCompare(y.sentAt));
  const events = (/** @type {string} */ kind) =>
    readRunLog(/** @type {string} */ (env.RISA_RUN_LOG)).filter((e) => e.kind === kind);

  beforeAll(() => {
    root = realpathSync(tempDir("signal-test-"));
    sample = project("sample");
    lonely = project("lonely", { backlog: false });
    const machineFile = join(root, "machine.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: sample }, { path: lonely }] }));
    env = { RISA_MACHINE_CONFIG: machineFile };
  });
  afterAll(() => removeTemp(root));
  beforeEach(() => {
    const t = join(root, `t${++n}`);
    env = {
      ...process.env,
      HOME: join(t, "home"),
      RISA_MACHINE_CONFIG: /** @type {string} */ (env.RISA_MACHINE_CONFIG),
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(t, "clones"),
      RISA_MESSAGES_DIR: join(t, "box"),
      RISA_RUN_LOG: join(t, "run-log.jsonl"),
      RISA_ASKS_DIR: join(t, "asks"),
      RISA_SESSION: "prd-widgets",
      RISA_SESSION_NAME: "",
      RISA_SIGNAL: "",
      // Nothing listens on port 1: every send queues in HOME's outbox.
      RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
      RISA_MACHINE_KEY: join(t, "mac-a.key"),
    };
  });

  it("delivers one tagged report from signal-<source> naming the version", () => {
    const r = signalReport(signal, ctx(sample, { version: "0.4.0" }));
    expect(r.outcome).toBe("sent");
    const list = own();
    expect(list).toHaveLength(1);
    const tag = "[signal job-lost:nightly-build]";
    expect(list[0].text).toContain(`What: a job was lost ${tag}`);
    expect(list[0].text).toContain(`Evidence: job j7 lost at 03:00; ${tag}; Risa 0.4.0`);
    expect(list[0].text).toContain("Report (fault) from signal-jobs in sample");
    expect(list[0].from).toMatchObject({ project: "sample", session: "signal-jobs" });
    expect(events("report")).toHaveLength(1);
  });

  it("names the running release when no version is given", () => {
    const version = JSON.parse(readFileSync(join(CLI, "..", "..", "..", "package.json"), "utf8")).version;
    expect(signalReport({ ...signal, kind: "inefficiency" }, ctx(sample)).outcome).toBe("sent");
    expect(own()[0].text).toContain(`Risa ${version}`);
    expect(own()[0].text).toContain("Report (inefficiency)");
  });

  it("the command line exits 0 on an unreachable target, and on bad usage", () => {
    const run = (/** @type {string[]} */ args) =>
      runGroup("node", [CLI, ...args], {
        cwd: lonely,
        encoding: "utf8",
        env: { ...env, RISA_CONFIG: join(lonely, "risa.json") },
        limit: 60,
      });
    const r = run(["jobs", "job-lost:nightly-build", "a job was lost", "--evidence", "j7"]);
    expect(r.status).toBe(0);
    expect(events("signal")).toHaveLength(1);
    const bad = run(["jobs"]);
    expect(bad.status).toBe(0);
    expect(bad.stderr).toContain("usage");
  });
});
