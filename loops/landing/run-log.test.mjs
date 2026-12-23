// The run log's writer (run-log.ts) and its shell side (run_log in lib.sh):
// events append, --once keeps one per key, and a write that fails is silent and
// leaves the caller's exit alone. Everything lives in a temp dir.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  appendEvent,
  lastAttempt,
  makeEvent,
  noRotation,
  parseFields,
  readRunLog,
  rotateOutcomes,
  topicOfBranch,
} from "./run-log.ts";
import "../test-support/config-fixture.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

let root;
const lines = (file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

beforeEach(() => {
  root = realpathSync(tempDir("run-log-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("appendEvent", () => {
  it("appends events, time and kind first, the topic from the branch", () => {
    const log = join(root, "deep", "run-log.jsonl");
    const now = new Date("2026-03-01T10:00:00Z");
    expect(
      appendEvent(log, "slice-start", { name: "garden-2", branch: "slice/garden/2", slice: 2 }, { now }),
    ).toBe(true);
    expect(appendEvent(log, "land-end", { branch: "prd/garden", exit: 0, landed: true }, { now })).toBe(true);
    const [a, b] = lines(log);
    expect(Object.keys(a).slice(0, 3)).toEqual(["time", "kind", "topic"]);
    expect(a).toEqual({
      time: "2026-03-01T10:00:00.000Z",
      kind: "slice-start",
      topic: "garden",
      name: "garden-2",
      branch: "slice/garden/2",
      slice: 2,
    });
    expect(b).toMatchObject({ kind: "land-end", topic: "garden", exit: 0, landed: true });
  });

  it("--once skips an event already in the log with the same key", () => {
    const log = join(root, "run-log.jsonl");
    const verdict = { pr: 7, head: "abc123", answer: "review", state: "clean" };
    expect(appendEvent(log, "codex", verdict, { once: ["pr", "head", "answer"] })).toBe(true);
    expect(appendEvent(log, "codex", verdict, { once: ["pr", "head", "answer"] })).toBe(false);
    expect(
      appendEvent(log, "codex", { ...verdict, head: "def456" }, { once: ["pr", "head", "answer"] }),
    ).toBe(true);
    expect(lines(log).map((e) => e.head)).toEqual(["abc123", "def456"]);
  });

  it("returns false, never throws, when it can't write", () => {
    writeFileSync(join(root, "a-file"), "x");
    expect(appendEvent(join(root, "a-file", "run-log.jsonl"), "browser", { check: "x" })).toBe(false);
    expect(appendEvent("", "browser")).toBe(false);
  });

  it("reads fields and topics", () => {
    expect(parseFields(["a=b", "n:=3", "ok:=true", "s:=not json", "bad", "e="])).toEqual({
      a: "b",
      n: 3,
      ok: true,
      s: "not json",
      e: "",
    });
    expect(topicOfBranch("hotfix/tidy-up")).toBe("tidy-up");
    expect(topicOfBranch("dev")).toBe("");
    expect(makeEvent("x", { topic: "given", branch: "prd/other" }).topic).toBe("given");
  });

  it("names rotate's outcomes, failed and refused being no rotation (RISA-1168)", () => {
    expect(rotateOutcomes).toEqual(["opened", "failed", "closed", "replan", "refused"]);
    expect(rotateOutcomes.filter((o) => noRotation.has(o))).toEqual(["failed", "refused"]);
  });
});

describe("a log an older release wrote", () => {
  // v0.43.1's own writer, on fictional values: a line of each kind the header names.
  const OLD = [
    '{"time":"2026-03-01T10:00:00.000Z","kind":"slice-start","topic":"garden","name":"garden-2","branch":"slice/garden/2","slice":2,"base":"0a1b2c3"}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"slice-end","topic":"garden","name":"garden-2","branch":"slice/garden/2","merged":true}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"land-start","topic":"garden","branch":"prd/garden","path":"pr"}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"land-end","topic":"garden","branch":"prd/garden","path":"pr","exit":1,"landed":false,"seconds":312,"reruns":0,"step":"push","cause":"ci","why":"land: CI is red on 0a1b2c3"}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"land-end","topic":"garden","branch":"prd/garden","path":"pr","exit":0,"landed":true,"seconds":640,"reruns":1,"step":"end"}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"land-check","topic":"garden","branch":"prd/garden","tip":"0a1b2c3","attempt":2,"check":"ci","result":"passed","start":"2026-03-01T09:59:00.000Z","seconds":41}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"land-static","topic":"garden","branch":"prd/garden","tip":"0a1b2c3","base":"9f8e7d6","cmd":"pnpm static"}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"land-fixed","topic":"garden","branch":"prd/garden","ids":["s12.2"]}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"rescue","topic":"","command":"land-resume","evidence":"land --resume prd/garden"}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"browser","topic":"","check":"garden-list","result":"pass","seconds":12,"retried":false,"worktree":"garden-2","mode":"suite"}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"codex","topic":"garden","branch":"prd/garden","pr":7,"head":"0a1b2c3","state":"clean","findings":0,"carried":false}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"rotate","topic":"garden","name":"prd-garden","outcome":"opened","midWave":true}',
    '{"time":"2026-03-01T10:00:00.000Z","kind":"ci-verdict","topic":"garden","branch":"prd/garden","sha":"0a1b2c3","tier":"unit","verdict":"green","reran":false}',
  ];

  it("is read whole, a torn line skipped, and today's writer gives each event the same keys and values", () => {
    const log = join(root, "old.jsonl");
    writeFileSync(log, `${OLD.join("\n")}\n{"time":"2026-03-0\n`);
    const events = readRunLog(log);
    expect(events.map((e) => e.kind)).toEqual([
      ...["slice-start", "slice-end", "land-start", "land-end", "land-end", "land-check", "land-static"],
      ...["land-fixed", "rescue", "browser", "codex", "rotate", "ci-verdict"],
    ]);
    const again = join(root, "again.jsonl");
    for (const { time, kind, topic, ...fields } of events)
      appendEvent(again, kind, fields.branch ? fields : { topic, ...fields }, { now: new Date(time) });
    expect(readFileSync(again, "utf8").trim().split("\n")).toEqual(OLD);
  });
});

describe("a branch's last attempt", () => {
  const end = (/** @type {string} */ time, more = {}) => ({
    time: `2026-12-01T${time}:00.000Z`,
    kind: "land-end",
    branch: "prd/garden",
    landed: false,
    ...more,
  });
  const refused = end("10:00", { exit: 1, step: "gate", cause: "ci", why: "CI is red" });
  const landed = end("11:00", { exit: 0, landed: true, step: "report" });

  it("is a refusal with its step, cause and why, or a landing with neither cause nor why", () => {
    const other = end("12:00", { branch: "prd/orchard", cause: "drift" });
    const start = { ...end("12:30"), kind: "land-start" };
    expect(lastAttempt([refused, other, start], "prd/garden")).toEqual({
      landed: false,
      step: "gate",
      cause: "ci",
      why: "CI is red",
    });
    expect(lastAttempt([refused, landed], "prd/garden")).toEqual({
      landed: true,
      step: "report",
      cause: null,
      why: null,
    });
    expect(lastAttempt([end("09:00", { step: "" })], "prd/garden")?.step).toBeNull();
  });

  it("is null with no attempt, and with the newest older than asked for", () => {
    expect(lastAttempt([refused], "prd/orchard")).toBeNull();
    expect(lastAttempt([refused], "prd/garden", "2026-12-01T10:00:01.000Z")).toBeNull();
    expect(lastAttempt([refused], "prd/garden", refused.time)?.cause).toBe("ci");
  });
});

describe("the command", () => {
  const append = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) =>
    runGroup(
      process.execPath,
      [
        join(import.meta.dirname, "run-log.ts"),
        "append",
        ...args,
        "land-start",
        "branch=prd/garden",
        "path=pr",
      ],
      { env: { ...process.env, RISA_RUN_LOG: "", ...env } },
    );
  const untimed = (/** @type {string} */ file) => lines(file).map(({ time: _, ...e }) => e);

  it("writes the same line with the folder as with the file, which --log names over RISA_RUN_LOG", () => {
    const [byFile, other] = [join(root, "by-file.jsonl"), join(root, "other.jsonl")];
    append(["--log", byFile], { RISA_RUN_LOG: other });
    append(["--loops", root], { RISA_SESSIONS_DIR: join(root, "inbox", ".sessions") });
    append(["--loops", root], { RISA_RUN_LOG: other });
    const event = { kind: "land-start", topic: "garden", branch: "prd/garden", path: "pr" };
    for (const file of [byFile, join(root, ".run-log.jsonl"), other]) expect(untimed(file)).toEqual([event]);
  });
});

describe("run_log in lib.sh", () => {
  let repo;
  beforeEach(() => {
    repo = join(root, "repo");
    mkdirSync(join(repo, "loops"), { recursive: true });
    copyLoops(repo, {
      roots: ["loops/config/config.ts", "loops/landing/run-log.ts"],
      extra: ["shared/lib.sh"],
    });
    execFileSync("git", ["init", "-q", repo]);
  });
  const sh = (script, env = {}) =>
    spawnSync("bash", ["-c", `set -euo pipefail; source loops/shared/lib.sh; ${script}`], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, RISA_RUN_LOG: "", ...env },
    });

  it("appends to the main checkout's .loops/.run-log.jsonl by default", () => {
    const r = sh(`run_log browser check=sign-in result=pass seconds:=12 branch=slice/garden/1`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout + r.stderr).toBe("");
    expect(lines(join(repo, ".loops/.run-log.jsonl"))).toEqual([
      expect.objectContaining({
        kind: "browser",
        topic: "garden",
        check: "sign-in",
        result: "pass",
        seconds: 12,
      }),
    ]);
  });

  it("RISA_RUN_LOG moves it, and --once passes through", () => {
    const log = join(root, "elsewhere.jsonl");
    const r = sh(`run_log --once pr,head codex pr:=3 head=aa; run_log --once pr,head codex pr:=3 head=aa`, {
      RISA_RUN_LOG: log,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(lines(log)).toHaveLength(1);
  });

  it("a failed write leaves the caller's exit unchanged and prints nothing", () => {
    writeFileSync(join(root, "a-file"), "x");
    const bad = { RISA_RUN_LOG: join(root, "a-file", "run-log.jsonl") };
    let r = sh(`run_log land-end exit:=0; echo after; exit 7`, bad);
    expect(r.status).toBe(7);
    expect(r.stdout).toBe("after\n");
    expect(r.stderr).toBe("");
    r = sh(`run_log land-end exit:=0; echo after`, bad);
    expect(r.status).toBe(0);
    // No writer at all (a script copied without it): still silent, still going.
    rmSync(join(repo, "loops/landing/run-log.ts"));
    r = sh(`run_log land-end exit:=0; exit 3`);
    expect(r.status).toBe(3);
    expect(r.stdout + r.stderr).toBe("");
  });
});
