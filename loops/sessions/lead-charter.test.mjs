// A lead's charter saved and told (lead-charter.ts), and a lead closed on the user's word (lead-close.ts), on a
// migrated hub and a real private store; the messages are caught at the send. Fictional areas.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HARBOUR, leadProject, leadRow } from "../test-support/lead-fixture.ts";
import { closeLead, leadNotes, leadOf, markChartered, putLead } from "./area-leads.ts";
import { HEADINGS, charterProblem, saveCharter } from "./lead-charter.ts";
import { closeByWord, comesBack, signedOff } from "./lead-close.ts";
import { listLeads } from "./lead-request.ts";
import { RequestError } from "./request-error.ts";
import { dayOf } from "./research.ts";

vi.mock("../store/tick-hub.ts", async (/** @type {() => Promise<any>} */ real) =>
  (await import("../test-support/held-calls.ts")).heldCalls(await real()),
);

const TEXT = HEADINGS.map((h) => `## ${h}\n\nThe tide tables: ${h.toLowerCase()}.`).join("\n\n");
const YES = "yes, that is it";
/** @type {Awaited<ReturnType<typeof leadProject>>} */ let made;
/** @type {any[]} */ let sent = [];
/** Whose messages fail. */
let failing = "";
/** What happens as a message is sent. */
let meanwhile = () => {};

/** The hub's part in it: a message sent again under its id is the same one. */
const send = (/** @type {any} */ m) => {
  if (m.to === failing) throw new Error("no room in the outbox");
  meanwhile();
  if (!m.storeId || !sent.some((s) => s.storeId === m.storeId)) sent.push(m);
  return `sent to ${m.to}`;
};
const row = () => leadOf(HARBOUR, "tides", { env: made.env });
// No wait between the tries of a refused push.
const as = (/** @type {string} */ session) => ({
  ...made.env,
  RISA_SESSION_NAME: session,
  RISA_INBOX_STORE_BACKOFF_MS: "0",
});
/** The lead's charter TEXT saved; BY another session, or in a project whose backlog chat is CHAT's. */
const charter = (
  text = TEXT,
  { by = "lead-tides", words = YES, chat = /** @type {string | null} */ (null), now = Date.now() } = {},
) => {
  const file = join(made.root, "charter.md");
  writeFileSync(file, text);
  const given = { main: made.main, env: as(by), send: () => send, chat: () => chat, now };
  return saveCharter(["--from", file, "--okayed", words], given);
};
const close = (/** @type {string} */ by, /** @type {string[]} */ ...args) =>
  closeByWord(["lead-tides", ...args], { main: made.main, env: as(by), send: () => send });
/** @returns {string[]} */
const reached = () => sent.map((m) => `${m.project}: ${m.to}`);

beforeAll(async () => {
  made = await leadProject();
  const dir = String(made.env.RISA_SESSIONS_DIR);
  for (const [name, role] of [
    ["lead-tides", "lead"],
    ["researcher-gulls", "researcher"],
    ["backlog", ""],
  ])
    writeFileSync(
      join(dir, `${name}.json`),
      JSON.stringify({ kind: "backlog", ...(role ? { role, leadRequest: "r1" } : {}) }),
    );
});
afterAll(() => made.remove());
beforeEach(() => {
  sent = [];
  failing = "";
  meanwhile = () => {};
  closeLead(HARBOUR, "tides", { env: made.env });
  putLead(leadRow(HARBOUR, "tides"), { env: made.env });
});

