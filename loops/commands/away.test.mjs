// `risa away` (away.ts, RISA-5788) in this process on a stand-in for the hub that keeps its rows, its asks and its
// machines' facts. Every project, session and card is fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_TEXT } from "../messaging/door.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { HubDown } from "../store/hub-db.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { askHere } from "../test-support/ask-here.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { awayEnv } from "../test-support/away-env.ts";
import { asks as asksCommand } from "./asks-front.ts";
import { awayCommand } from "./away.ts";

const T0 = Date.parse("2026-12-29T22:00:00.000Z");
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const card = (/** @type {string} */ id, more = {}) => ({
  id,
  kind: "question",
  card: true,
  topic: "tarts-0",
  text: `Card: ${id}`,
  options: [],
  answeredAt: null,
  doneAt: null,
  ...more,
});
const fact = (/** @type {string} */ machine, /** @type {string} */ name, more = {}) => ({
  machine,
  kind: "session",
  key: name,
  fact: { risa: true, project: "bakery", name, asking: false, askingSince: null, ...more },
});

/** Bakery's checkout with a backlog and a planner, a hub, and the command run there as SESSION (null: the user's terminal). */
function bakery({
  asks = /** @type {Record<string, any[]>} */ ({}),
  facts = /** @type {any[]} */ ([]),
  /** The machines that publish on, but whose scans fail: their facts stay the last scan's. */
  stuck = /** @type {string[]} */ ([]),
} = {}) {
  const root = testTempDir("away-command-");
  const main = join(root, "bakery");
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...sample, name: "bakery" }));
  for (const [name, kind] of [
    ["backlog", "backlog"],
    ["plan-tarts", "plan"],
  ])
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ kind, pid: 1, started: "2026-12-29" }));
  const w = {
    /** @type {any} */
    row: null,
    down: false,
    factsFail: false,
    slept: 0,
    /** @type {{ to: any, text: string }[]} */
    sent: [],
  };
  const hub = (/** @type {string} */ op, /** @type {any} */ a) => {
    if (w.down) throw new HubDown("no answer");
    if (op === "records.put") {
      if ((w.row?.at ?? null) !== a.ifAt) return { written: false };
      w.row = a.record;
      return { written: true };
    }
    if (op === "records.list") return w.row ? [{ key: "fleet", record: w.row }] : [];
    if (op === "asks.openCards")
      return Object.entries(asks).flatMap(([project, list]) => list.map((ask) => ({ project, ask })));
    if (op === "facts.list" && !w.factsFail && a.kind === "tender")
      return {
        at: new Date(T0 + w.slept).toISOString(),
        rows: [...new Set(facts.map((f) => f.machine))].map((machine) => ({
          machine,
          seenAt: new Date(T0 + w.slept).toISOString(),
          fact: { scanAgeMs: stuck.includes(machine) ? w.slept + 1000 : 100 },
        })),
      };
    if (op === "facts.list" && !w.factsFail) return { rows: facts };
    throw new Error(`no ${op}`);
  };
  const run = async (
    /** @type {string[]} */ args,
    { session = /** @type {string | null} */ ("backlog"), now = T0, given = {} } = {},
  ) => {
    /** @type {string[]} */
    const [out, err] = [[], []];
    const code = await awayCommand(args, {
      main,
      env: childEnv({
        HOME: root,
        RISA_CONFIG: SAMPLE_CONFIG,
        RISA_MACHINE_CONFIG: "",
        RISA_HUB_URL: "",
        RISA_MACHINE_NAME: "galley",
        RISA_SESSIONS_DIR: sessions,
        ...(session ? { RISA_SESSION_NAME: session } : {}),
      }),
      cwd: main,
      out: (l) => void out.push(l),
      err: (l) => void err.push(l),
      now,
      given: {
        hub,
        machines: () => ["galley", "larder"],
        sender: async () => (to, text) => {
          w.sent.push({ to, text });
          return null;
        },
        sleep: async (ms) => void (w.slept += ms),
        ...given,
      },
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  return { w, run };
}

describe("the switch", () => {
  it("goes on, is seen and goes off; on again keeps the start and replaces the rest", async () => {
    const { w, run } = bakery();
    expect((await run(["on"])).code).toBe(0);
    expect(w.row).toMatchObject({
      on: true,
      why: null,
      cards: null,
      by: { machine: "galley", session: "backlog" },
    });
    await run(["on", "--why", "gone to bed", "--cards", "taster"], { now: T0 + 60_000 });
    const seen = JSON.parse((await run(["--json"], { session: "plan-tarts" })).out);
    expect(seen).toMatchObject({
      on: true,
      since: new Date(T0).toISOString(),
      why: "gone to bed",
      cards: { project: "bakery", session: "taster" },
      unread: null,
    });
    expect((await run(["off"], { session: null })).code).toBe(0);
    expect(JSON.parse((await run(["--json"])).out)).toMatchObject({ on: false, cards: null });
  });

  it("is refused with no hub, with one that is down, and from a planner's session, and nothing changes", async () => {
    const { w, run } = bakery();
    expect((await run(["on"], { given: { hub: undefined } })).code).toBe(1);
    expect((await run(["on"], { session: "plan-tarts" })).code).toBe(1);
    w.down = true;
    expect((await run(["on"])).code).toBe(1);
    expect(w.row).toBeNull();
    expect((await run(["on", "--cards"])).code).toBe(2);
    expect((await run(["on", "--cards", "bakery/"])).code).toBe(2);
  });
});

describe("the cards as it goes on", () => {
  it("reach the named session whole, relayed or not, from every project, each with the command that accepts it", async () => {
    const long = Array.from({ length: 90 }, (_, i) => `- line ${i} of a card that is long enough`).join("\n");
    const { w, run } = bakery({
      asks: {
        bakery: [
          card("a1", { relayedAt: "2026-12-29T21:00:00.000Z" }),
          card("a2", { answeredAt: "2026-12-29T21:00:00.000Z" }),
          card("a3", { card: false }),
        ],
        orchard: [card("a9", { text: long })],
      },
    });
    await run(["on", "--cards", "taster"]);
    expect(w.sent.every((m) => m.to.project === "bakery" && m.to.session === "taster")).toBe(true);
    const [own, ...other] = w.sent.map((m) => m.text);
    expect(own).toContain('answer a1 "Build it as carded"');
    expect(own).not.toContain("fleet answer");
    expect(other[0]).toContain('fleet answer orchard a9 "Build it as carded"');
    expect(other.length).toBeGreaterThan(1);
    const got = other.join("\n");
    for (const line of long.split("\n")) expect(got).toContain(line);
    for (const text of other) expect(text.length).toBeLessThanOrEqual(MAX_TEXT);
    // None named: they wait, and nobody is sent any.
    w.sent = [];
    await run(["on"]);
    expect(w.sent).toEqual([]);
  });

  it("not sent are said, and it stays on", async () => {
    const { w, run } = bakery({ asks: { bakery: [card("a1")] } });
    const sender = async () => () => {
      throw new Error("no such session");
    };
    const r = await run(["on", "--cards", "taster"], { given: { sender } });
    expect([r.code, w.row.on]).toEqual([0, true]);
    expect(r.err).toMatch(/a1.*no such session/);
  });
});

describe("the dialogs already open", () => {
  it("are listed from every machine, and a machine whose sessions weren't looked at since the switch is named", async () => {
    const { run } = bakery({
      stuck: ["larder"],
      facts: [
        fact("larder", "hotfix-oven", { asking: true, askingSince: "2026-12-29T20:00:00.000Z" }),
        fact("galley", "backlog"),
        // An older release's facts don't say.
        { ...fact("pantry", "coordinator"), fact: { risa: true, project: "bakery", name: "coordinator" } },
      ],
    });
    const { out } = await run(["on"], {
      given: { machines: () => ["cellar", "galley", "larder", "pantry"] },
    });
    expect(out).toMatch(/bakery\/hotfix-oven on larder, since 2026-12-29T20/);
    expect(out).toMatch(/bakery\/coordinator on pantry/);
    expect(out).toMatch(/Not checked: cellar, larder/);
    expect(out).not.toContain("bakery/backlog on");
  });

  it("that can't be listed are said, and it stays on", async () => {
    const { w, run } = bakery();
    w.factsFail = true;
    const r = await run(["on"]);
    expect([r.code, w.row.on]).toEqual([0, true]);
    expect(r.err).not.toBe("");
  });
});

it("a switch another session changed in between is read again, never written over", async () => {
  const { w, run } = bakery();
  await run(["on", "--cards", "taster"]);
  const other = { ...w.row, why: "theirs", at: new Date(T0 + 5_000).toISOString() };
  let raced = false;
  const hub = (/** @type {string} */ op, /** @type {any} */ a) => {
    if (op !== "records.put") return [{ key: "fleet", record: w.row }];
    if (!raced) w.row = other;
    raced = true;
    if (w.row.at !== a.ifAt) return { written: false };
    w.row = a.record;
    return { written: true };
  };
  expect((await run(["off"], { given: { hub } })).code).toBe(0);
  expect(w.row.on).toBe(false);
  expect(w.row.at > other.at).toBe(true);
});

it("the relay opens with what to do about dialogs only while it is on", async () => {
  const relay = async (/** @type {boolean} */ on) => {
    const root = testTempDir("away-relay-");
    const env = { ...process.env, ...awayEnv(root, "backlog", null, on) };
    return (await askHere(() => asksCommand(["--relay"]), { env, cwd: join(root, "bakery") })).stdout;
  };
  expect(await relay(true)).toMatch(/^Away mode is on/);
  expect(await relay(false)).not.toContain("Away mode");
});
