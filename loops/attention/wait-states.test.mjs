// What an ask or a message says to an item that waits on it (wait-states.ts).
import { describe, expect, it } from "vitest";
import { askOrMessage, askState, messageState, messagesById } from "./wait-states.ts";

const answeredAt = "2026-11-28T09:00:00Z";

describe("an ask's wait", () => {
  it.each([
    ["dismissed", { doneAt: answeredAt }, "parked", "dismissed"],
    ["archived unanswered", { archived: true }, "parked", "archived"],
    ["parked", { answeredAt, answer: "Park for a later wave and design it then" }, "parked", "parked"],
    ["parked by its default", { answeredAt, defaulted: true, answer: "Not now" }, "parked", "parked"],
    ["doubtful", { answeredAt, answer: "Build the first half, the rest later" }, "parked", "parked"],
    ["answered", { answeredAt, answer: "Yes, build it" }, "met", "answered"],
    ["answered, then archived", { answeredAt, answer: "Yes", archived: true }, "met", "answered"],
    ["defaulted", { answeredAt, defaulted: true, answer: "Yes" }, "met", "defaulted"],
    ["decided", { answeredAt, settled: true, answer: "Yes" }, "met", "decided"],
    ["open", { kind: "question" }, "open", "open"],
    ["not found", null, "unknown", null],
  ])("%s (RISA-4570)", (_what, ask, state, seen) => {
    expect(askState(ask)).toMatchObject({ state, seen });
  });

  it("keeps the words of an answer that parks the work", () => {
    expect(askState({ answeredAt, answer: "Park it,\n  then ask again" }).how).toContain(
      "Park it, then ask again",
    );
  });
});

describe("a message's wait", () => {
  it("done is met, undone open, one not found unknown", () => {
    expect(messageState({ doneAt: answeredAt })).toMatchObject({ state: "met", seen: "done" });
    expect(messageState({ doneAt: null })).toEqual({ state: "open", seen: "open" });
    expect(messageState(undefined)).toEqual({ state: "unknown", seen: null });
  });

  it("an m<n> both mailboxes list is found in neither; one listed by one is that one (RISA-4462)", () => {
    const [done, undone] = [{ doneAt: answeredAt }, { doneAt: null }];
    const theirs = [
      { id: "m1", ...done },
      { id: "m2", ...done },
    ];
    const own = [
      { id: "m1", ...undone },
      { id: "m3", ...undone },
    ];
    for (const boxes of [
      [theirs, own],
      [own, theirs],
    ])
      expect(messagesById(boxes, ["m1", "m2", "m3"])).toEqual({ m2: theirs[1], m3: own[1] });
    expect(Object.keys(messagesById([theirs, own], ["m2"]))).toEqual(["m2"]);
  });
});

it("reads an ask's or a message's id, and no item's", () => {
  expect(askOrMessage("A012")).toEqual({ kind: "a", key: "a12" });
  expect(askOrMessage(" m3 ")).toEqual({ kind: "m", key: "m3" });
  expect(askOrMessage("RC-12")).toBeNull();
});
