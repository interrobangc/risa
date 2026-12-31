// A Codex session's companion: over the real driver on the fake app-server (codex-session-fixture.ts), killed at
// each step of a hand-over, and, once gone for good, reported by the session's hook; its rules on their own.
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLAIM_STALE_MS,
  ON_HUB,
  createMessage,
  listMessages,
  markDelivered,
  markShown,
  sessionMailbox,
  stampGen,
} from "../messaging/messages.ts";
import { adapterFor, refusalOf } from "../providers/door.ts";
import { standIn } from "../test-support/stand-in.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { MAIL_RETRY_MAX_MS, companion, mailRetryMs, recordGate } from "./codex-companion.ts";
import {
  NAME,
  STARTED,
  completed,
  endSessions,
  startSession,
  wait,
} from "../test-support/codex-session-fixture.ts";
import { reportGoneCompanion } from "./companion-gone.ts";
import { START_SLACK_MS } from "./liveness.ts";
import { readRecord } from "./record.ts";

const CASE = { timeout: scaledWait(60_000) };
const SECRET = "the orchestrator's private words";
const ENDS = [{ on: "turn/start", send: [completed("turn-1")] }];
const REFUSED = { error: { code: -32600, message: "refused" } };
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const shown = (/** @type {any} */ m) =>
  (m.shownTo ?? []).some((/** @type {any} */ w) => w.session === NAME && w.started === STARTED);

afterEach(endSessions);

