// A session's start reading (start-reading.ts, RISA-4703): which reads each role gets, in what
// order, what a failed or an overlong one prints, and who is refused; then the command itself.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";
import { MAX_BYTES, chatNotes, readsOf, sessionStart, startReading } from "./start-reading.ts";

const RISA = new URL("../../bin/risa", import.meta.url).pathname;

/** The commands a session of KIND reads, in order. */
const commands = (/** @type {string} */ session, /** @type {string} */ kind, extra = {}) => {
  const got = readsOf({ session, record: { kind }, prefs: true, ...extra });
  if ("refused" in got) throw new Error(got.refused);
  return got.reads.map((words) => words.join(" "));
};
const refusal = (/** @type {string | null} */ session, /** @type {object | null} */ record) => {
  const got = readsOf({ session, record, prefs: true });
  return "refused" in got ? got.refused : "";
};

describe("readsOf", () => {
  it("each role's reads, in order", () => {
    expect(commands("coordinator", "coordinator")).toEqual([
      "coordinator --notes",
      "away",
      "messages",
      "job list --mine",
      "status --short",
      "backlog prd list --pending",
      "backlog prefs show",
    ]);
    const backlog = [
      "away",
      "asks --short",
      "job list --mine",
      "backlog prefs show",
      "prompt backlog --guide",
    ];
    expect(commands("backlog-trim", "backlog")).toEqual(backlog);
    expect(commands("backlog", "backlog")).toEqual([
      ...backlog.slice(0, 2),
      "asks --relay",
      ...backlog.slice(2),
    ]);
    expect(commands("hotfix-trim", "hotfix")).toEqual([
      "away",
      "messages",
      "job list --mine",
      "doc hotfix",
      "backlog prefs show",
    ]);
    expect(commands("plan-rows", "plan", { items: ["T-1", "T-2"] })).toEqual([
      "away",
      "messages",
      "job list --mine",
      "backlog prd show rows",
      "doc planner --start",
      "backlog prefs show",
      "backlog show T-1",
      "backlog show T-2",
    ]);
  });

  it("a backlog chat others share reads its notes where there are any, and names the projects' own", () => {
    const listed =
      "backlog-notes\t2026-12-01\tThe chat\nbacklog-notes-mill\t2026-12-02\tMill\nbacklog-notes-gone\t\t\nbacklog-notes-oven-works\t\t\nrye\t\t\n";
    const notes = chatNotes(listed, ["mill", "well", "Oven_Works"]);
    expect(notes).toEqual(["backlog-notes", "backlog-notes-mill", "backlog-notes-oven-works"]);
    for (const session of ["backlog", "backlog-trim"])
      expect(commands(session, "backlog", { notes })).toContain("research show backlog-notes");
    const closing = (/** @type {string[]} */ some) =>
      /** @type {any} */ (
        readsOf({ session: "backlog", record: { kind: "backlog" }, prefs: true, notes: some })
      ).closing;
    expect(closing(notes)).toContain("backlog-notes-mill");
    expect(closing(["backlog-notes"])).toBeUndefined();
    expect(commands("backlog", "backlog").join()).not.toContain("research");
  });

  it("a project with no preferences gets no read of them", () => {
    expect(commands("hotfix-trim", "hotfix", { prefs: false })).not.toContain("backlog prefs show");
  });

  it("a task, an orchestrator and a shell with no session are refused with what to run", () => {
    expect(refusal("backlog-tidy", { kind: "backlog", role: "task" })).toMatch(/a task.*brief/);
    expect(refusal("prd-rows", { kind: "prd" })).toContain("orchestrator start");
    expect(refusal(null, null)).toContain("no session's");
    expect(refusal("tender", { kind: "tender" })).toContain("tender");
  });
});

