// A text the companion hands over to be taken once: what the driver (`driver.ts`) does with it whatever becomes of Codex's
// answer, and what it tells of it, over the real driver on the fake app-server.
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { completed, sleep, wait, withCompanion } from "../../test-support/codex-driver-fixture.ts";
import { userItem } from "../../test-support/fake-codex-app-server.ts";
import { scaledWait } from "../../test-support/test-limits.mjs";
import { testTempDir } from "../../test-support/test-temp.mjs";

const CASE = { timeout: scaledWait(40_000) };
const refusal = (message) => ({ code: -32600, message });
const GARBLED = '{"id":%id,"result":{"turnId":';
const BOTH =
  '{"id":%id,"result":{"turnId":"turn-1"},"error":{"code":-32600,"message":"no active turn to steer"}}';
const over = JSON.stringify(completed("turn-1"));
/** Short enough to pass in a test, long enough for the start's own requests. */
const LATE = { requestMs: scaledWait(2_000), initializeMs: 60_000 };

/** A driver whose prompt's turn runs, its companion up, told CUES from here on. */
async function busy(cues = [], spec = {}) {
  const d = withCompanion([], spec);
  await d.running();
  await wait(() => d.told("hello").length > 0, "the companion's hello");
  d.cue(cues);
  const take = (id, once = true) => {
    d.say({ say: "hold", id, note: { of: id } });
    d.say({ say: "take", id, text: `the text ${id}`, ...(once ? { once: true } : {}) });
  };
  const of = (id) =>
    ["taken", "refused", "unsure", "entered"].filter((k) => d.told(k).some((t) => t.id === id));
  const given = () =>
    [...d.sent("turn/steer"), ...d.sent("turn/start").slice(1)].map((m) => [
      m.method,
      m.params.input[0].text,
      m.params.clientUserMessageId,
    ]);
  return { ...d, take, of, given };
}
const kill = async (d) => {
  const before = d.told("hello").length;
  process.kill(d.pids().at(-1), "SIGKILL");
  await wait(() => d.told("hello").length > before, "a new companion's hello");
  return d.told("hello").at(-1);
};

describe("a text taken once", CASE, () => {
  it("refused as its turn ended starts one turn, under the same id, and is none of the turn before", async () => {
    const d = await busy([
      { on: "turn/steer", before: [completed("turn-1")], error: refusal("no active turn to steer") },
      { on: "turn/start", send: [completed("turn-2")] },
    ]);
    d.take("t1");
    await wait(() => d.told("turn-end").length === 2, "both turns' ends");
    expect(d.given()).toEqual([
      ["turn/steer", "the text t1", "t1"],
      ["turn/start", "the text t1", "t1"],
    ]);
    expect(d.told("turn-end")).toMatchObject([
      { turnId: "turn-1", status: "completed", texts: [] },
      { turnId: "turn-2", status: "completed", texts: [{ id: "t1", entered: true }] },
    ]);
    expect(d.of("t1")).toContain("entered");
  });

  // One driver, a turn for each answer: "over" ends the turn the text was given into before its answer comes.
  it("whose answer says neither yes nor no starts no turn though the turn is over, and is told as unsure", async () => {
    const d = await busy();
    const answers = [
      ["garbled", GARBLED],
      ["an error that says nothing", '{"id":%id,"error":true}'],
      ["an answer and a refusal at once", BOTH],
      ["neither an answer nor a refusal", '{"id":%id}'],
    ];
    for (const [i, [what, answer]] of answers.entries()) {
      const [id, turnId] = [`t${i + 1}`, `turn-${i + 1}`];
      if (i)
        expect(await d.ask({ op: "input", text: "again" }), what).toMatchObject({ via: "start", turnId });
      d.cue([{ on: "turn/steer", raw: [JSON.stringify(completed(turnId)), answer] }]);
      d.take(id);
      await wait(() => d.of(id).length > 0 && d.told("turn-end").length > i, `the outcome of ${what}`);
      expect(d.of(id), what).toEqual(["unsure"]);
      expect(d.told("turn-end").at(-1), what).toMatchObject({ turnId, texts: [{ id, entered: false }] });
      await sleep(200);
      expect(
        d.given().filter(([, , of]) => of === id),
        what,
      ).toHaveLength(1);
    }
  });

  it("whose answer is past its deadline starts no turn though the turn is over, and is told as unsure", async () => {
    const d = await busy([{ on: "turn/steer", raw: [over] }], LATE);
    d.take("t1");
    await wait(() => d.of("t1").length > 0, "its outcome");
    expect(d.of("t1")).toEqual(["unsure"]);
    expect(d.told("turn-end")).toMatchObject([{ turnId: "turn-1", texts: [{ id: "t1", entered: false }] }]);
    await sleep(200);
    expect(d.given()).toHaveLength(1);
  });

  it("whose line the conversation file never got is none that entered, and its turn's end says so", async () => {
    const chatFile = join(testTempDir("on-"), "gone", "scout.codex.chat-l1.jsonl");
    const d = await busy([{ on: "turn/steer", send: [completed("turn-1")] }], { chatFile });
    d.take("t1");
    await wait(() => d.told("turn-end").length > 0, "the turn's end");
    expect(d.told("turn-end")).toMatchObject([{ turnId: "turn-1", texts: [{ id: "t1", entered: false }] }]);
    expect(d.of("t1")).not.toContain("entered");
  });

  it("whose line is written only after its turn's end has that end wait for it, and is told as entered", async () => {
    const chatFile = join(testTempDir("ow-"), "scout.codex.chat-l1.jsonl");
    const d = await busy([{ on: "turn/steer", send: [completed("turn-1")] }], { chatFile });
    chmodSync(chatFile, 0o444);
    d.take("t1");
    await wait(() => d.logged().some((l) => l.event === "turn completed"), "the turn over");
    await sleep(200);
    expect(d.told("turn-end")).toEqual([]);
    expect(d.of("t1")).not.toContain("entered");
    expect(d.told("confirmed")).toEqual([{ tell: "confirmed", id: "t1" }]);
    chmodSync(chatFile, 0o644);
    await wait(() => d.told("turn-end").length > 0, "the turn's end");
    expect(d.told("turn-end")).toMatchObject([{ texts: [{ id: "t1", entered: true }] }]);
    expect(d.of("t1")).toContain("entered");
  });

  it("is refused, starting none, when another turn runs than the one it names", async () => {
    const d = await busy([
      { on: "turn/steer", error: refusal("expected active turn id `turn-1` but found `turn-9`") },
    ]);
    d.take("t1");
    await wait(() => d.of("t1").length > 0, "its outcome");
    expect(d.of("t1")).toEqual(["refused"]);
    expect(d.given()).toHaveLength(1);
  });

  it("is told as entered once its item comes, also after its answer was lost, and never undone", async () => {
    const d = await busy([{ on: "turn/steer", raw: [GARBLED] }]);
    d.take("t1");
    await wait(() => d.of("t1").length > 0, "its outcome");
    d.cue([{ on: "turn/steer", send: [userItem("t1", "turn-1")] }]);
    await d.ask({ op: "input", text: "more" });
    await wait(() => d.of("t1").length === 2, "the text entered");
    expect(d.of("t1")).toEqual(["unsure", "entered"]);
    expect((await kill(d)).texts).toEqual([
      { id: "t1", note: { of: "t1" }, state: "entered", since: expect.any(Number) },
    ]);
  });

  it("entered before its answer that never comes stays entered", async () => {
    const d = await busy([{ on: "turn/steer", before: [userItem("t1", "turn-1")], raw: [] }], LATE);
    d.take("t1");
    await wait(() => d.logged().some((l) => l.event === "steer failed"), "the deadline");
    expect(d.of("t1")).toEqual(["entered"]);
    expect((await kill(d)).texts).toMatchObject([{ id: "t1", state: "entered" }]);
  });
});

