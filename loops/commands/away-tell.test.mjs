// Who is told of a flip of away mode made in the console, and what of a send that fails (away-tell.ts), on a stand-in
// for the hub's facts and for the send. Every project and session is fictional.
import { describe, expect, it } from "vitest";
import { tellFlip } from "./away-tell.ts";

const AT = "2026-12-31T22:00:00.000Z";
const by = { machine: "galley", project: null, session: "console", role: null };
const row = (/** @type {boolean} */ on) => ({ on, since: AT, by, why: null, cards: null, at: AT });
const fact = (
  /** @type {string} */ machine,
  /** @type {string} */ project,
  /** @type {string} */ name,
  more = {},
) => ({
  machine,
  kind: "session",
  key: `${project}/${name}`,
  fact: { risa: true, project, name, ...more },
});
const FACTS = [
  fact("galley", "bakery", "backlog"),
  fact("larder", "bakery", "backlog"),
  fact("galley", "bakery", "coordinator"),
  fact("larder", "orchard", "coordinator"),
  fact("larder", "orchard", "backlog"),
  fact("galley", "bakery", "plan-tarts"),
  fact("galley", "orchard", "prd-pears"),
  fact("galley", "orchard", "backlog-extra"),
  // Named like one, but none of Risa's; and one that says no project.
  fact("galley", "mill", "backlog", { risa: false }),
  { machine: "galley", kind: "session", key: "7", fact: { risa: true, name: "backlog" } },
];

/** A flip to ON told by FACTS: who was sent what, and who couldn't be told. FAILS: a send to that one throws. */
async function told(on = true, { facts = () => ({ rows: FACTS }), fails = "", answer = null } = {}) {
  /** @type {Record<string, string[]>} */
  const sent = {};
  const untold = await tellFlip(row(on), {
    hub: (op) => {
      if (op !== "facts.list") throw new Error(`no ${op}`);
      return facts();
    },
    sender: async () => (to, text) => {
      const name = `${to.project}/${to.session}`;
      if (name === fails) throw new Error("no way\nthere");
      (sent[name] ??= []).push(text);
      return answer;
    },
  });
  return { sent, untold };
}
const MAIN = ["bakery/backlog", "bakery/coordinator", "orchard/backlog", "orchard/coordinator"];

describe("a flip in the console", () => {
  it("is told to each project's live backlog session and coordinator, once each, and to nobody else", async () => {
    for (const on of [true, false]) {
      const { sent, untold } = await told(on);
      expect(Object.keys(sent).sort()).toEqual(MAIN);
      expect(Object.values(sent).map((texts) => texts.length)).toEqual([1, 1, 1, 1]);
      expect(untold).toEqual([]);
    }
  });

  it("names a session whose send failed, and still tells the others", async () => {
    const { sent, untold } = await told(true, { fails: "bakery/coordinator" });
    expect(Object.keys(sent).sort()).toEqual(MAIN.filter((n) => n !== "bakery/coordinator"));
    expect(untold).toEqual([{ to: { project: "bakery", session: "coordinator" }, why: "no way; there" }]);
  });

  it("counts a message that waits for the hub as told", async () => {
    const { untold } = await told(true, { answer: /** @type {any} */ ("queued in the outbox") });
    expect(untold).toEqual([]);
  });

  it("says so when who is live can't be read, or nothing can be sent, and doesn't throw", async () => {
    const unread = await told(true, {
      facts: () => {
        throw new Error("no answer");
      },
    });
    expect(unread).toEqual({ sent: {}, untold: [{ to: null, why: "no answer" }] });
    const none = await tellFlip(row(true), {
      hub: () => ({ rows: FACTS }),
      sender: async () => {
        throw new Error("no sender");
      },
    });
    expect(none).toEqual([{ to: null, why: "no sender" }]);
  });
});
