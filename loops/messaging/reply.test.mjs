// The sender's side of the mail (reply.ts) over a caller, its messages and the facts of a send handed
// in: a reply in each box, to each kind of message, and cut off at each point; the sent list.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { MessageError, RISA_SENDER, createMessage, listMessages, sessionMailbox } from "./messages.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { messageId, reply, sentList, threadLines, unpickedNote } from "./reply.ts";
import { NOBODY, ROUTES, factsOf, sender } from "./send-fixture.ts";

const from = { project: "mill", machine: "beta", session: "prd-rye" };

/** A send's facts where the session that wrote is live. */
const UP = factsOf({ address: () => ({ ...NOBODY, live: new Set([from.session]) }) });

/** A caller with a project mailbox and an own folder, and what it answers with. */
function caller(/** @type {Parameters<typeof sender>[0]} */ how = "up") {
  const s = sender(how);
  const dir = join(s.dir, "project");
  const folder = sessionMailbox(s.dir, "tender", {});
  return {
    ...s,
    who: { dir, folder },
    /** A message in the project's mailbox, or in FOLDER's. */
    given: (/** @type {object} */ m = {}, box = dir) =>
      /** @type {{ id: string }} */ (createMessage(box, { from, to: "bakery", text: "How is it?", ...m })).id,
    answer: (/** @type {object} */ args, who = { dir, folder: /** @type {string | null} */ (folder) }) =>
      reply({ id: "m1", text: "Proofed", session: "tender", ...s.opts, ...args }, who, UP),
    open: (box = dir) => listMessages(box).map((m) => m.id),
  };
}

describe("messageId", () => {
  it("takes the bare number a listing prints", () => {
    expect([messageId("7"), messageId(7), messageId("m7"), messageId("alpha-1-aa")]).toEqual([
      "m7",
      "m7",
      "m7",
      "alpha-1-aa",
    ]);
  });
});