describe("startReading", () => {
  /** @type {Map<string, string>} */
  const files = new Map();
  const spill = (/** @type {string} */ name, /** @type {string} */ text) => {
    files.set(name, text);
    return name;
  };
  /** Reads A, B and C, answered by SAID. */
  const read = (/** @type {Record<string, { out: string, failed?: string }>} */ said) =>
    startReading(
      Object.keys(said).map((k) => [k]),
      async ([k]) => ({ failed: null, ...said[String(k)] }),
      spill,
    );

  it("a failed read prints its error in its place, and the others still print", async () => {
    const { text, failed } = await read({
      a: { out: "first" },
      b: { out: "", failed: "exit 1: no hub" },
      c: { out: "third" },
    });
    expect(failed).toBe(true);
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("no hub"));
    expect(text.indexOf("no hub")).toBeLessThan(text.indexOf("third"));
  });

  it("over the limit the longest goes whole to a file its place names, and the rest stay", async () => {
    const long = "é".repeat(MAX_BYTES / 2);
    const { text, failed } = await read({ a: { out: "first" }, b: { out: long }, c: { out: "third" } });
    expect(failed).toBe(false);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_BYTES);
    const [name, body] = [...files][0] ?? ["", ""];
    expect(text).toContain(`read it in ${name}`);
    expect(body).toBe(`${long}\n`);
    expect(text).toContain("first");
    expect(text).toContain("third");
  });
});

it("a backlog chat starts on its other reads where the projects that share it can't be read", async () => {
  const main = testTempDir("session-start-");
  runShort("git", ["init", "-q", main]);
  const sessions = join(main, "sessions");
  mkdirSync(sessions);
  writeFileSync(join(sessions, "backlog.json"), JSON.stringify({ kind: "backlog", pid: process.pid }));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const env = { ...process.env, RISA_SESSION_NAME: "backlog", RISA_SESSIONS_DIR: sessions };
  const down = () => Promise.reject(new Error("no digests"));
  const ran = async (/** @type {string[]} */ words) => ({ out: words.join(" "), failed: null });
  expect(await sessionStart(down, env, main, ran)).toBe(1);
  const said = log.mock.calls.join("\n");
  expect(said).toMatch(/^FAILED: .*no digests/m);
  expect(said).toMatch(/^== .* asks --short$/m);
});

it("the command reads for the session its shell belongs to", async () => {
  const main = testTempDir("session-start-");
  runShort("git", ["init", "-q", main]);
  writeFileSync(join(main, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
  mkdirSync(join(main, "handbook/roles"), { recursive: true });
  writeFileSync(join(main, "handbook/roles/hotfix.md"), "# Hotfix\n");
  writeFileSync(join(main, "handbook/taste.md"), "Short answers first.\n");
  const { url, drop } = await freshHub(join(main, "hub"));
  onTestFinished(drop);
  const sessions = join(main, ".loops/.sessions");
  mkdirSync(sessions, { recursive: true });
  const started = new Date().toISOString();
  writeFileSync(
    join(sessions, "hotfix-trim.json"),
    JSON.stringify({ pid: process.pid, kind: "hotfix", started }),
  );
  const start = (/** @type {string} */ name) =>
    runGroup(RISA, ["session", "start"], {
      cwd: main,
      encoding: "utf8",
      env: {
        ...process.env,
        ...{
          HOME: join(main, "home"),
          RISA_CONFIG: join(main, "risa.json"),
          RISA_SESSION_NAME: name,
          RISA_SESSION: "",
        },
        ...{ RISA_SESSIONS_DIR: sessions, RISA_ASKS_DIR: "", RISA_JOBS_DIR: "", RISA_REQUESTS_DIR: "" },
        ...{ RISA_HUB_URL: url, RISA_MACHINE_CONFIG: join(main, "machine.json"), RISA_MACHINE_NAME: "alpha" },
      },
    });
  const hotfix = start("hotfix-trim");
  expect(hotfix.status, `${hotfix.stderr}${hotfix.stdout}`).toBe(0);
  expect(String(hotfix.stdout)).toMatch(
    /== \S+ messages\n[^]*== \S+ job list --mine\n[^]*== \S+ doc hotfix\n/,
  );
  expect(String(hotfix.stdout)).toContain("Short answers first.");
  const none = start("");
  expect(none.status).toBe(2);
  expect(String(none.stderr)).toContain("no session's");
});