it(
  "a companion started again hears how far a text came, and each turn's end until it says it has it",
  CASE,
  async () => {
    const d = await busy([{ on: "turn/steer", noItem: true }]);
    d.take("t1");
    await wait(() => d.of("t1").length > 0, "the text taken");
    expect(await kill(d)).toMatchObject({
      thread: "thread-fake-1",
      turnId: "turn-1",
      chatFile: null,
      texts: [{ id: "t1", state: "taken" }],
    });
    const answer = { type: "agentMessage", id: "a1", text: "very hot" };
    const params = { threadId: "thread-fake-1", turnId: "turn-1", item: answer };
    d.cue([{ on: "turn/steer", send: [{ method: "item/completed", params }, completed("turn-1")] }]);
    await d.ask({ op: "input", text: "end it" });
    await wait(() => d.told("turn-end").length === 1, "the turn's end");
    expect(d.told("turn-end")[0]).toMatchObject({
      texts: [{ id: "t1", entered: false }],
      last: { id: "thread-fake-1/turn-1/a1", said: expect.any(String) },
    });
    expect((await kill(d)).turnId).toBeNull();
    await wait(() => d.told("turn-end").length === 2, "the end told again");
    d.say({ say: "ended", turnId: "turn-1" });
    d.say({ say: "hold", id: "after", note: null });
    await sleep(200);
    await kill(d);
    await sleep(200);
    expect(d.told("turn-end")).toHaveLength(2);
  },
);

it(
  "a text that isn't once is taken by a reply that says nothing, and given no second time",
  CASE,
  async () => {
    const d = await busy([{ on: "turn/steer", raw: [over, '{"id":%id}'] }]);
    d.take("t1", false);
    await wait(() => d.of("t1").length > 0, "its outcome");
    await sleep(200);
    expect([d.of("t1"), d.given().length]).toEqual([["taken"], 1]);
  },
);

it(
  "a text that isn't once starts a turn after a garbled answer as ever, and is never told as entered",
  CASE,
  async () => {
    const d = await busy([{ on: "turn/steer", raw: [over, GARBLED] }]);
    d.take("t1", false);
    await wait(() => d.of("t1").length > 0, "its outcome");
    await sleep(200);
    expect(d.of("t1")).toEqual(["taken"]);
    expect(d.given().map(([method]) => method)).toEqual(["turn/steer", "turn/start"]);
    d.cue([{ on: "turn/steer", raw: [] }]);
    expect(d.told("turn-end")).toMatchObject([{ texts: [] }]);
  },
);