describe("a Codex session's mail", CASE, () => {
  it("goes into the running turn, marked delivered and shown, once", async () => {
    const s = startSession();
    s.writeRecord();
    const { id } = s.mail(SECRET);
    await wait(() => shown(s.message(id)), "the message shown");
    expect(s.message(id).deliveredAt).toBeTruthy();
    await sleep(300);
    expect(s.texts("turn/steer")).toEqual([expect.stringContaining(SECRET)]);
    expect(s.sent("turn/start")).toHaveLength(1);
  });

  it.each([
    ["is ended", (/** @type {number} */ pid) => ({ pid, ended: true })],
    ["names another pid", (/** @type {number} */ pid) => ({ pid: pid + 1 })],
  ])(
    "is left alone once the record %s during a run, its last verdict mine (RISA-4261)",
    async (_, turned) => {
      const s = startSession({ slackMs: 1 });
      s.writeRecord();
      const first = s.mail(SECRET);
      // The hand-over read the record: its verdict, mine, is kept for the running thread's looks.
      await wait(() => shown(s.message(first.id)), "the first message shown");
      s.writeRecord(turned(s.pid));
      const { id } = s.mail("a later message");
      await sleep(500);
      expect(s.message(id).deliveredAt).toBeFalsy();
      expect(s.sent("turn/steer")).toHaveLength(1);
    },
  );

  it("starts a turn on an idle thread", async () => {
    const s = startSession({ cues: ENDS });
    await s.idle();
    s.cue([]);
    s.writeRecord();
    const { id } = s.mail(SECRET);
    await wait(() => shown(s.message(id)), "the message shown");
    await sleep(300);
    expect(s.texts("turn/start").slice(1)).toEqual([expect.stringContaining(SECRET)]);
    expect(s.sent("turn/steer")).toHaveLength(0);
  });

  it("is released when refused, logged once a run, and handed over again after the back-off", async () => {
    const s = startSession({ cues: [{ on: "turn/steer", ...REFUSED }] });
    s.writeRecord();
    const { id } = s.mail(SECRET);
    await wait(() => s.sent("turn/steer").length >= 3, "a third try");
    expect(s.logged("mail not handed over")).toHaveLength(1);
    // An unreadable record stops the looks: the message is left as the hook would find it.
    writeFileSync(join(s.sessions, `${NAME}.json`), "{");
    await wait(() => !s.message(id).deliveredAt, "the claim released");
    await sleep(300);
    expect(s.message(id).deliveredAt).toBeFalsy();
    expect(shown(s.message(id))).toBe(false);
    s.cue([]);
    s.writeRecord();
    await wait(() => shown(s.message(id)), "the message shown");
    expect(s.logged("mail handed over")).toMatchObject([{ messages: [id], after: expect.any(Number) }]);
  });

  it.each([
    ["names another pid", {}],
    ["is the ended one of another pid", { ended: "2026-12-16T01:00:00Z" }],
  ])("waits while the record %s in the start's slack, handed over once it names it", async (_, f) => {
    const s = startSession({ cues: ENDS, slackMs: scaledWait(START_SLACK_MS) });
    await s.idle();
    s.writeRecord({ pid: 999_999, ...f });
    s.mail(SECRET);
    await sleep(500);
    expect(s.sent("turn/start")).toHaveLength(1);
    expect(s.state().status).toBe("idle");
    s.writeRecord();
    await wait(() => s.sent("turn/start").length === 2, "the mail's turn");
    expect(s.texts("turn/start")[1]).toContain(SECRET);
  });

  it("claimed by a driver that was killed before it was shown is handed over by the next; one shown is not (RISA-6043)", async () => {
    const main = testTempDir("cm-");
    const box = sessionMailbox(main, NAME);
    const mail = (text) =>
      createMessage(box, {
        from: { project: "risa", machine: "fake-machine", session: "prd-fable" },
        to: "risa",
        text,
        session: NAME,
      });
    const [cut, read] = [mail(SECRET), mail("an older word")];
    const before = Date.now() - 60_000;
    const [claimed] = markDelivered(box, [cut.id], before);
    // Killed as it gave the message back: its lock on that stands for some looks yet.
    const lock = join(box, `.${cut.id}.shown-${stampGen(claimed)}`);
    writeFileSync(lock, "1\n");
    const stale = (Date.now() - CLAIM_STALE_MS) / 1000 + 6;
    utimesSync(lock, stale, stale);
    markShown(box, [read.id], { session: NAME, started: "2026-12-15T00:00:00Z" }, before);
    const s = startSession({ cues: ENDS, main });
    await s.idle();
    s.cue([]);
    s.writeRecord();
    await wait(() => shown(s.message(cut.id)), "the message shown");
    const given = [...s.texts("turn/start"), ...s.texts("turn/steer")];
    expect(given.filter((t) => t.includes(SECRET))).toHaveLength(1);
    expect(s.logged("mail left claimed given back")).toMatchObject([{ messages: [cut.id] }]);
  });

  it("stays for the next session when the record names another pid past the slack: this one ends", async () => {
    const s = startSession({ cues: ENDS, slackMs: 1 });
    await s.idle();
    s.writeRecord({ pid: 999_999 });
    const { id } = s.mail(SECRET);
    await wait(s.gone, "the driver's end");
    expect(s.sent("turn/start")).toHaveLength(1);
    expect(s.message(id).deliveredAt).toBeFalsy();
  });
});

it(
  "a companion's command from the last release, which names no program, still takes mail",
  CASE,
  async () => {
    const module = new URL("./codex-companion.ts", import.meta.url).pathname;
    const s = startSession({ companion: [process.execPath, module] });
    s.writeRecord();
    const { id } = s.mail(SECRET);
    await wait(() => shown(s.message(id)), "the message shown");
    expect(s.logged("companion died")).toEqual([]);
  },
);

describe("a companion killed in a hand-over", CASE, () => {
  // The real companion, which kills itself once: just before, or just after, it first says STEP.
  const DYING = `
import { existsSync, writeFileSync, writeSync } from "node:fs";
const [module, mark, step, when, ...args] = process.argv.slice(1);
const { main } = await import(module);
main(["--cli", "codex", ...args], (s) => {
  const die = s.say === step && !existsSync(mark);
  if (die) writeFileSync(mark, "");
  if (die && when === "before") process.kill(process.pid, "SIGKILL");
  writeSync(1, JSON.stringify(s) + "\\n");
  if (die) process.kill(process.pid, "SIGKILL");
});
`;
  it.each([
    ["before its claim, held by the driver", "hold", "after"],
    ["with its claim made, the text not handed over", "take", "before"],
    ["with the text handed over, its outcome unheard", "take", "after"],
    ["with the text taken and shown, not settled", "settled", "before"],
  ])("%s, loses and repeats nothing", async (_, step, when) => {
    const mark = join(testTempDir("cd-"), "died");
    const module = new URL("./codex-companion.ts", import.meta.url).href;
    const s = startSession({
      companion: [process.execPath, "--input-type=module", "-e", DYING, module, mark, step, when],
    });
    s.writeRecord();
    const { id } = s.mail(SECRET);
    await wait(() => s.logged("companion died").length === 1, "the companion's death");
    await wait(() => shown(s.message(id)), "the message shown");
    await sleep(300);
    expect(s.texts("turn/steer")).toEqual([expect.stringContaining(SECRET)]);
    expect(existsSync(mark)).toBe(true);
  });
});