describe("a charter", () => {
  it("has the four headings, each once with text under it, and is short enough to send whole", () => {
    expect(charterProblem(TEXT)).toBeNull();
    for (const h of HEADINGS) {
      expect(charterProblem(TEXT.replace(`## ${h}`, "## Other"))).toContain(h);
      expect(charterProblem(`${TEXT}\n\n## ${h}\n\nAgain.`)).toContain(h);
      expect(charterProblem(TEXT.replace(`The tide tables: ${h.toLowerCase()}.`, "### Later"))).toContain(h);
    }
    expect(charterProblem(`${TEXT}\n${"The long tide. ".repeat(100)}`)).toContain("shorten");
  });

  it("lacking a heading saves and sends nothing", async () => {
    await expect(charter("## Owns\n\nThe tides.")).rejects.toThrow(RequestError);
    expect(sent).toEqual([]);
    expect(row()?.charteredAt).toBeNull();
    expect(() => made.note(leadNotes(HARBOUR, "tides").charter)).toThrow();
  });

  it("is kept with the user's words, dated on the row, and told to both; a correction too", async () => {
    await charter();
    expect(made.note(leadNotes(HARBOUR, "tides").charter)).toContain(YES);
    expect(row()?.charteredAt).toBeTruthy();
    expect(reached()).toEqual([`${HARBOUR}: coordinator`, `${HARBOUR}: backlog`]);
    for (const { text, session } of sent) {
      expect(session).toBe("lead-tides");
      expect(text).toContain(TEXT);
      expect(text).toContain(YES);
    }
    const changed = TEXT.replace("The tide tables", "The tide tables and the locks");
    await charter(changed);
    expect(made.note(leadNotes(HARBOUR, "tides").charter)).toContain("and the locks");
    expect(sent).toHaveLength(4);
    // Back to the first text: news again.
    await charter();
    expect(sent).toHaveLength(6);
  });

  it("said again reaches only who was left out", async () => {
    failing = "backlog";
    await expect(charter()).rejects.toThrow(/backlog/);
    expect(row()?.charteredAt).toBeTruthy();
    failing = "";
    await charter();
    await charter();
    expect(reached()).toEqual([`${HARBOUR}: coordinator`, `${HARBOUR}: backlog`]);
  });

  it("in a project that shares the main backlog chat reaches that chat, and its own coordinator once", async () => {
    await charter(TEXT, { chat: "bay" });
    expect(reached()).toEqual([`${HARBOUR}: coordinator`, "bay: backlog"]);
  });

  it("cut off before its note is said in the list, and the same command writes it as it was okayed", async () => {
    const day = Date.parse("2027-01-15T12:00:00Z");
    // No other case's text: a note that has it already is a charter saved.
    const text = TEXT.replace("The tide tables", "The tide tables and the buoys");
    // The store takes no push, so the save ends between the row's mark and the note.
    const hook = join(made.root, "store.git", "hooks", "pre-receive");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    try {
      await expect(charter(text, { now: day })).rejects.toThrow(/nothing was written/);
    } finally {
      rmSync(hook);
    }
    const cut = row();
    expect(cut).toMatchObject({ revision: 1, charterWords: YES, charteredAt: new Date(day).toISOString() });
    expect(sent).toEqual([]);
    const listed = () => listLeads({ main: made.main, env: made.env });
    expect(listed()).toContain("cut off");

    await charter(text, { words: "yes, once more", now: day + 48 * 3600_000 });
    const { revision, charterHash, charterWords, charteredAt } = /** @type {any} */ (cut);
    expect(row()).toMatchObject({ revision, charterHash, charterWords, charteredAt });
    const note = made.note(leadNotes(HARBOUR, "tides").charter);
    expect(note).toContain(YES);
    expect(note).toContain(dayOf(new Date(day)));
    expect(note).not.toContain("once more");
    expect(listed()).not.toContain("cut off");
  });

  it("saved but told to one alone is said in the list, and the same command tells the other with the first words", async () => {
    failing = "backlog";
    await expect(charter()).rejects.toThrow(/backlog/);
    const listed = () => listLeads({ main: made.main, env: made.env });
    expect(listed()).toMatch(/backlog session has not been told/);
    failing = "";
    // From another machine the send's id is another: the row alone says who has it.
    sent = [];
    await charter(TEXT, { words: "yes, as before" });
    expect(reached()).toEqual([`${HARBOUR}: backlog`]);
    expect(sent[0].text).toContain(YES);
    expect(listed()).not.toContain("told");
  });

  it("changed again while it is told is told no further", async () => {
    meanwhile = () => {
      meanwhile = () => {};
      const words = { hash: "newer", words: "that instead" };
      markChartered(/** @type {any} */ (row()), words, Date.now(), { env: made.env });
    };
    await expect(charter()).rejects.toThrow(/meanwhile/);
    expect(reached()).toEqual([`${HARBOUR}: coordinator`]);
    expect(row()?.told).toEqual([]);
  });

  it("is no earlier lead's to save once another of the area is open", async () => {
    closeLead(HARBOUR, "tides", { env: made.env });
    putLead(leadRow(HARBOUR, "tides", { request: "r2" }), { env: made.env });
    await expect(charter()).rejects.toThrow(RequestError);
    expect([sent, row()?.charteredAt]).toEqual([[], null]);
  });

  describe("of two projects' leads of the same name, each known by its launch", () => {
    const COVE = "cove";
    /** The checkout and records of each project's lead-tides. @type {Record<string, { main: string, env: any }>} */
    let of = {};

    beforeAll(() => {
      const cove = join(made.root, COVE);
      const sessions = join(cove, ".loops", ".sessions");
      mkdirSync(sessions, { recursive: true });
      const config = join(cove, "risa.json");
      const own = JSON.parse(readFileSync(String(made.env.RISA_CONFIG), "utf8"));
      writeFileSync(
        config,
        JSON.stringify({ ...own, name: COVE, inbox: { ...own.inbox, file: `${COVE}.md` } }),
      );
      const machine = join(made.root, "machine.json");
      writeFileSync(machine, JSON.stringify({ repos: [{ path: made.main }, { path: cove }] }));
      const both = { ...made.env, RISA_MACHINE_CONFIG: machine };
      of = {
        [HARBOUR]: { main: made.main, env: both },
        [COVE]: { main: cove, env: { ...both, RISA_CONFIG: config, RISA_SESSIONS_DIR: sessions } },
      };
      for (const [project, { env }] of Object.entries(of)) {
        const own = { kind: "backlog", role: "lead", leadRequest: "r1" };
        const launched = { headless: true, launchId: `launch-${project}`, pid: process.pid };
        writeFileSync(
          join(env.RISA_SESSIONS_DIR, "lead-tides.json"),
          JSON.stringify({ ...own, ...launched }),
        );
      }
    });
    beforeEach(() => {
      closeLead(COVE, "tides", { env: made.env });
      putLead(leadRow(COVE, "tides"), { env: made.env });
    });
    afterAll(() => void closeLead(COVE, "tides", { env: made.env }));

    /** The lead launched in PROJECT saving a charter with its command run in WHERE's checkout. */
    const saved = (/** @type {string} */ project, /** @type {string} */ where) => {
      const file = join(made.root, "charter.md");
      writeFileSync(file, TEXT);
      const { main, env } = /** @type {any} */ (of[where]);
      const launch = { RISA_SESSION_NAME: "lead-tides", RISA_SESSION_ID: `launch-${project}` };
      const given = { main, env: { ...env, ...launch }, send: () => send, chat: () => null };
      return saveCharter(["--from", file, "--okayed", YES], given);
    };
    const charteredAt = (/** @type {string} */ project) =>
      leadOf(project, "tides", { env: made.env })?.charteredAt;

    it.each([
      [HARBOUR, COVE],
      [COVE, HARBOUR],
    ])("the one of %s can't save the charter of %s's", async (project, other) => {
      await expect(saved(project, other)).rejects.toThrow(/in its own project, not lead-tides/);
      expect([sent, charteredAt(project), charteredAt(other)]).toEqual([[], null, null]);
    });

    it.each([
      [HARBOUR, COVE],
      [COVE, HARBOUR],
    ])("the one of %s saves its own, %s's left as it was", async (project, other) => {
      await saved(project, project);
      expect(charteredAt(project)).toBeTruthy();
      expect(charteredAt(other)).toBeNull();
      expect(reached()).toEqual([`${project}: coordinator`, `${project}: backlog`]);
    });
  });

  it("is only an open lead's to save", async () => {
    await expect(charter(TEXT, { by: "researcher-gulls" })).rejects.toThrow(RequestError);
    closeLead(HARBOUR, "tides", { env: made.env });
    await expect(charter()).rejects.toThrow(RequestError);
    expect(sent).toEqual([]);
  });
});

