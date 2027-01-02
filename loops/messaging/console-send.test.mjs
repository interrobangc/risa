// A console's signed send (console-send.ts) over facts handed in: to each kind of session, wherever it
// runs, and each refusal.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { consoleTo, parseConsole } from "./console-send.ts";
import {
  MAX_TEXT,
  MessageError,
  backlogMailbox,
  listMessages,
  mailboxDir,
  sessionMailbox,
  writeMarker,
} from "./messages.ts";
import { naming, never, sender } from "./send-fixture.ts";

const MESSAGE = {
  id: "c1",
  to: "tender",
  text: "Is it proofed?",
  sentAt: "2026-12-01T09:00:00Z",
  sig: "ab".repeat(32),
};
const rawOf = (/** @type {object} */ given) => JSON.stringify({ ...MESSAGE, ...given });

/** A console's sends into a checkout, over what GIVEN says of the world. */
function checkout(/** @type {Partial<import("./console-send.ts").ConsoleFacts>} */ given = {}, how = "up") {
  const s = sender(/** @type {Parameters<typeof sender>[0]} */ (how));
  const main = join(s.dir, "bakery");
  /** @type {import("./console-send.ts").ConsoleFacts} */
  const facts = {
    ...naming,
    main,
    self: () => ({ project: "bakery", machine: "alpha" }),
    record: () => undefined,
    claimed: never("a claim"),
    reader: never("the reader"),
    leadRequest: () => undefined,
    ...given,
  };
  return { ...s, main, to: (/** @type {string} */ to) => consoleTo(rawOf({ to }), s.opts, facts) };
}
const records =
  (/** @type {string} */ name, live = false, topic = "rye") =>
  (/** @type {string} */ asked) =>
    asked === name ? { topic, live } : undefined;

describe("parseConsole", () => {
  it.each([
    ["not JSON", "{"],
    ["no object", "[]"],
    ["no id", rawOf({ id: "" })],
    ["an id too long", rawOf({ id: "c".repeat(201) })],
    ["no session's name", rawOf({ to: "two words" })],
    ["no text", rawOf({ text: " " })],
    ["a text too long", rawOf({ text: "x".repeat(MAX_TEXT + 1) })],
    ["a time that isn't one", rawOf({ sentAt: "today" })],
    ["a signature that isn't one", rawOf({ sig: "ab" })],
  ])("refuses %s", (_what, raw) => {
    expect(() => parseConsole(raw)).toThrow(MessageError);
  });

  it("gives the signed fields alone", () => {
    expect(parseConsole(rawOf({ more: 1 }))).toEqual(MESSAGE);
  });
});

describe("a console's message to the backlog or the coordinator", () => {
  it.each([
    ["this machine leads", { reader: () => ({ lead: "alpha" }) }],
    ["nobody leads", { reader: () => ({ lead: null }) }],
    ["that session is live here, another machine leading", { reader: never("the reader"), live: true }],
  ])("is filed here when %s, once", (_when, { reader, live = false }) => {
    const c = checkout({
      reader,
      record: () => (live ? { topic: null, live } : undefined),
    });
    expect(c.to("backlog")).toContain("filed console message c1 as m1");
    expect(c.to("backlog")).toContain("nothing filed");
    c.to("coordinator");
    expect(listMessages(backlogMailbox(c.main))).toMatchObject([{ via: "console", console: { id: "c1" } }]);
    expect(listMessages(mailboxDir(c.main))).toHaveLength(1);
    expect(c.sent()).toEqual([]);
  });

  it("is sent over the hub when another machine leads and it isn't live here, the same row each time", () => {
    const c = checkout({ reader: () => ({ lead: "beta" }) });
    for (let i = 0; i < 2; i++) expect(c.to("coordinator")).toContain("(lead: beta)");
    const [first, again] = c.sent();
    expect(first).toMatchObject({
      to: "bakery",
      session: "coordinator",
      via: "console",
      console: { ...MESSAGE, to: "coordinator" },
    });
    expect(again.id).toBe(first.id);
    expect(listMessages(mailboxDir(c.main))).toEqual([]);
  });

  it("is sent over the hub when another machine has that session's seat (lead-handover)", () => {
    const c = checkout({ reader: () => ({ holder: "beta" }) });
    c.to("coordinator");
    expect(c.sent()).toMatchObject([{ to: "bakery", session: "coordinator" }]);
    expect(listMessages(mailboxDir(c.main))).toEqual([]);
  });

  it("waits in the outbox, never filed here, while who leads can't be told (RISA-5447)", () => {
    for (const to of ["backlog", "coordinator"]) {
      const c = checkout({ reader: () => ({ lead: null, unread: "the hub is away" }) }, "down");
      expect(c.to(to)).toContain("lead: not known: the hub is away");
      expect(c.waiting()).toMatchObject([{ session: to, console: { id: "c1" } }]);
      for (const box of [backlogMailbox(c.main), mailboxDir(c.main)]) expect(listMessages(box)).toEqual([]);
    }
  });
});