describe("a Codex session's idle thread", CASE, () => {
  it("is woken when due, its record naming it", async () => {
    const s = startSession({ cues: ENDS, wakeMs: 200 });
    await s.idle();
    s.writeRecord();
    await wait(() => s.sent("turn/start").length === 2, "the carry-on turn");
    expect(s.texts("turn/start")[1]).toContain("Carry on");
  });

  it.each([
    ["ended", { ended: "2026-12-16T01:00:00Z" }],
    ["naming another pid", { pid: 999_999 }],
  ])("ends instead when due, its record %s", async (_, fields) => {
    const s = startSession({ cues: ENDS, wakeMs: 200, slackMs: 1 });
    s.writeRecord(fields);
    await wait(s.gone, "the driver's end");
    expect(s.sent("turn/start")).toHaveLength(1);
    expect(s.state().status).toBe("ended");
  });
});

describe("a sandbox denial", CASE, () => {
  it("is filed with risa report, once, naming the session and the line", async () => {
    const line = "fatal: Unable to create '/r/.git/worktrees/w/index.lock': Operation not permitted";
    const item = {
      type: "commandExecution",
      id: "c1",
      command: "git commit",
      status: "failed",
      aggregatedOutput: line,
    };
    const denied = { method: "item/completed", params: { threadId: "t", turnId: "turn-1", item } };
    const s = startSession({ cues: [{ on: "turn/start", send: [denied, denied] }] });
    await wait(() => s.logged("sandbox denial reported").length > 0, "the report");
    const args = readFileSync(s.risaCalls, "utf8").trim().split("\n");
    expect(args[0]).toBe("report");
    expect(args[1]).toContain(NAME);
    expect(args.join("\n")).toContain(line);
    expect(args.filter((a) => a === "report")).toHaveLength(1);
  });
});

describe("the companion told", () => {
  /** A companion with ENV, told its session's hello: what it said and logged. */
  const told = (/** @type {Record<string, string>} */ env) => {
    /** @type {any[]} */ const said = [];
    /** @type {string[]} */ const logged = [];
    const c = companion({ env, cli: "codex", say: (s) => said.push(s), log: (event) => logged.push(event) });
    c.hear({ tell: "hello", session: NAME, pid: 1, startedMs: 0, idle: false, due: false, texts: [] });
    return { c, said, logged };
  };

  it("a size with no sessions folder logs that once", async () => {
    const { c, logged } = told({});
    c.hear({ tell: "size", size: 900 });
    c.hear({ tell: "size", size: 901 });
    expect(logged).toEqual([expect.stringContaining("RISA_SESSIONS_DIR")]);
    await c.end();
  });

  it("a draft wakes the state tender", async () => {
    const home = testTempDir("ch-");
    mkdirSync(join(home, ".risa"));
    const { c } = told({ HOME: home });
    c.hear({ tell: "draft" });
    expect(existsSync(join(home, ".risa", "state-tender.wake"))).toBe(true);
    await c.end();
  });
});

