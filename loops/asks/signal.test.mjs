// The signal reporter (signal.ts): signalTag, signalKey, foldLabel and rescueDue, pure,
// over made-up facts; then signalReport in-process and its command line from a temp main
// checkout with a fictional peer in a temp machine config (no inbox store), each test's
// own run log and mailbox. Nothing reads ~/.risa or the real .loops.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { entries, outboxDir } from "../messaging/outbox.ts";
import { readRunLog, reportHash } from "./report.ts";
import { foldLabel, rescueDue, signalKey, signalReport, signalTag } from "./signal.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const CLI = join(new URL(".", import.meta.url).pathname, "signal.ts");
const fixture = () => JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
const DAY = 86_400_000;

describe("signalTag and signalKey", () => {
  it("round-trip a key, and read none from an untagged text", () => {
    for (const key of ["check-slow:quick", "job-lost:nightly-build", "flake:loops/widget.test.mjs"]) {
      expect(signalKey(`the check ran long ${signalTag(key)} once`)).toBe(key);
    }
    expect(signalTag("rescue:finish")).toBe("[signal rescue:finish]");
    expect(signalTag(" job-lost:nightly  build]x ")).toBe("[signal job-lost:nightly-build-x]");
    expect(signalKey("[signal flake:lib/calendar.test.mjs]")).toBe("flake:lib/calendar.test.mjs");
    expect(signalKey("[signal two words]")).toBe(null);
    expect(signalKey("the check ran long")).toBe(null);
    expect(signalKey(null)).toBe(null);
  });
});

describe("foldLabel", () => {
  it("folds case, digit runs and hex runs", () => {
    expect(foldLabel("Slice Check 12")).toBe("slice-check-#");
    expect(foldLabel("deploy a3f9c2e to Widgets")).toBe("deploy-#-to-widgets");
    expect(foldLabel("build2  watch-41")).toBe("build#-watch-#");
    expect(foldLabel("ci 7 for a3f9c2e")).toBe(foldLabel("CI 9 for 00be11f"));
    expect(foldLabel("feed the cat")).toBe("feed-the-cat");
  });
});

describe("rescueDue", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const rescue = (daysAgo, command = "land-resume") => ({
    time: new Date(now - daysAgo * DAY).toISOString(),
    kind: "rescue",
    command,
  });

  it("is true on the third event of one command within 7 days only", () => {
    expect(rescueDue([rescue(1), rescue(0)], "land-resume", now)).toBe(false);
    expect(rescueDue([rescue(6), rescue(1), rescue(0)], "land-resume", now)).toBe(true);
    expect(rescueDue([rescue(6), rescue(2), rescue(1), rescue(0)], "land-resume", now)).toBe(false);
    expect(rescueDue([rescue(8), rescue(1), rescue(0)], "land-resume", now)).toBe(false);
    expect(rescueDue([rescue(2, "finish"), rescue(1), rescue(0)], "land-resume", now)).toBe(false);
    expect(rescueDue([{ ...rescue(2), kind: "report" }, rescue(1), rescue(0)], "land-resume", now)).toBe(
      false,
    );
  });
});

describe("the report hash", () => {
  it("folds the version into a tagged what only", () => {
    const tagged = {
      kind: "fault",
      what: `jobs go missing ${signalTag("job-lost:build")}`,
      target: "sample",
    };
    expect(reportHash({ ...tagged, version: "0.1.0" })).not.toBe(reportHash({ ...tagged, version: "0.2.0" }));
    const plain = { kind: "fault", what: "jobs go missing", target: "sample" };
    expect(reportHash({ ...plain, version: "0.1.0" })).toBe(reportHash({ ...plain, version: "0.2.0" }));
    expect(reportHash(plain)).toBe(reportHash({ ...plain, version: "0.1.0" }));
  });
});

describe("signalReport", () => {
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

  it("delivers one tagged report from signal-<source> naming the version, once", () => {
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

    const again = signalReport(
      { ...signal, evidence: "job j8 lost at 04:00" },
      ctx(sample, { version: "0.4.0" }),
    );
    expect(again.outcome).toBe("duplicate");
    expect(own()).toHaveLength(1);

    const released = signalReport(signal, ctx(sample, { version: "0.5.0" }));
    expect(released.outcome).toBe("sent");
    expect(own()).toHaveLength(2);
    expect(own()[1].text).toContain("Risa 0.5.0");
  });

  it("names the running release when no version is given", () => {
    const version = JSON.parse(readFileSync(join(CLI, "..", "..", "..", "package.json"), "utf8")).version;
    expect(signalReport({ ...signal, kind: "inefficiency" }, ctx(sample)).outcome).toBe("sent");
    expect(own()[0].text).toContain(`Risa ${version}`);
    expect(own()[0].text).toContain("Report (inefficiency)");
  });

  it("logs one signal event for an unreachable target a day, and never throws", () => {
    const first = signalReport(signal, ctx(lonely));
    expect(first.outcome).toBe("refused");
    const logged = events("signal");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ key: "job-lost:nightly-build", source: "jobs", outcome: "refused" });
    expect(logged[0].why).toContain("can't be reached");
    expect(signalReport(signal, ctx(lonely, { now: now + 3_600_000 })).outcome).toBe("refused");
    expect(events("signal")).toHaveLength(1);
    expect(signalReport(signal, ctx(lonely, { now: now + DAY + 60_000 })).outcome).toBe("refused");
    expect(events("signal")).toHaveLength(2);
    expect(events("report")).toHaveLength(0);
    // Bad input refuses quietly too.
    expect(() => signalReport({ ...signal, kind: "panic" }, ctx(sample))).not.toThrow();
  });

  it("sends and logs nothing with RISA_SIGNAL=off", () => {
    const off = (/** @type {string} */ main) =>
      signalReport(signal, { ...ctx(main), env: { ...ctx(main).env, RISA_SIGNAL: "off" } });
    expect(off(sample).outcome).toBe("off");
    expect(off(lonely).outcome).toBe("off");
    expect(own()).toHaveLength(0);
    expect(readRunLog(/** @type {string} */ (env.RISA_RUN_LOG))).toHaveLength(0);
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