describe("a console's message to an area's lead (RISA-5970)", () => {
  /** A checkout with file mailboxes, a session up here under the lead's name: a closed lead's, for all the send can tell. */
  const up = (/** @type {() => string | null} */ leadRequest) =>
    checkout({ record: records("lead-tides", true), leadRequest });

  it("goes over the hub to the open one, by name, never into the mailbox of who is up here", () => {
    const c = up(() => "r2");
    for (let i = 0; i < 2; i++) c.to("lead-tides");
    const [first, again] = c.sent();
    expect(first).toMatchObject({ session: "lead-tides", lead: "r2", via: "console", console: { id: "c1" } });
    expect([again.id, first.keep]).toEqual([first.id, undefined]);
    expect(listMessages(sessionMailbox(c.main, "lead-tides", {}))).toEqual([]);
  });

  it("sent again while it waits in the outbox stays the first lead's, another being open by then", () => {
    let open = "r1";
    const c = up(() => open);
    c.state.how = "down";
    c.to("lead-tides");
    open = "r2";
    c.to("lead-tides");
    expect(c.waiting()).toMatchObject([{ session: "lead-tides", lead: "r1" }]);
  });

  it("is refused for a closed one, and while the leads can't be read", () => {
    const [closed, unread] = [up(() => null), up(never("the leads"))];
    expect(() => closed.to("lead-tides")).toThrow(/no open lead/);
    expect(() => unread.to("lead-tides")).toThrow(/can't be read/);
    for (const c of [closed, unread]) {
      expect(c.sent()).toEqual([]);
      expect(listMessages(sessionMailbox(c.main, "lead-tides", {}))).toEqual([]);
    }
  });
});

describe("a console's message to a session", () => {
  it("live here is filed in its mailbox", () => {
    const c = checkout({ record: records("prd-rye", true) });
    c.to("prd-rye");
    expect(listMessages(sessionMailbox(c.main, "prd-rye", {}))).toMatchObject([{ session: "prd-rye" }]);
  });

  it("live here, the mailboxes on the hub, is a row there, or waits for a hub that is down", () => {
    const c = checkout({ record: records("prd-rye", true) });
    writeMarker(mailboxDir(c.main), { project: "bakery", machine: "alpha" });
    expect(c.to("prd-rye")).toContain("sent console message c1 to the hub");
    c.state.how = "down";
    expect(c.to("prd-rye")).toContain("queued console message c1");
  });

  it("ended here is refused, unless another machine runs its topic, where it is queued", () => {
    const claimed = (/** @type {string} */ topic) => topic === "rye";
    expect(() => checkout({ record: records("prd-rye"), claimed: () => false }).to("prd-rye")).toThrow(
      /has ended/,
    );
    const c = checkout({ record: records("prd-rye"), claimed });
    const line = c.to("prd-rye");
    expect(line).toContain("for whichever machine runs it: ");
    expect(line).not.toMatch(/\((?:home|lead|holder)\b/);
    expect(c.sent()).toMatchObject([{ to: "bakery", session: "prd-rye", via: "console" }]);
  });

  it("with no record here is queued when its topic runs elsewhere or it has none, else refused", () => {
    const c = checkout({ claimed: (topic) => topic === "rye" });
    c.to("plan-rye");
    c.to("hotfix-crumbs");
    expect(c.sent().map((m) => m.session)).toEqual(["plan-rye", "hotfix-crumbs"]);
    expect(() => c.to("plan-oats")).toThrow(/no other machine runs oats/);
  });

  it("that is a live orchestrator's own slice is refused, naming the orchestrator", () => {
    expect(() => checkout({ record: records("prd-rye", true) }).to("slice-rye-2")).toThrow(
      /send it to prd-rye/,
    );
  });
});