describe("a companion gone for good", CASE, () => {
  it("is reported by the session's hook at a turn's end, tried again when that failed, and then no more", async () => {
    const dir = testTempDir("cg-");
    const sessions = join(dir, ".loops", ".sessions");
    mkdirSync(join(sessions, ".headless"), { recursive: true });
    const calls = join(dir, "calls");
    const down = join(dir, "down");
    // A stand-in `risa`, which can't reach the backlog while DOWN is there.
    writeFileSync(
      join(dir, "risa"),
      `#!/bin/sh\nif [ -e '${down}' ]; then echo "risa can't be reached" >&2; exit 1; fi\nprintf '%s\\n' "$1 $2" >> '${calls}'\n`,
      { mode: 0o755 },
    );
    const pid = /** @type {number} */ (standIn().pid);
    const file = (/** @type {string} */ ext) => join(sessions, ".headless", `${NAME}.codex.${ext}`);
    const files = { log: file("log"), specFile: file("spec.json"), state: file("state.json") };
    writeFileSync(files.specFile, JSON.stringify({ state: files.state }));
    writeFileSync(files.log, "");
    const driver = { pid, threadId: "t", turnId: null, status: "idle" };
    const record = { kind: "slice", cli: "codex", headless: true, pid, started: STARTED };
    writeFileSync(join(sessions, `${NAME}.json`), JSON.stringify(record));
    const look = (/** @type {string} */ event) =>
      reportGoneCompanion(event, /** @type {any} */ (readRecord(sessions, NAME)), {
        sessions,
        name: NAME,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      });
    const log = () => readFileSync(files.log, "utf8");
    writeFileSync(files.state, JSON.stringify(driver));
    expect(look("Stop")).toBe(false);
    writeFileSync(files.state, JSON.stringify({ ...driver, companion: "gone" }));
    expect(look("PostToolUse")).toBe(false);
    writeFileSync(down, "");
    expect(look("Stop")).toBe(true);
    // Not twice at once.
    expect(look("UserPromptSubmit")).toBe(false);
    await wait(() => /\bcompanion not reported\b/.test(log()), "the failure logged");
    expect(log()).toContain("can't be reached");
    rmSync(down);
    expect(look("Stop")).toBe(true);
    await wait(() => log().includes("gone companion reported"), "the report");
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([expect.stringContaining(NAME)]);
    expect(look("Stop")).toBe(false);
  });
});

describe("a claim a companion before this one left", CASE, () => {
  it("is released once the mailbox can be read, though the first look at it failed", async () => {
    const main = testTempDir("cr-");
    const box = sessionMailbox(main, NAME);
    const { id } = createMessage(box, {
      from: { project: "risa", machine: "fake-machine", session: "prd-fable" },
      to: "risa",
      text: SECRET,
      session: NAME,
    });
    const at = Date.now();
    markDelivered(box, [id], at);
    // A marker that can't be read: every read of the mailbox throws.
    const marker = join(main, ".loops", ".messages", ON_HUB);
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, "{");
    /** @type {any[]} */ const said = [];
    /** @type {string[]} */ const logged = [];
    const c = companion({
      cli: "codex",
      env: { RISA_SESSIONS_DIR: join(main, ".loops", ".sessions") },
      say: (s) => said.push(s),
      log: (event) => logged.push(event),
      pollMs: 20,
    });
    const text = { id: "t1", note: { ids: [id], at, who: null }, state: /** @type {const} */ ("held") };
    c.hear({
      tell: "hello",
      session: NAME,
      pid: 1,
      startedMs: Date.now(),
      idle: false,
      due: false,
      texts: [text],
    });
    await wait(() => logged.some((l) => /\bmail claim\b/.test(l)), "the failed look");
    rmSync(marker);
    await wait(() => said.some((s) => s.say === "settled"), "the claim settled");
    expect(listMessages(box)[0].deliveredAt).toBeFalsy();
    await c.end();
  });

  it("is handed over once it can be given back, its lock left by the companion killed at that (RISA-6043)", async () => {
    const main = testTempDir("cm-");
    const box = sessionMailbox(main, NAME);
    const { id } = createMessage(box, {
      from: { project: "risa", machine: "fake-machine", session: "prd-fable" },
      to: "risa",
      text: SECRET,
      session: NAME,
    });
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, `${NAME}.json`), JSON.stringify({ pid: 1, started: STARTED }));
    const startedMs = Date.now() - 1_000;
    const at = Date.now();
    const [claimed] = markDelivered(box, [id], at);
    writeFileSync(join(box, `.${id}.shown-${stampGen(claimed)}`), "1\n");
    /** @type {any[]} */ const said = [];
    /** @type {string[]} */ const logged = [];
    const c = companion({
      cli: "codex",
      env: { RISA_SESSIONS_DIR: join(main, ".loops", ".sessions") },
      say: (s) => said.push(s),
      log: (event) => logged.push(event),
      pollMs: 20,
    });
    const text = { id: "t1", note: { ids: [id], at, who: null }, state: /** @type {const} */ ("held") };
    c.hear({ tell: "hello", session: NAME, pid: 1, startedMs, idle: false, due: false, texts: [text] });
    await wait(() => said.some((s) => s.say === "settled"), "the claim settled");
    await sleep(100);
    // Its driver's own note is done with, and nothing is handed over while the lock stands.
    expect(said.filter((s) => s.say === "take")).toEqual([]);
    const stale = (Date.now() - CLAIM_STALE_MS) / 1000 - 1;
    utimesSync(join(box, `.${id}.shown-${stampGen(claimed)}`), stale, stale);
    const taken = () => said.filter((s) => s.say === "take");
    await wait(() => taken().length > 0, "the message handed over");
    c.hear({ tell: "taken", id: taken()[0].id, via: "start" });
    await wait(() => shown(listMessages(box)[0]), "the message shown");
    await sleep(100);
    expect(taken()).toMatchObject([{ text: expect.stringContaining(SECRET) }]);
    await c.end();
  });
});

