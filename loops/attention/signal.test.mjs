// The signal reporter (signal.ts): signalTag, signalKey, foldLabel, rescueDue and parseSignal, pure;
// then signalReport with stand-in ports, a send that records and a run log in a list. Through the real
// ports it is loops/commands/signal.test.mjs's.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MessageError } from "../messaging/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { reportHash } from "./report.ts";
import { foldLabel, parseSignal, rescueDue, signalKey, signalReport, signalTag } from "./signal.ts";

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

describe("parseSignal", () => {
  it("reads a source, a key, what and the two flags, and nothing else", () => {
    expect(parseSignal(["jobs", "job-lost:x", "a job was lost"])).toEqual({
      source: "jobs",
      key: "job-lost:x",
      what: "a job was lost",
      kind: "fault",
      evidence: null,
    });
    expect(parseSignal(["a", "b", "c", "--kind", "inefficiency", "--evidence", "j7"])).toMatchObject({
      kind: "inefficiency",
      evidence: "j7",
    });
    for (const bad of [["jobs"], ["a", "b", " "], ["a", "b", "c", "--loud"], ["a", "b", "c", "--kind"]])
      expect(parseSignal(bad), bad.join(" ")).toBeNull();
  });
});

describe("signalReport", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const signal = {
    source: "jobs",
    key: "job-lost:nightly-build",
    what: "a job was lost",
    evidence: "job j7 lost at 03:00",
  };
  /** @type {string} */ let main;
  /** @type {any[]} */ let sent;
  /** @type {Record<string, any>[]} */ let log;
  /** @type {Error | null} */ let down;
  const ports = {
    send: (/** @type {any} */ m) => {
      if (down) throw down;
      sent.push(m);
      return `queued to ${m.project}`;
    },
    log: {
      read: () => log,
      append: (
        /** @type {string} */ _file,
        /** @type {string} */ kind,
        /** @type {Record<string, unknown>} */ fields,
        /** @type {{ now: Date }} */ at,
      ) => log.push({ time: at.now.toISOString(), kind, ...fields }),
    },
  };
  const events = (/** @type {string} */ kind) => log.filter((e) => e.kind === kind);
  /** SIGNAL reported from the sample checkout, EXTRA over its options, SET over its environment. */
  const tell = (extra = {}, set = {}, given = signal) =>
    signalReport(given, {
      ports,
      env: {
        RISA_CONFIG: join(main, "risa.json"),
        RISA_MACHINE_NAME: "mac-a",
        RISA_RUN_LOG: join(main, "run-log.jsonl"),
        ...set,
      },
      cwd: main,
      now,
      ...extra,
    });

  beforeAll(() => {
    main = realpathSync(tempDir("signal-test-"));
    mkdirSync(join(main, ".git"));
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name: "sample" }));
  });
  afterAll(() => removeTemp(main));
  beforeEach(() => {
    [sent, log, down] = [[], [], null];
  });
  const from = (extra = {}) => tell({ version: "0.4.0", ...extra });

  it("delivers one tagged report from signal-<source> naming the version, once a release", () => {
    expect(from()).toEqual({ outcome: "sent", lines: ["queued to sample"] });
    const tag = "[signal job-lost:nightly-build]";
    expect(sent).toMatchObject([{ project: "sample", session: "signal-jobs", main }]);
    expect(sent[0].text.split("\n")).toEqual([
      "Report (fault) from signal-jobs in sample",
      `What: a job was lost ${tag}`,
      `Evidence: job j7 lost at 03:00; ${tag}; Risa 0.4.0`,
      "Workaround: none",
    ]);
    expect(events("report")).toHaveLength(1);
    expect(from().outcome).toBe("duplicate");
    expect(sent).toHaveLength(1);
    expect(from({ version: "0.5.0" }).outcome).toBe("sent");
    expect(sent).toHaveLength(2);
  });

  it("logs one signal event a day for a target out of reach", () => {
    down = new MessageError("no inbox store");
    expect(from()).toEqual({ outcome: "refused", lines: [] });
    expect(events("signal")).toMatchObject([
      { key: "job-lost:nightly-build", source: "jobs", outcome: "refused" },
    ]);
    expect(events("signal")[0].why).toContain("sample can't be reached: no inbox store");
    from({ now: now + 3_600_000 });
    expect(events("signal")).toHaveLength(1);
    from({ now: now + DAY + 60_000 });
    expect(events("signal")).toHaveLength(2);
    expect(events("report")).toEqual([]);
  });

  it("never fails its caller: any error is logged, a log that fails too is let go", () => {
    down = new TypeError("the send broke");
    expect(from()).toEqual({ outcome: "error", lines: [] });
    expect(events("signal")).toMatchObject([{ outcome: "error", why: "the send broke" }]);
    const read = () => {
      throw new Error("the log broke");
    };
    expect(from({ ports: { ...ports, log: { ...ports.log, read } } }).outcome).toBe("error");
    expect(tell({}, {}, { ...signal, kind: "panic" }).outcome).toBe("refused");
  });

  it("sends and logs nothing with RISA_SIGNAL=off", () => {
    expect(tell({}, { RISA_SIGNAL: "off" })).toEqual({ outcome: "off", lines: [] });
    expect([sent, log]).toEqual([[], []]);
  });
});
