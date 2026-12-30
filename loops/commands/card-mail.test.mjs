// A new card filed while away mode is on goes to the session that accepts cards (ask-filing.ts, card-mail.ts,
// RISA-5788), with no backlog session live. The send itself is a stand-in. All names are fictional.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { listAsks } from "../attention/door.ts";
import { askHere } from "../test-support/ask-here.ts";
import { awayEnv } from "../test-support/away-env.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { fileAsk } from "./ask-filing.ts";

const send = vi.hoisted(() => vi.fn());
vi.mock("./message-send.ts", () => ({ sendResult: send }));
beforeEach(() => void send.mockReset().mockReturnValue({ queued: false, warning: null }));

/** Files a question of the topic tarts, a card or not, with cards given to ACCEPTS: how it ended, and the asks. */
async function file({ card = true, accepts = /** @type {string | null} */ ("taster"), on = true } = {}) {
  const root = testTempDir("card-mail-");
  const given = awayEnv(root, "plan-tarts", accepts, on);
  // No program on the PATH: no notification is shown.
  mkdirSync(join(root, "bin"));
  const env = { ...process.env, ...given, PATH: join(root, "bin"), RISA_ASK_NOTIFY: "" };
  const args = ["--question", "Card: bake the tarts", "--topic", "tarts", "--waits", "--session", "dispatch"];
  const r = await askHere(() => fileAsk([...args, ...(card ? ["--card"] : [])], async () => {}), {
    env,
    cwd: join(root, "bakery"),
  });
  return { r, asks: listAsks(given.RISA_ASKS_DIR, { all: true }) };
}

it("sends the card in full with the command that accepts it", async () => {
  const { r, asks } = await file();
  expect([r.status, asks.length]).toEqual([0, 1]);
  expect(send).toHaveBeenCalledTimes(1);
  const [{ project, to, text }] = send.mock.calls[0];
  expect([project, to]).toEqual(["bakery", "taster"]);
  expect(text).toContain("Card: bake the tarts");
  expect(text).toContain(`answer ${asks[0].id} "Build it as carded"`);
});

it("says that the session which accepts cards sits idle (RISA-5824)", async () => {
  // As the real send: it looks at the recipient only when asked to.
  send.mockImplementation(({ resolve }) => ({
    queued: false,
    warning: resolve ? "taster is idle since noon" : null,
  }));
  const { r } = await file();
  expect(r.stderr).toContain("taster is idle since noon");
});

it("sends nothing for another question, with none named, or while it is off", async () => {
  for (const how of [{ card: false }, { accepts: null }, { on: false }]) {
    expect((await file(how)).asks).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
  }
});

it("says a send that failed, and the card is filed all the same", async () => {
  send.mockImplementation(() => {
    throw new Error("fictional fault");
  });
  const { r, asks } = await file();
  expect([r.status, asks.length]).toEqual([0, 1]);
  expect(r.stderr).toContain("fictional fault");
});
