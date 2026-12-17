// The inbox post: one JSON line into a session's messaging socket. Fictional sessions.
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { inboxLine, inboxText, postToInbox } from "./inbox-post.ts";

function listen(sock, onConn) {
  return new Promise((res) => {
    const server = createServer(onConn);
    server.listen(sock, () => res(server));
  });
}

describe("postToInbox", () => {
  it("delivers exactly one line, text intact", async () => {
    const sock = join(testTempDir("inbox-"), "s.sock");
    const got = [];
    const server = await listen(sock, (c) => {
      let buf = "";
      c.on("data", (d) => (buf += d));
      c.on("end", () => got.push(buf));
    });
    const text = 'line one\n"quoted" two\n\ttab';
    const r = await postToInbox(sock, text);
    await new Promise((res) => setTimeout(res, 50));
    server.close();
    expect(r).toEqual({ ok: true });
    expect(got).toHaveLength(1);
    expect(got[0].endsWith("\n")).toBe(true);
    expect(got[0].split("\n").filter(Boolean)).toHaveLength(1);
    expect(JSON.parse(got[0])).toEqual({ type: "user", message: { role: "user", content: text } });
    expect(got[0]).toBe(inboxLine(text));
  });

  it("reports ENOENT for a path with no socket", async () => {
    const r = await postToInbox(join(testTempDir("inbox-"), "none.sock"), "hi");
    expect(r).toEqual({ ok: false, reason: "ENOENT" });
  });

  it("times out on a server that never reads or closes", async () => {
    const sock = join(testTempDir("inbox-"), "s.sock");
    const conns = [];
    const server = await listen(sock, (c) => {
      c.pause();
      conns.push(c);
    });
    const big = "x".repeat(20_000_000);
    const t0 = Date.now();
    const r = await postToInbox(sock, big, { timeoutMs: 200 });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r).toEqual({ ok: false, reason: "timeout" });
    conns.forEach((c) => c.destroy());
    server.close();
  });
});

describe("inboxText", () => {
  it("names both messages' ids", () => {
    const from = { project: "sample", session: "planner", machine: "box" };
    const msgs = [
      { id: "m-aaa111", text: "first", sentAt: Date.now(), from },
      { id: "m-bbb222", text: "second", sentAt: Date.now(), from },
    ];
    const note = inboxText(msgs, {});
    expect(note).toContain("m-aaa111");
    expect(note).toContain("m-bbb222");
  });
});