describe("a lead closed", () => {
  it("on the user's words has its row removed and is told, the words in its record", async () => {
    await close("backlog", "--by", "the tides are done");
    expect(row()).toBeNull();
    expect(reached()).toEqual([`${HARBOUR}: lead-tides`]);
    expect(made.note(leadNotes(HARBOUR, "tides").record)).toContain("the tides are done");
    await expect(close("backlog", "--by", "again")).rejects.toThrow(/no open lead/);
  });

  it("needs the user's words from a session, and is no other session's to do", async () => {
    await expect(close("backlog")).rejects.toThrow(RequestError);
    await expect(close("researcher-gulls", "--by", "they said so")).rejects.toThrow(RequestError);
    expect(row()).not.toBeNull();
    expect(sent).toEqual([]);
  });

  it("stays open when it can't be told", async () => {
    failing = "lead-tides";
    await expect(close("coordinator", "--by", "the tides are done")).rejects.toThrow(/outbox/);
    expect(row()).not.toBeNull();
  });

  it("signing off closes the one its request opened, never a later lead of the area, nor with no hub", () => {
    expect(signedOff("lead-tides", "r0", made.env)).toBe(false);
    expect(row()).not.toBeNull();
    expect(() => signedOff("lead-tides", null, made.env)).toThrow(/session close/);
    expect(row()).not.toBeNull();
    expect(() => signedOff("lead-tides", "r1", { ...made.env, RISA_HUB_URL: "" })).toThrow(/hub/);
    expect(signedOff("lead-tides", "r1", made.env)).toBe(true);
    expect([row(), signedOff("lead-tides", null, made.env)]).toEqual([null, false]);
  });

  it("is said to come back after a plain end only while it is open", () => {
    expect(comesBack("lead-tides", made.env)).toContain("session close lead-tides");
    expect(comesBack("researcher-gulls", made.env)).toBeNull();
    closeLead(HARBOUR, "tides", { env: made.env });
    expect(comesBack("lead-tides", made.env)).toBeNull();
  });
});