describe("a reply", () => {
  it("goes to the sender's session, linked by its id for the message, which is done", async () => {
    const c = caller();
    c.given({ storeId: "beta-1-aa" });
    const line = await c.answer({});
    expect(line).toMatch(/^sent to mill .*; m1 done$/);
    expect(c.sent()).toMatchObject([
      { to: "mill", session: "prd-rye", inReplyTo: "beta-1-aa", text: "Proofed" },
    ]);
    expect(c.open()).toEqual([]);
  });

  it("to a lead closed since it wrote is refused and its message kept (RISA-1427)", async () => {
    for (const project of ["mill", "faraway"]) {
      const c = caller();
      const id = c.given({ from: { ...from, project, session: "lead-tides" } });
      const answer = (/** @type {boolean} */ closed) =>
        reply(
          { id, text: "Proofed", session: "tender", ...c.opts },
          { dir: c.who.dir, folder: null },
          factsOf({
            leadRequest: (_project, name, at) => (at && name === "lead-tides" && !closed ? "r1" : null),
          }),
        );
      await expect(answer(true)).rejects.toThrow(/no open lead/);
      expect([c.sent(), c.open()]).toEqual([[], [id]]);
      await answer(false);
      expect(c.sent()).toMatchObject([{ session: "lead-tides", lead: "r1" }]);
    }
  });

  it("to a session of this machine that goes by a new name is refused and its message kept, one of another's sent (RISA-5749)", async () => {
    const c = caller();
    const facts = factsOf({ renamed: () => "researcher-rye" });
    for (const machine of ["beta", ROUTES.machine])
      c.given({ from: { ...from, machine, session: "backlog-rye" } });
    const answer = (/** @type {string} */ id) =>
      reply({ id, text: "Proofed", session: "tender", ...c.opts }, { dir: c.who.dir, folder: null }, facts);
    await answer("m1");
    await expect(answer("m2")).rejects.toThrow(/--to researcher-rye/);
    expect(c.sent().map((m) => m.session)).toEqual(["backlog-rye"]);
    expect(c.open()).toEqual(["m2"]);
  });

  it("to a session that isn't live is sent, and says so; one up on another machine is no news (RISA-6328)", async () => {
    const c = caller();
    for (const _ of [1, 2]) c.given();
    const answer = (/** @type {string} */ id, /** @type {boolean} */ away) =>
      reply(
        { id, text: "Proofed", session: "tender", ...c.opts },
        c.who,
        factsOf({ address: () => ({ ...NOBODY, elsewhere: () => away }) }),
      );
    expect(await answer("m1", false)).toMatch(
      /; m1 done\nno session prd-rye is live here: nothing reads this/,
    );
    expect(await answer("m2", true)).toMatch(/; m2 done$/);
    c.given();
    // With the fixture's facts, asking who is live fails: sent all the same.
    const unread = await reply({ id: "m3", text: "Proofed", ...c.opts }, c.who, factsOf());
    expect(unread).toMatch(/; m3 done\nwhether prd-rye is live can't be read/);
    expect(c.sent()).toHaveLength(3);
  });

  it("to a peer with no usable session name goes to its project's mailbox", async () => {
    const c = caller();
    for (const session of [null, "two words", "console"]) c.given({ from: { ...from, session } });
    for (const id of ["m1", "m2", "m3"]) await c.answer({ id });
    expect(c.sent().map((m) => m.session ?? null)).toEqual([null, null, null]);
  });

  it.each([DISPATCH_SESSION, "ship"])(
    "to a notice of %s, which reads no mail, is refused, nothing sent (RISA-3484)",
    async (session) => {
      const c = caller();
      c.given({ from: { ...from, session } });
      await expect(c.answer({})).rejects.toThrow(/reads no replies/);
      expect([c.sent(), c.waiting(), c.open()]).toEqual([[], [], ["m1"]]);
    },
  );

  it("to a console's message is a signed row to the console, its session the sender's", async () => {
    const c = caller();
    const signed = { id: "c1", to: "tender", sentAt: "2026-12-01T09:00:00Z", sig: "00" };
    c.given({ from: { ...from, session: "console" }, via: "console", console: signed });
    await c.answer({});
    expect(c.sent()).toMatchObject([
      { to: "console", session: "console", inReplyTo: "c1", from: { project: "bakery", session: "tender" } },
    ]);
  });

  it.each([
    ["Risa's own notice", { from: { ...from, session: RISA_SENDER } }, /takes no reply/],
    ["a sender with no project", { from: { ...from, project: "" } }, /names no sending project/],
    [
      "its own project's with no session",
      { from: { project: "bakery", machine: "alpha" } },
      /names no sending session/,
    ],
  ])("to %s is refused, the message left undone", async (_what, message, said) => {
    const c = caller();
    c.given(message);
    await expect(c.answer({})).rejects.toThrow(said);
    expect(c.open()).toEqual(["m1"]);
    expect(c.sent()).toEqual([]);
  });
});

describe("a reply's box", () => {
  it("is found where the id is in one, and refused, naming both, where it is in both", async () => {
    const c = caller();
    c.given({}, c.who.folder);
    await c.answer({});
    expect(c.open(c.who.folder)).toEqual([]);
    c.given();
    await expect(c.answer({})).rejects.toThrow(/both the project mailbox .*--box project\|own/);
    expect(c.open()).toEqual(["m1"]);
  });

  it("named is read alone", async () => {
    const c = caller();
    c.given({}, c.who.folder);
    c.given();
    await c.answer({ box: "own" });
    expect([c.open(), c.open(c.who.folder)]).toEqual([["m1"], []]);
    await c.answer({ box: "project" });
    expect(c.open()).toEqual([]);
  });

  it("is refused for an id in neither, another word, or a caller with no folder apart", async () => {
    const c = caller();
    await expect(c.answer({ id: "m9" })).rejects.toThrow(/no message m9/);
    await expect(c.answer({ box: "theirs" })).rejects.toThrow(/--box takes project or own/);
    for (const folder of [null, c.who.dir])
      await expect(c.answer({ box: "own" }, { dir: c.who.dir, folder })).rejects.toThrow(/no own folder/);
  });
});

describe("a reply cut off", () => {
  it("by a hub that is down is queued, the message done", async () => {
    const c = caller("down");
    c.given();
    expect(await c.answer({})).toMatch(/^queued to mill .*; m1 done$/);
    expect(c.waiting()).toMatchObject([{ inReplyTo: "m1" }]);
    expect(c.open()).toEqual([]);
  });

  it("by a drain that fails says so, and the same reply again sends the one queued", async () => {
    const c = caller("failing");
    c.given();
    await expect(c.answer({})).rejects.toThrow(
      /is queued in this machine's outbox and m1 is done.*query broke/,
    );
    expect(c.open()).toEqual([]);
    c.state.how = "up";
    const [waiting] = c.waiting();
    await c.answer({});
    expect(c.sent().map((m) => m.id)).toEqual([waiting.id, waiting.id]);
    expect(c.waiting()).toEqual([]);
  });

  it("by a refused key leaves the message undone and nothing queued", async () => {
    const c = caller("refusing the key");
    c.given();
    await expect(c.answer({})).rejects.toThrow(MessageError);
    expect([c.open(), c.waiting()]).toEqual([["m1"], []]);
  });
});

describe("the sent list", () => {
  const row = {
    id: "alpha-1-aa",
    from: { project: "bakery", session: "tender" },
    to: "faraway",
    text: "a",
    sentAt: "2026-12-01T09:00:00Z",
  };

  it("is the hub's rows by state, then what only the outbox holds", async () => {
    const c = caller("down");
    c.given();
    await c.answer({});
    const hub = () => ({ rows: [{ record: row, state: "read", shownAt: "2026-12-01T09:01:00Z" }] });
    const listed = await sentList({ ...c.opts, hub, stateDir: join(c.dir, "state") }, ROUTES);
    expect(listed.hubDown).toBe(false);
    expect(listed.rows).toMatchObject([
      { id: row.id, state: "read", shownAt: "2026-12-01T09:01:00Z", note: null },
      { to: "mill", state: "queued" },
    ]);
  });

  it("is the outbox's alone with the hub down, a session's its own", async () => {
    const c = caller("down");
    c.given();
    await c.answer({});
    expect(await sentList({ ...c.opts, session: "tender" }, ROUTES)).toMatchObject({
      hubDown: true,
      rows: [{}],
    });
    expect(await sentList({ ...c.opts, session: "backlog" }, ROUTES)).toEqual({ hubDown: true, rows: [] });
  });

  it("says of a queued one that its project's watcher here isn't running, never of one homed elsewhere", () => {
    const seen = /** @type {string[]} */ ([]);
    const live = (/** @type {string} */ main) => (seen.push(main), false);
    expect(unpickedNote("mill", ROUTES, live)).toContain("mill's pickup watcher isn't running");
    expect(unpickedNote("bakery", ROUTES, live)).toContain("bakery");
    expect(seen).toEqual(["/repos/mill", "/repos/bakery"]);
    expect(unpickedNote("mill", ROUTES, () => true)).toBeNull();
    for (const project of ["faraway", "nowhere"]) expect(unpickedNote(project, ROUTES, live)).toBeNull();
  });
});

describe("a thread", () => {
  it("is asked for by the message's hub id, from either box, else by the id given", async () => {
    const c = caller();
    c.given({ storeId: "beta-1-aa" });
    c.given({ storeId: "beta-1-bb" }, c.who.folder);
    c.given({ storeId: "beta-1-cc" }, c.who.folder);
    const asked = /** @type {string[]} */ ([]);
    const hub = (/** @type {string} */ _op, /** @type {{ id: string }} */ { id }) => {
      asked.push(id);
      return {
        rows: [{ record: { id, from, to: "bakery", text: "How is it?", sentAt: "t" } }],
        missing: null,
      };
    };
    for (const id of ["m1", "m2", "gone-1"]) await threadLines({ id, ...c.opts, hub }, c.who);
    expect(asked).toEqual(["beta-1-aa", "beta-1-cc", "gone-1"]);
  });

  it("can't be read with the hub down, or for an id it doesn't hold", async () => {
    const c = caller();
    const none = () => ({ rows: [], missing: null });
    await expect(threadLines({ id: "m1", ...c.opts, hub: none }, c.who)).rejects.toThrow(/no message m1/);
    const down = () => {
      throw new HubDown("nothing listens");
    };
    await expect(threadLines({ id: "m1", ...c.opts, hub: down }, c.who)).rejects.toThrow(/hub is down/);
  });
});
