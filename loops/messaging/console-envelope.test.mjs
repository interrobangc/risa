// The envelope, version 2 and 3: what the signature covers, and the shapes refused.
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseEnvelope, verifyConsoleEnvelope } from "./console-envelope.ts";
import { KEY, envelope, pictured, png } from "./console-fixture.ts";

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
      { pictures: [{ type: /** @type {const} */ ("image/png"), sha256: "0".repeat(64) }] },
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

it("signs version 2 as its first senders do", () => {
  const e = envelope();
  const parts = [2, "courier", e.project, e.id, e.to, e.text, e.sentAt];
  expect(e.sig).toBe(createHmac("sha256", KEY).update(JSON.stringify(parts)).digest("hex"));
});

describe("the envelope of a message with pictures, version 3", () => {
  const files = [png("a loaf"), png("a bun")];

  it("is signed over each picture's type and hash, in their order", () => {
    const { e } = pictured(files);
    expect(verifyConsoleEnvelope(e, KEY)).toBe("user");
    const [loaf, bun] = e.pictures ?? [];
    const jpeg = /** @type {const} */ ("image/jpeg");
    for (const pictures of [[{ ...loaf, type: jpeg }, bun], [bun, loaf], [loaf], []])
      expect(verifyConsoleEnvelope({ ...e, pictures }, KEY), JSON.stringify(pictures)).toBe("bad");
    // The bytes risa-console signs.
    const parts = [3, "courier", e.project, e.id, e.to, e.text, e.sentAt];
    const listed = [loaf, bun].map((p) => ["image/png", p.sha256]);
    const sig = createHmac("sha256", KEY)
      .update(JSON.stringify([...parts, listed]))
      .digest("hex");
    expect(e.sig).toBe(sig);
  });

  it("takes 1 to 4 pictures of a known type, and no text beside them; version 2 takes none", () => {
    const { e } = pictured(files, { text: "" });
    expect(parseEnvelope({ ...e, extra: 1 })).toEqual(e);
    const [loaf] = e.pictures ?? [];
    for (const over of [
      { pictures: undefined },
      { pictures: [] },
      { pictures: Array(5).fill(loaf) },
      { pictures: [{ ...loaf, type: "image/tiff" }] },
      { pictures: [{ ...loaf, type: "toString" }] },
      { pictures: [{ ...loaf, sha256: "ab" }] },
      { pictures: [null] },
      { version: 2, text: "look" },
    ])
      expect(() => parseEnvelope({ ...e, ...over }), JSON.stringify(over)).toThrow(/^not sent/);
  });
});
