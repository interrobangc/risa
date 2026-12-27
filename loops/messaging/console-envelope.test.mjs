// The version 2 envelope: what the signature covers, and the shapes refused.
import { describe, expect, it } from "vitest";
import { parseEnvelope, verifyConsoleEnvelope } from "./console-envelope.ts";
import { KEY, envelope } from "./console-fixture.ts";

describe("the console's version 2 envelope", () => {
  it("is the user's word as signed, a claim with no key here, and bad once any signed part changes", () => {
    const e = envelope();
    expect(verifyConsoleEnvelope(e, KEY)).toBe("user");
    expect(verifyConsoleEnvelope(e, null)).toBe("claim");
    const later = new Date(Date.parse(e.sentAt) + 1).toISOString();
    for (const over of [
      { project: "mill" },
      { text: "is the oven off?" },
      { sentAt: later },
      { to: "baker" },
      { id: "other" },
      { path: "mailbox" },
      { version: 3 },
      { sig: "0".repeat(64) },
      { sig: "" },
    ])
      expect(verifyConsoleEnvelope({ ...e, ...over }, KEY), JSON.stringify(over)).toBe("bad");
    expect(verifyConsoleEnvelope(e, Buffer.from("cd".repeat(32), "hex"))).toBe("bad");
  });

  it("refuses what the hub couldn't keep as it was signed", () => {
    const e = envelope();
    expect(parseEnvelope({ ...e, extra: 1 })).toEqual(e);
    for (const over of [
      { version: 1 },
      { path: "mailbox" },
      { project: "" },
      { to: "../scout" },
      { text: " " },
      { text: "a\u0000b" },
      { sentAt: "2026-12-26T09:00:00Z" },
      { sentAt: "soon" },
      { id: "two words" },
      { sig: "zz" },
    ])
      expect(() => parseEnvelope({ ...e, ...over }), JSON.stringify(over)).toThrow(/^not sent/);
    expect(() => parseEnvelope(null)).toThrow(/^not sent/);
  });
});
