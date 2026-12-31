// A send (send.ts) over facts handed in as values and a stand-in hub: no session's record, backlog or
// fleet file is made, and the folders the facts name don't exist.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { verifyEnvelope } from "./envelope.ts";
import {
  MAX_QUEUED,
  MAX_TEXT,
  MessageError,
  listMessages,
  mailboxDir,
  sessionMailbox,
  writeMarker,
} from "./messages.ts";
import { put } from "./outbox.ts";
import { deliverLocal, send, sendResult, sendResultHere } from "./send.ts";
import { NOBODY, ROUTES, factsOf, never, sender } from "./send-fixture.ts";

const TEXT = "the rye is proofed";
/** The facts of an address in a project here. @param {Partial<import("./address.ts").AddressFacts>} given */
const addressed = (given) => factsOf({ address: () => ({ ...NOBODY, ...given }) });

/** What a send itself keeps in the home: its key, its outbox and its hub state. */
const OWN_FILES = new Set(["machine.key", "machine.key.published", "outbox"]);

describe("a send", () => {
  it("is one signed message to the project and session, on the hub", () => {
    const s = sender();
    const facts = addressed({ live: new Set(["prd-rye"]) });
    const args = { project: "mill", text: TEXT, session: "coordinator", to: "prd-rye", resolve: true };
    const r = sendResult({ ...args, inReplyTo: "p1", ...s.opts }, facts);
    expect(r).toMatchObject({ route: "outbox", reader: { lead: "alpha" }, queued: false, warning: null });
    expect(r.line).toContain("over the hub");
    expect(r.line).toMatch(/; id \S+-\d{13}-\w{6}$/);
    const [m, ...more] = s.sent();
    expect(more).toEqual([]);
    expect(m).toMatchObject({ to: "mill", session: "prd-rye", text: TEXT, inReplyTo: "p1" });
    expect(m.from).toEqual({ project: "bakery", machine: "alpha", session: "coordinator" });
    expect(verifyEnvelope(m, s.key())).toBe(true);
    expect(s.waiting()).toEqual([]);
    // No checkout, and in the home none but the send's own files: no records, backlog or fleet file.
    expect(["/repos", "/repos/mill", "/repos/bakery"].filter((d) => existsSync(d))).toEqual([]);
    expect(readdirSync(s.dir).filter((f) => !OWN_FILES.has(f))).toEqual([]);
  });

  it("to a researcher's old name is refused, naming the live one, a reply as well; a project not here keeps it (RISA-5749)", () => {
    const facts = { ...addressed({}), renamed: () => "researcher-rye" };
    const s = sender();
    const args = { text: TEXT, to: "backlog-rye", ...s.opts };
    for (const more of [{ resolve: true }, { inReplyTo: "p1" }])
      expect(() => send({ project: "mill", ...args, ...more }, facts)).toThrow(/--to researcher-rye/);
    expect(s.sent()).toEqual([]);
    send({ project: "faraway", ...args }, facts);
    expect(s.sent().map((m) => m.session)).toEqual(["backlog-rye"]);
  });

  it("to a topic with the form of a researcher's old name goes to the topic's orchestrator (RISA-5761)", () => {
    const s = sender();
    const args = { project: "mill", text: TEXT, to: "backlog-rye", ...s.opts };
    const facts = (/** @type {() => Set<string>} */ topics) => ({
      ...addressed({ topics }),
      renamed: () => "researcher-rye",
    });
    const registered = facts(() => new Set(["backlog-rye"]));
    send({ ...args, resolve: true }, registered);
    expect(s.sent().map((m) => m.session)).toEqual(["prd-backlog-rye"]);
    // A reply names a session, never a topic; and topics that can't be read say nothing of the name.
    expect(() => send({ ...args, inReplyTo: "p1" }, registered)).toThrow(/--to researcher-rye/);
    const unread = facts(never("the topics"));
    expect(() => send({ ...args, resolve: true }, unread)).toThrow(
      /the topics was asked for.*--to researcher-rye/,
    );
  });

  it("under an id of the caller's is one row from one machine, and from any where it says so (RISA-5844)", () => {
    const ids = (/** @type {object} */ given) =>
      ["alpha", "beta"].map((machine) => {
        const s = sender();
        const facts = factsOf({ routes: () => ({ ...ROUTES, machine }) });
        send({ project: "faraway", text: TEXT, storeId: "shared-on-1", ...given, ...s.opts }, facts);
        return s.sent()[0].id;
      });
    expect(new Set(ids({})).size).toBe(2);
    expect(new Set(ids({ anyMachine: true })).size).toBe(1);
  });

  it("waits in the outbox while the hub is down, and is sent by the next drain", () => {
    const s = sender("down");
    const r = sendResult({ project: "faraway", text: TEXT, ...s.opts }, factsOf());
    expect(r).toMatchObject({ reader: { lead: "alpha" }, queued: true });
    expect(r.line).toContain("queued to faraway");
    expect(s.waiting()).toMatchObject([{ to: "faraway", text: TEXT }]);
  });

  it("whose drain fails throws that error, the message left in the outbox", () => {
    const s = sender("failing");
    expect(() => send({ project: "mill", text: TEXT, ...s.opts }, factsOf())).toThrow("the query broke");
    expect(s.waiting()).toMatchObject([{ text: TEXT }]);
  });

  it("is refused when the hub refuses this machine's key, nothing queued", () => {
    const s = sender("refusing the key");
    expect(() => send({ project: "mill", text: TEXT, ...s.opts }, factsOf())).toThrow(
      /refused this machine's key/,
    );
    expect(s.waiting()).toEqual([]);
  });

  it("runs on a hub that answers promises, where a synchronous send says so", async () => {
    const s = sender();
    const hub = async (/** @type {string} */ op, /** @type {any} */ args) => s.opts.hub(op, args);
    const args = { project: "mill", text: TEXT, ...s.opts, hub };
    expect(await sendResultHere(args, factsOf())).toMatchObject({ queued: false });
    expect(s.sent()).toHaveLength(1);
    expect(() => sendResult(args, factsOf())).toThrow(/use the async send/);
  });

  it("is refused with no text, one too long, or a full outbox", () => {
    const s = sender("down");
    const said = (/** @type {string} */ text) => () => send({ project: "mill", text, ...s.opts }, factsOf());
    expect(said(" ")).toThrow(MessageError);
    expect(said("x".repeat(MAX_TEXT + 1))).toThrow(String(MAX_TEXT));
    const sentAt = new Date().toISOString();
    for (let i = 0; i < MAX_QUEUED; i++) put({ id: `q${i}`, to: "mill", sentAt }, { dir: s.opts.outbox });
    expect(said(TEXT)).toThrow(String(MAX_QUEUED));
    expect(s.waiting()).toHaveLength(MAX_QUEUED);
  });

  it("sent again under the sender's own id is the same message", () => {
    const s = sender("down");
    for (let i = 0; i < 2; i++)
      send({ project: "mill", text: TEXT, storeId: "wait-7", ...s.opts }, factsOf());
    expect(s.waiting()).toHaveLength(1);
  });
});

