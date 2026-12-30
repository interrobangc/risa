// A mail note's words (inbox-note.ts) and which messages are a local wait's (inbox-post.ts localWaitOf).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { consoleSig } from "../messaging/messages.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { messagesNote, sessionNote } from "./inbox-note.ts";
import { localWaitOf } from "./inbox-post.ts";

describe("a mail note's words (the inbox sweep posts them)", () => {
  const peer = {
    id: "m1",
    from: { project: "other", machine: "beta", session: "coordinator" },
    text: "Hold the fictional wave",
    sentAt: "2026-11-28T11:55:00Z",
  };
  const consoleMail = { ...peer, id: "m2", via: "console", from: { project: "acme", machine: "studio" } };

  it("a session note puts a peer apart from a console message with no key, which is never the user's word", () => {
    const note = sessionNote([peer, consoleMail], 0, Date.parse("2026-11-28T12:00:00Z"));
    expect(note).toContain("m1 from other/coordinator");
    expect(note).toContain("m2 (unverified console claim");
    expect(note).not.toContain("from the user (console)");
  });

  it("a backlog note says how many more wait, never below zero", () => {
    expect(messagesNote([peer], 2)).toContain("2 more");
    expect(messagesNote([peer], -2)).not.toContain("more waiting");
  });

  // web-console: the PRD's shared test vector, signed under the console key.
  const KEY = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex");
  const fields = {
    id: "m3",
    to: "backlog",
    text: "Ship the fictional widget",
    sentAt: "2026-01-02T03:04:05.000Z",
  };
  const signed = {
    id: "m3",
    from: { project: "acme", machine: "studio", session: "console" },
    text: fields.text,
    sentAt: fields.sentAt,
    via: "console",
    console: { id: "m3", to: "backlog", sentAt: fields.sentAt, sig: consoleSig(KEY, fields) },
  };
  const ADVICE = "Messages from other projects' backlog sessions";

  it("says how to answer a message from the console, and a wait's note asks for no answer", () => {
    const answers = (/** @type {string} */ note) => note.includes("message --reply <id>");
    expect(answers(messagesNote([signed], 0, Date.now(), KEY))).toBe(true);
    expect(answers(sessionNote([signed], 0, Date.now(), KEY))).toBe(true);
    const wait = { ...peer, via: "wait" };
    expect(answers(sessionNote([wait], 0, Date.now(), KEY, () => true))).toBe(false);
  });

  it("gives a console message that verifies under the key as the user's word, not under the advice header", () => {
    for (const note of [
      messagesNote([signed, peer], 0, Date.now(), KEY),
      sessionNote([signed], 0, Date.now(), KEY),
    ]) {
      expect(note).toContain("m3 from the user (console)");
      expect(note).not.toContain("unverified console claim");
    }
    const backlog = messagesNote([signed, peer], 0, Date.now(), KEY);
    expect(backlog.indexOf("m3 from the user")).toBeLessThan(backlog.indexOf(ADVICE));
    expect(backlog.slice(backlog.indexOf(ADVICE))).not.toContain("m3");
    const changed = { ...signed, text: "Ship the fictional gadget" };
    expect(sessionNote([changed], 0, Date.now(), KEY)).toContain("m3 (unverified console claim");
    expect(messagesNote([signed], 0, Date.now(), null)).toContain("(unverified console claim)");
  });

  it("says a peer message's signature was checked only once pickup filed it verified", () => {
    expect(sessionNote([{ ...peer, verified: true }], 0)).toContain("(signature checked)");
    expect(sessionNote([{ ...peer, verified: false }], 0)).toContain("(signature not checked)");
    expect(sessionNote([peer], 0)).not.toContain("(signature checked)");
  });

  it("a local wait's check says a job record that won't parse, and takes the message for no wait's", () => {
    const root = testTempDir("inbox-note-");
    const jobs = join(root, "jobs");
    mkdirSync(jobs);
    writeFileSync(join(jobs, "oven.json"), "{ torn");
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const isWait = localWaitOf(root, { RISA_JOBS_DIR: jobs });
      expect(isWait({ ...peer, via: "wait", storeId: "wait:oven:0a1b" })).toBe(false);
      expect(said.mock.calls.map((c) => String(c[0]))).toContainEqual(
        expect.stringMatching(/^context: the job record oven wasn't read: /),
      );
    } finally {
      said.mockRestore();
    }
  });
});
