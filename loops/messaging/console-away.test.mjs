// A console's request to turn away mode on or off (console-away.ts): which are taken, and why each other isn't. The
// key is the fictional one of console-fixture.ts.
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { awaySig, readAwayRequest } from "./console-away.ts";
import { KEY, envelope } from "./console-fixture.ts";
import { MessageError, consoleSig } from "./messages.ts";

const T0 = Date.parse("2026-12-31T22:00:00.000Z");
const at = (/** @type {number} */ ms) => new Date(T0 + ms).toISOString();
/** A request to turn it on, made at T0 and signed under KEY; OVER changes what is sent, not what was signed. */
const tap = (over = {}) => {
  const request = { on: true, sentAt: at(0) };
  return JSON.stringify({ ...request, sig: awaySig(KEY, request), ...over });
};
const read = (/** @type {string} */ raw, { key = /** @type {any} */ (KEY), now = T0 + 1000 } = {}) =>
  readAwayRequest(raw, key, now);

describe("the console's request", () => {
  it("is taken with its signature, up to 5 minutes after it was made", () => {
    expect(read(tap())).toEqual({ on: true, sentAt: at(0) });
    expect(read(tap(), { now: T0 })).toEqual({ on: true, sentAt: at(0) });
    expect(read(tap(), { now: T0 + 5 * 60_000 })).toEqual({ on: true, sentAt: at(0) });
  });

  it("is signed over the bytes risa-console signs", () => {
    const sig = createHmac("sha256", KEY)
      .update(`["away",1,false,"${at(0)}"]`)
      .digest("hex");
    expect(awaySig(KEY, { on: false, sentAt: at(0) })).toBe(sig);
  });

  const other = Buffer.from("cd".repeat(32), "hex");
  const message = { id: "away", to: "backlog", text: "on", sentAt: at(0) };
  /** @type {[string, string, Parameters<typeof read>[1], RegExp][]} */
  const refusals = [
    ["a wrong signature", tap({ sig: "0".repeat(64) }), {}, /signature/],
    ["a signature of no such form", tap({ sig: "é".repeat(64) }), {}, /signature/],
    ["another key's", tap(), { key: other }, /signature/],
    ["a message's signature", tap({ sig: consoleSig(KEY, message) }), {}, /signature/],
    ["a phone message's", tap({ sig: envelope({ sentAt: at(0) }).sig }), {}, /signature/],
    ["on changed after signing", tap({ on: false }), {}, /signature/],
    ["its time changed after signing", tap({ sentAt: at(500) }), {}, /signature/],
    ["no key on this machine", tap(), { key: null }, /no console key/],
    ["one too old", tap(), { now: T0 + 5 * 60_000 + 1 }, /5 minutes old/],
    ["one ahead by a second", tap(), { now: T0 - 1000 }, /ahead/],
    ["no JSON", "on", {}, /JSON/],
    ["no object", "null", {}, /object/],
    ["on as text", tap({ on: "true" }), {}, /object/],
    ["no signature", tap({ sig: undefined }), {}, /object/],
    ["a time of another form", tap({ sentAt: "2026-12-31T22:00:00Z" }), {}, /sentAt/],
    ["a time that is none", tap({ sentAt: "soon" }), {}, /sentAt/],
  ];
  it.each(refusals)("is refused with %s, saying so in one line", (_what, raw, how, why) => {
    let said = /** @type {any} */ (null);
    try {
      read(raw, how);
    } catch (e) {
      said = e;
    }
    expect(said).toBeInstanceOf(MessageError);
    expect(said.message).toMatch(why);
    expect(said.message).not.toContain("\n");
  });
});