describe("mailRetryMs", () => {
  it("doubles from the poll up to its cap", () => {
    expect([0, 1, 2, 3].map((n) => mailRetryMs(n, 50))).toEqual([0, 50, 100, 200]);
    expect(mailRetryMs(40, 5_000)).toBe(MAIL_RETRY_MAX_MS);
  });
});

describe("recordGate", () => {
  /** A gate over a record that says RECORD.says, counting its reads, on a clock the test moves. */
  const gated = () => {
    const record = { says: { mine: null }, reads: 0, now: 0 };
    const gate = recordGate(
      () => (record.reads++, record.says),
      (says) => says !== "unsure",
      60_000,
      () => record.now,
    );
    return { record, gate };
  };
  it("reads the record at most once over the looks that may not hand mail over", () => {
    const { record, gate } = gated();
    for (let i = 0; i < 20; i++, record.now += 50) expect(gate(false)).toEqual({ mine: null });
    expect(record.reads).toBe(1);
  });
  it("sees a session ended during a run on the first look that may hand mail over or wake", () => {
    const { record, gate } = gated();
    gate(false);
    record.says = { end: "over" };
    record.now += 50;
    expect(gate(false)).toEqual({ mine: null });
    record.now += 50;
    expect(gate(true)).toEqual({ end: "over" });
  });
});

describe("a turn's word on the login (RISA-4289)", () => {
  it("is noted for Codex's own account: a refusal opens it, a good turn since ends it", () => {
    const root = testTempDir("cl-");
    const env = {
      HOME: join(root, "home"),
      RISA_ACCOUNT_STATE: join(root, "account.json"),
      RISA_LOGIN_CHECK: "",
      RISA_SESSIONS_DIR: join(root, ".sessions"),
    };
    const c = companion({ cli: "codex", env, say: () => {}, log: () => {}, pollMs: 60_000 });
    const hello = { session: NAME, pid: 1, startedMs: 1, idle: false, due: false, texts: [] };
    c.hear({ tell: "hello", ...hello });
    const open = () => refusalOf(env, adapterFor("codex").account.key(env))?.error ?? null;
    c.hear({ tell: "login", refused: true, at: 1000 });
    expect(open()).toBe("authentication_failed");
    // Told again at a restart, it is the good turn that counts.
    c.hear({ tell: "login", refused: false, at: 2000 });
    c.hear({ tell: "login", refused: true, at: 1000 });
    expect(open()).toBeNull();
    return c.end();
  });
});
