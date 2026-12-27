// Tidy's newer report supersedes the older (RISA-2112): tidy.ts supersededTidy through
// expireReports and movedPastWhy, and `ask --report --unless-same` over a temp asks folder.
// Fictional machines, topics and texts.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  KEPT_TOPIC,
  createAsk,
  dismissAsk,
  doneTopicsOf,
  endReport,
  getAsk,
  listAsks,
  movedPastWhy,
} from "./door.ts";
import { fromOrchestrator } from "../sessions/session-names.ts";
import { archiveAsks, expireReports } from "./tidy.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";

const HERE = new URL("..", import.meta.url).pathname;
const ROOT = join(HERE, "..");
const T = Date.parse("2026-03-10T12:00:00Z");
const HOUR = 3_600_000;

const asksDir = () => {
  const dir = join(testTempDir("asks-tidy-reports-"), ".asks");
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** A report filed HOURSAGO hours before T, its stored `machine` set when given. */
function report(
  dir,
  { topic = "tidy", session = "tidy", text = "Tidy asks: branch feat/x.", hoursAgo = 1, machine } = {},
) {
  const r = createAsk(dir, { kind: "report", topic, session, text, now: T - hoursAgo * HOUR });
  if (machine == null) return r;
  const file = join(dir, `${r.id}.json`);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), machine }));
  return getAsk(dir, r.id);
}

describe("a newer tidy report supersedes the older (supersededTidy)", () => {
  it("retires the older tidy-command reports per machine, unmarked as landed; nothing else", () => {
    const dir = asksDir();
    const old1 = report(dir, { hoursAgo: 3, machine: "deck-a" });
    const old2 = report(dir, { hoursAgo: 2, machine: "deck-a" });
    const newest = report(dir, { hoursAgo: 1, machine: "deck-a" });
    const otherBox = report(dir, { hoursAgo: 4, machine: "deck-b" });
    const agent = report(dir, { session: "cleanup", hoursAgo: 5, machine: "deck-a" });
    const agentLater = report(dir, { session: "cleanup", hoursAgo: 0, machine: "deck-a" });
    const otherTopic = report(dir, { topic: "plum", hoursAgo: 0, machine: "deck-a" });
    const question = createAsk(dir, {
      kind: "question",
      topic: "tidy",
      session: "tidy",
      text: "Remove branch feat/x?",
      options: ["yes", "no"],
      now: T - 6 * HOUR,
    });

    const asks = listAsks(dir, { owed: isLateCard });
    expect(movedPastWhy(old1, asks, { fromOrchestrator, now: T })).toBe("a later tidy report supersedes it");
    expect(movedPastWhy(newest, asks, { fromOrchestrator, now: T })).toBeNull();

    const expired = expireReports(dir, { fromOrchestrator, now: T });
    expect(expired.map((a) => a.id).sort()).toEqual([old1.id, old2.id].sort());
    for (const x of [old1, old2]) {
      const now = getAsk(dir, x.id);
      expect(now).toMatchObject({ doneAt: new Date(T).toISOString(), expired: true });
      expect(now.landed).toBeUndefined();
    }
    for (const x of [newest, otherBox, agent, agentLater, otherTopic, question])
      expect(getAsk(dir, x.id)).toEqual(x);
  });

  it("a lone tidy report stays until its days pass", () => {
    const dir = asksDir();
    const lone = report(dir, { hoursAgo: 1 });
    expect(expireReports(dir, { fromOrchestrator, now: T })).toEqual([]);
    expect(
      expireReports(dir, { fromOrchestrator, now: T + 3 * 24 * HOUR, days: 2 }).map((a) => a.id),
    ).toEqual([lone.id]);
  });
});

describe("a report on the standing sessions' topic", () => {
  it("expires by its age, never because a topic of that name is done", () => {
    const dir = asksDir();
    const { id } = report(dir, { topic: KEPT_TOPIC, session: "watch-oven" });
    expect(doneTopicsOf([{ topic: KEPT_TOPIC, state: "done" }], [{ topic: KEPT_TOPIC }]).size).toBe(0);
    const doneTopics = new Set([KEPT_TOPIC]);
    expect(expireReports(dir, { fromOrchestrator, now: T, doneTopics })).toEqual([]);
    const late = expireReports(dir, { fromOrchestrator, now: T + 3 * 24 * HOUR, doneTopics });
    expect(late.map((a) => a.id)).toEqual([id]);
  });

  it("is archived once ended or expired, never while it is only the user's dismissal", () => {
    const dir = asksDir();
    const file = () => report(dir, { topic: KEPT_TOPIC, session: "watch-oven", hoursAgo: 0 }).id;
    const [ended, dismissed] = [file(), file()];
    for (const id of [ended, dismissed]) dismissAsk(dir, id, { now: T });
    endReport(dir, ended, { now: T });
    const tidied = () => archiveAsks(dir, { owed: () => false, now: T + 9 * 24 * HOUR }).map((a) => a.id);
    expect(tidied()).toEqual([ended]);
    endReport(dir, dismissed, { now: T });
    expect(tidied()).toEqual([dismissed]);
    const asked = { kind: "question", topic: KEPT_TOPIC, text: "Stop it?", options: ["yes", "no"], now: T };
    const question = createAsk(dir, asked);
    dismissAsk(dir, question.id, { now: T });
    expect(tidied()).toEqual([question.id]);
  });
});

describe("ask --report --unless-same", () => {
  /** Run `ask` as the tidy command files it, on deck-a, with notifications stubbed. */
  function ask(dir, text) {
    const bin = join(dir, "..", "bin");
    mkdirSync(bin, { recursive: true });
    for (const tool of ["osascript", "notify-send"]) {
      writeFileSync(join(bin, tool), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, tool), 0o755);
    }
    const sessions = join(dir, "..", "sessions");
    mkdirSync(sessions, { recursive: true });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, RISA_ASKS_DIR: dir };
    for (const k of ["RISA_ASK_NOTIFY", "RISA_SESSION", "RISA_SESSION_NAME", "RISA_CLOCK_FILE"])
      delete env[k];
    Object.assign(env, { RISA_MACHINE_NAME: "deck-a", RISA_SESSIONS_DIR: sessions });
    const args = ["ask", "--topic", "tidy", "--session", "tidy", "--report", text, "--unless-same"];
    const r = runGroup(process.execPath, [join(HERE, "commands/ask-front.ts"), ...args], {
      cwd: ROOT,
      encoding: "utf8",
      env,
    });
    expect(r.status, String(r.stderr)).toBe(0);
    return String(r.stdout).split("\n")[0];
  }
  const TEXT = "Tidy asks: branch feat/x.";

  it("files nothing while this machine's open or user-dismissed report has the same text", () => {
    const dir = asksDir();
    const open = report(dir, { text: TEXT });
    expect(ask(dir, TEXT)).toBe(open.id);
    dismissAsk(dir, open.id);
    expect(ask(dir, TEXT)).toBe(open.id);
    expect(listAsks(dir, { all: true }).map((a) => a.id)).toEqual([open.id]);
  });

  it("files when the text differs, or only another machine's matches", () => {
    const dir = asksDir();
    const theirs = report(dir, { text: TEXT, machine: "deck-b" });
    const mine = ask(dir, TEXT);
    expect(mine).not.toBe(theirs.id);
    const changed = ask(dir, "Tidy asks: branch feat/y.");
    expect([theirs.id, mine]).not.toContain(changed);
    expect(listAsks(dir, { owed: isLateCard }).length).toBe(3);
  });
});
