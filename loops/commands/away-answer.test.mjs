// Whose answer counts while away mode is on (away-answer.ts, RISA-5788): `risa answer` run as a child in bakery, a
// fictional project, by a session of it or by none, and the same rule as `risa fleet answer` asks it.
import { describe, expect, it } from "vitest";
import { createAsk, getAsk } from "../attention/door.ts";
import { AS_CARDED } from "../planning/door.ts";
import { awayEnv } from "../test-support/away-env.ts";
import { runAsync } from "../test-support/run-async.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { awayMarks } from "./away-answer.ts";

const ASK = new URL("./ask-front.ts", import.meta.url).pathname;
const OPTIONS = [AS_CARDED, "Build it without the added parts", "Steer: what to change", "Don't build it"];

/** SESSION's ANSWER to a new question, a card or not, with cards given to ACCEPTS: its exit code, and the ask after it. */
async function answered(
  /** @type {string | null} */ session,
  /** @type {string} */ reply,
  { card = true, accepts = /** @type {string | null} */ ("taster"), on = true } = {},
) {
  const env = awayEnv(testTempDir("away-answer-"), session, accepts, on);
  const dir = env.RISA_ASKS_DIR;
  const { id } = createAsk(dir, {
    kind: "question",
    topic: "tarts",
    text: "Bake them?",
    options: OPTIONS,
    card,
  });
  const r = await runAsync(process.execPath, [ASK, "answer", id, reply], { env: { ...process.env, ...env } });
  return { status: r.status, ask: getAsk(dir, id) };
}

const taster = { project: "bakery", session: "taster" };

describe("risa answer on a card in away mode", () => {
  it("takes the named session's build, by number or words, and says who accepted it", async () => {
    const [one, two] = await Promise.all([answered("taster", "1"), answered("taster", OPTIONS[1])]);
    expect(one).toMatchObject({ status: 0, ask: { answer: AS_CARDED, acceptedBy: taster } });
    expect(two).toMatchObject({ status: 0, ask: { answer: OPTIONS[1], acceptedBy: taster } });
  });

  it("refuses its steer, its stop and its own words, any other session, and every session with none named", async () => {
    const tried = await Promise.all([
      answered("taster", "3"),
      answered("taster", "4"),
      answered("taster", "Looks good"),
      answered("backlog", "1"),
      answered("taster", "1", { accepts: null }),
    ]);
    expect(tried.map((t) => [t.status, t.ask?.answeredAt])).toEqual(tried.map(() => [1, null]));
  });

  it("takes the user's own from no session, and any session's while it is off", async () => {
    const [user, off] = await Promise.all([answered(null, "4"), answered("backlog", "1", { on: false })]);
    for (const { status, ask } of [user, off]) {
      expect(status).toBe(0);
      expect(ask).not.toHaveProperty("acceptedBy");
      expect(ask).not.toHaveProperty("awayBy");
    }
  });
});

it("marks any other question a session answers in away mode, which is no go of the user's", async () => {
  const { status, ask } = await answered("backlog", "1", { card: false });
  expect(status).toBe(0);
  expect(ask).toMatchObject({ awayBy: { project: "bakery", session: "backlog" } });
});

it("files a session's answer with its name where the digest doesn't say whether it is a card", () => {
  const root = testTempDir("away-unknown-");
  const marks = (/** @type {string} */ session, /** @type {string} */ answer) =>
    awayMarks({
      main: `${root}/bakery`,
      env: { ...process.env, ...awayEnv(root, session, "taster") },
      project: () => "bakery",
      card: null,
      answer,
    });
  expect(marks("taster", AS_CARDED)).toEqual({ acceptedBy: taster });
  expect(marks("taster", "Steer: smaller")).toEqual({ awayBy: taster });
  expect(marks("backlog", AS_CARDED)).toEqual({ awayBy: { project: "bakery", session: "backlog" } });
});
