// Whose answer counts while away mode is on (away-answer.ts, RISA-5788): `risa answer` run as a child in bakery, a
// fictional project, by a session of it or by none, and the same rule as `risa fleet answer` asks it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAsk, getAsk } from "../attention/door.ts";
import { AS_CARDED } from "../planning/door.ts";
import { awayEnv } from "../test-support/away-env.ts";
import { runAsync } from "../test-support/run-async.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { AwayRefusal, awayMarks } from "./away-answer.ts";

const ASK = new URL("./ask-front.ts", import.meta.url).pathname;
const OPTIONS = [AS_CARDED, "Build it without the added parts", "Steer: what to change", "Don't build it"];

/** SESSION's ANSWER to a new question, a card or not, with cards given to ACCEPTS: its exit code, and the ask after it. */
async function answered(
  /** @type {string | null} */ session,
  /** @type {string} */ reply,
  {
    card = true,
    accepts = /** @type {string | null} */ ("taster"),
    on = true,
    said = "",
    settled = false,
    kind = "",
  } = {},
) {
  const env = awayEnv(testTempDir("away-answer-"), session, accepts, on);
  const dir = env.RISA_ASKS_DIR;
  if (kind) writeFileSync(join(env.RISA_SESSIONS_DIR, `${session}.json`), JSON.stringify({ kind }));
  const { id } = createAsk(dir, {
    kind: "question",
    topic: "tarts",
    text: "Bake them?",
    options: OPTIONS,
    card,
  });
  const flags = [...(said ? ["--said", said] : []), ...(settled ? ["--settled"] : [])];
  const r = await runAsync(process.execPath, [ASK, "answer", id, reply, ...flags], {
    env: { ...process.env, ...env },
  });
  return { status: r.status, stderr: r.stderr, ask: getAsk(dir, id) };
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
    // Said in one line, no trace.
    for (const { stderr } of tried) expect(stderr.trim().split("\n")).toHaveLength(1);
  });

  it("takes the user's own words, a steer too, from the backlog session or a coordinator, and no other's (RISA-6078)", async () => {
    const said = "smaller tarts";
    const tried = await Promise.all([
      answered("backlog", "3", { kind: "backlog", said }),
      answered("coordinator", "1", { kind: "coordinator", said, accepts: null }),
      answered("plan-tarts", "1", { kind: "plan", said }),
      answered("backlog", "1", { kind: "backlog" }),
    ]);
    expect(tried.map((t) => t.status)).toEqual([0, 0, 1, 1]);
    for (const { ask } of tried.slice(0, 2)) {
      expect(ask).toMatchObject({ said });
      expect(ask).not.toHaveProperty("acceptedBy");
    }
  });

  it("refuses the named session's settle, and files no acceptance for it (RISA-5823)", async () => {
    const { status, stderr, ask } = await answered("taster", "1", { settled: true });
    expect(status).toBe(1);
    expect(stderr).toContain("it can't be settled");
    expect(ask).toMatchObject({ answeredAt: null });
    expect(ask).not.toHaveProperty("acceptedBy");
  });

  it("takes the user's own from no session, and any session's with their words while it is off", async () => {
    const [user, off] = await Promise.all([
      answered(null, "4"),
      answered("backlog", "1", { on: false, said: "bake them" }),
    ]);
    for (const { status, ask } of [user, off]) {
      expect(status).toBe(0);
      expect(ask).not.toHaveProperty("acceptedBy");
      expect(ask).not.toHaveProperty("awayBy");
    }
  });
});

it("refuses a lead every card, away mode on or off, even one given it to accept (RISA-1427)", () => {
  for (const on of [true, false]) {
    const root = testTempDir("away-lead-");
    const env = { ...process.env, ...awayEnv(root, "lead-ovens", "lead-ovens", on) };
    const main = join(root, "bakery");
    const record = join(env.RISA_SESSIONS_DIR, "lead-ovens.json");
    writeFileSync(record, JSON.stringify({ kind: "backlog", role: "lead" }));
    for (const card of [true, null])
      expect(() => awayMarks({ main, env, card, answer: AS_CARDED })).toThrow(AwayRefusal);
    expect(() => awayMarks({ main, env, card: false, answer: AS_CARDED })).not.toThrow();
  }
});

it("knows a lead by its name while no record tells of it", () => {
  const root = testTempDir("away-lead-unknown-");
  const env = { ...process.env, ...awayEnv(root, "lead-ovens", "lead-ovens", true) };
  expect(() => awayMarks({ main: join(root, "bakery"), env, card: true, answer: AS_CARDED })).toThrow(
    AwayRefusal,
  );
});

it("marks any other question a session answers in away mode, which is no go of the user's", async () => {
  const { status, ask } = await answered("backlog", "1", { card: false, said: "bake them" });
  expect(status).toBe(0);
  expect(ask).toMatchObject({ awayBy: { project: "bakery", session: "backlog" } });
});

it("takes no session's answer where nothing says whether the ask is a card", () => {
  const root = testTempDir("away-unknown-");
  const env = { ...process.env, ...awayEnv(root, "taster", "taster") };
  expect(() => awayMarks({ main: `${root}/bakery`, env, card: null, answer: AS_CARDED })).toThrow(
    AwayRefusal,
  );
});

it("takes a session of another project for itself, not for this project's of the same name", () => {
  const root = testTempDir("away-foreign-");
  const given = awayEnv(root, "taster", "taster");
  const orchard = join(root, "orchard");
  const sessions = join(orchard, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const config = JSON.parse(readFileSync(given.RISA_CONFIG, "utf8"));
  writeFileSync(join(orchard, "risa.json"), JSON.stringify({ ...config, name: "orchard" }));
  writeFileSync(join(sessions, "taster.json"), JSON.stringify({ kind: "side", pid: 4242 }));
  const machine = join(root, "machine.json");
  const repos = ["bakery", "orchard"].map((name) => ({ path: join(root, name) }));
  writeFileSync(machine, JSON.stringify({ repos }));
  const marks = (/** @type {boolean} */ card) =>
    awayMarks({
      main: join(root, "bakery"),
      env: { ...process.env, ...given, RISA_SESSION_PID: "4242", RISA_MACHINE_CONFIG: machine },
      card,
      answer: AS_CARDED,
    });
  expect(marks(false)).toEqual({ awayBy: { project: "orchard", session: "taster" } });
  expect(() => marks(true)).toThrow(AwayRefusal);
});