describe("a send's project", () => {
  it("is reached by its store's name or its config's, its own project too", () => {
    const s = sender();
    for (const project of ["mill", "mill-app", "bakery", "bakery-app"])
      send({ project, text: TEXT, ...s.opts }, factsOf());
    expect(s.sent().map((m) => m.to)).toEqual(["mill", "mill", "bakery", "bakery"]);
  });

  it("known only after a fetch is sent to, and one still unknown is refused", () => {
    const s = sender();
    const after = { ...ROUTES, storeProjects: [...(ROUTES.storeProjects ?? []), "dairy"] };
    const facts = factsOf({ refetched: () => after });
    send({ project: "dairy", text: TEXT, ...s.opts }, facts);
    expect(s.sent()).toMatchObject([{ to: "dairy" }]);
    expect(() => send({ project: "nowhere", text: TEXT, ...s.opts }, facts)).toThrow(/no project nowhere/);
  });
});

describe("a send's address", () => {
  it.each([
    ["orchestrator:rye", "prd-rye"],
    ["rye", "rye"],
    ["slice-rye-9", "slice-rye-9"],
  ])("in a project known to the store alone is sent unchecked: %s as %s", (to, session) => {
    const s = sender();
    send({ project: "faraway", text: TEXT, to, resolve: true, ...s.opts }, factsOf());
    expect(s.sent()).toMatchObject([{ session }]);
  });

  it("of a closed lead in a project known to the store alone is refused, and named when it can't be read (RISA-1427)", () => {
    const s = sender();
    const given = { project: "faraway", text: TEXT, resolve: true, ...s.opts };
    const leadRequest = (/** @type {string} */ project, /** @type {string} */ name) =>
      project === "faraway" && name === "lead-piers" ? null : "r1";
    expect(() => send({ ...given, to: "lead-piers" }, factsOf({ leadRequest }))).toThrow(/no open lead/);
    const unread = factsOf({ leadRequest: never("the leads") });
    expect(() => send({ ...given, to: "lead-piers" }, unread)).toThrow(/can't be read/);
    expect(s.sent()).toEqual([]);
    send({ ...given, to: "lead-tides" }, factsOf({ leadRequest }));
    expect(s.sent()).toMatchObject([{ session: "lead-tides", lead: "r1" }]);
  });

  it.each(["alpha", "beta"])(
    "of a bare topic, sent from %s with the project's checkout, is its orchestrator's session",
    (machine) => {
      const s = sender();
      const facts = {
        ...addressed({ topics: () => new Set(["rye"]), elsewhere: () => true }),
        routes: () => ({ ...ROUTES, machine }),
      };
      const r = sendResult({ project: "mill", text: TEXT, to: "rye", resolve: true, ...s.opts }, facts);
      expect(r.warning).toBeNull();
      expect(s.sent()).toMatchObject([{ to: "mill", session: "prd-rye", from: { machine } }]);
    },
  );

  it("names in its line the machine holding the topic, else the lead, or that none leads yet", () => {
    const s = sender();
    const args = { project: "mill", text: TEXT, to: "prd-rye", ...s.opts };
    /** @type {[string | null, string | null][]} */
    const asked = [];
    const holder = sendResult(
      args,
      factsOf({
        reader: (project, session) => {
          asked.push([project, session]);
          return { holder: "beta" };
        },
      }),
    );
    expect(asked).toEqual([["mill", "prd-rye"]]);
    expect(holder.reader).toEqual({ holder: "beta" });
    expect(holder.line).toContain("(holder: beta)");
    expect(holder.line).not.toContain("lead");
    const lead = sendResult(args, factsOf({ reader: () => ({ lead: "alpha" }) }));
    expect(lead.line).toContain("(lead: alpha)");
    expect(lead.line).not.toContain("holder");
    expect(sendResult(args, factsOf({ reader: () => ({ lead: null }) })).line).toContain("(lead: none yet)");
    const unread = factsOf({ reader: () => ({ lead: null, unread: "the hub is away" }) });
    expect(sendResult(args, unread).line).toContain("(lead: not known: the hub is away)");
  });

  it("says mail for a standing session waits only where none is known live (RISA-5461)", () => {
    const s = sender();
    const args = { project: "mill", text: TEXT, to: "backlog", ...s.opts };
    const line = (/** @type {any} */ reader) => sendResult(args, factsOf({ reader: () => reader })).line;
    expect(line({ lead: "alpha", up: true })).toContain("(lead: alpha)");
    for (const reader of [{ lead: "alpha", up: false }, { lead: "alpha" }])
      expect(line(reader)).toContain("until a machine where the backlog session is live");
  });

  it("a program gives is checked in form alone, and sent with no warning", () => {
    const s = sender();
    const facts = factsOf({ address: never("an address") });
    expect(
      sendResult({ project: "mill", text: TEXT, to: "slice-rye-9", ...s.opts }, facts).warning,
    ).toBeNull();
    expect(s.sent()).toMatchObject([{ session: "slice-rye-9" }]);
    for (const to of ["orchestrator:rye", "console"])
      expect(() => send({ project: "mill", text: TEXT, to, ...s.opts }, facts)).toThrow(MessageError);
  });

  it("malformed is refused before any fact is asked for", () => {
    const facts = factsOf({ routes: never("the routes") });
    expect(() =>
      send({ project: "mill", text: TEXT, to: "risa", resolve: true, ...sender().opts }, facts),
    ).toThrow(MessageError);
  });

  it("that nothing answers to is refused, nothing sent", () => {
    const s = sender();
    const args = { project: "mill", text: TEXT, to: "nobody", resolve: true, ...s.opts };
    expect(() => send(args, addressed({}))).toThrow(/no live session/);
    expect([s.sent(), s.waiting()]).toEqual([[], []]);
  });

  it("left out is the project's mailbox, but its own project's is what the caller's default says", () => {
    const s = sender();
    const facts = factsOf({ defaultTo: (text) => (text === TEXT ? "backlog" : null) });
    for (const [project, text] of [
      ["bakery", TEXT],
      ["bakery", "Report (bug) from rye"],
      ["mill", TEXT],
    ])
      send({ project, text, ...s.opts }, facts);
    expect(s.sent().map((m) => m.session ?? null)).toEqual(["backlog", null, null]);
  });

  it("backlog, from the coordinator of a project that shares another's chat, is refused, naming that one (RISA-5878)", () => {
    const facts = (/** @type {string | null} */ chat) =>
      factsOf({ chatOf: () => chat, defaultTo: () => "backlog" });
    const from = { project: "bakery", text: TEXT, session: "coordinator" };
    const s = sender();
    for (const to of ["backlog", null])
      expect(() => send({ ...from, to, ...s.opts }, facts("mill"))).toThrow(/message mill --to backlog/);
    expect([s.sent(), s.waiting()]).toEqual([[], []]);
    send({ ...from, to: "backlog", ...s.opts }, facts(null));
    // Another project's backlog is asked nothing of.
    const unasked = factsOf({ chatOf: never("the shared chat") });
    send({ ...from, session: "prd-rye", to: "backlog", ...s.opts }, facts(null));
    send({ ...from, project: "mill", to: "backlog", ...s.opts }, unasked);
    expect(s.sent()).toHaveLength(3);
  });

  it("of a topic's session that isn't live is sent to, with a warning naming the live one (RISA-3289)", () => {
    const facts = (/** @type {object} */ given) =>
      addressed({ live: new Set(["plan-rye"]), topics: () => new Set(["rye"]), ...given });
    const args = { project: "mill", text: TEXT, to: "prd-rye", resolve: true };
    const s = sender();
    const { warning } = sendResult({ ...args, ...s.opts }, facts({}));
    for (const part of ["prd-rye", "nothing reads", "plan-rye"]) expect(warning).toContain(part);
    expect(s.sent()).toHaveLength(1);
    const away = facts({ elsewhere: () => true });
    expect(sendResult({ ...args, ...sender().opts }, away).warning).toBeNull();
    expect(sendResult({ ...args, to: "plan-rye", ...sender().opts }, facts({})).warning).toBeNull();
  });

  it("of an idle session is sent to, with a warning naming since when and what restarts it", () => {
    const s = sender();
    const idle = { since: "2026-12-01T09:00:00Z", restart: "risa slice rye 2 --restart" };
    const facts = addressed({ live: new Set(["slice-rye-2"]), idle: () => idle });
    const args = { project: "mill", text: TEXT, to: "slice-rye-2", resolve: true, ...s.opts };
    const { warning } = sendResult(args, facts);
    for (const part of ["slice-rye-2", idle.since, idle.restart]) expect(warning).toContain(part);
    expect(s.sent()).toHaveLength(1);
  });
});

describe("a send to an ended slice", () => {
  /** A project here whose main is a real folder, MOVED to the hub or not, and a send to its ended slice. */
  const ended = (/** @type {ReturnType<typeof sender>} */ s, moved = false) => {
    const main = join(s.dir, "mill");
    const routes = { ...ROUTES, peers: [{ ...ROUTES.peers[0], main }] };
    if (moved) writeMarker(mailboxDir(main), { project: "mill", machine: "alpha" });
    const facts = { ...addressed({ ended: () => "risa slice rye 2 --restart" }), routes: () => routes };
    const args = { project: "mill", text: TEXT, to: "slice-rye-2", resolve: true, ...s.opts };
    return { box: sessionMailbox(main, "slice-rye-2", {}), run: () => send(args, facts) };
  };

  it("is refused with its restart, the message kept in the slice's mailbox", () => {
    const s = sender();
    const { box, run } = ended(s);
    expect(run).toThrow(/m1 is kept in its mailbox.*slice rye 2 --restart/);
    expect(listMessages(box)).toMatchObject([{ text: TEXT, session: "slice-rye-2" }]);
    expect(s.sent()).toEqual([]);
  });

  it("whose mailbox is on the hub, down, says the message waits in the outbox", () => {
    const s = sender("down");
    expect(ended(s, true).run).toThrow(/waits in this machine's outbox/);
    expect(s.waiting()).toMatchObject([{ session: "slice-rye-2" }]);
  });
});

describe("deliverLocal", () => {
  const message = { from: { project: "bakery", machine: "alpha" }, to: "bakery", text: TEXT, storeId: "s1" };

  it("is a file in the mailbox, its id answered, and nothing for one already there", () => {
    const s = sender();
    const box = sessionMailbox(s.dir, "tender", {});
    expect(deliverLocal(box, message, s.opts)).toMatchObject({ id: "m1" });
    expect(deliverLocal(box, message, s.opts)).toBeNull();
    expect(listMessages(box)).toHaveLength(1);
    expect(s.sent()).toEqual([]);
  });

  it("is a signed row where the mailboxes are on the hub, its id and whether it waits answered", () => {
    const s = sender();
    writeMarker(mailboxDir(s.dir), { project: "bakery", machine: "alpha" });
    const box = sessionMailbox(s.dir, "tender", {});
    const first = deliverLocal(box, message, s.opts);
    expect(first).toMatchObject({ queued: false });
    expect(s.sent()).toMatchObject([{ id: first?.id, session: "tender", text: TEXT }]);
    s.state.how = "down";
    expect(deliverLocal(box, message, s.opts)).toEqual({ id: first?.id, queued: true });
  });
});
