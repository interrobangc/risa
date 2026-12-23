// Asks through the store (fleet-asks.ts, RISA-1159): the answers file's codec and its
// refusals as unit cases; `risa fleet answer` run as its CLI on one fictional machine
// (mac-b) and the home's step on another (mac-a), against a temp bare repo standing in
// for the inbox store and a temp asks folder; and the tick's call with a stand-in home and
// a stand-in fleet module, in this process (as fleet-digest.test.mjs runs one). Temp
// machine configs and clone folders per machine; never ~/.risa. All projects, machines and
// asks are fictional.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { StoreError } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { createAsk, getAsk, listAsks, settleAsk } from "../attention/door.ts";
import {
  FleetError,
  KEEP_MS,
  addAnswer,
  answersFileFor,
  answersStep,
  byHere,
  byText,
  parseAnswers,
  renderAnswers,
} from "./fleet-asks.ts";
import { digestOf, digestText } from "./fleet-digest.ts";
import {
  env as fixtureEnv,
  main as fixtureMain,
  scripts,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const BY = { machine: "mac-b", project: "orchard", session: "backlog" };

/** A fictional digest listing ASKS. */
const digest = (/** @type {Record<string, any>[]} */ asks) =>
  digestOf({ project: "bakery", machine: "mac-a", now: NOW, facts: { rows: [], asks } });

const question = {
  id: "a1",
  kind: "question",
  topic: "pantry",
  text: "Which flour for the loaf?",
  options: ["rye", "spelt"],
  recommended: "rye",
  askedAt: "2026-11-29T11:50:00.000Z",
  defaultAt: "2026-11-29T12:20:00.000Z",
  answer: null,
  answeredAt: null,
};
const report = {
  id: "a2",
  kind: "report",
  topic: "pantry",
  text: "The oven is fixed.",
  askedAt: question.askedAt,
};
const answered = { ...question, id: "a3", answer: "spelt", answeredAt: "2026-11-29T11:55:00.000Z" };
const defaulted = { ...question, id: "a4", answer: "rye", answeredAt: question.defaultAt, defaulted: true };
const settled = {
  ...question,
  id: "a5",
  answer: "spelt",
  answeredAt: "2026-11-29T11:56:00.000Z",
  settled: true,
};
const d = digest([question, report, answered, defaulted, settled]);
const empty = parseAnswers(null);
const add = (/** @type {any} */ answers, /** @type {Record<string, any>} */ e) =>
  addAnswer(answers, d, { kind: "answer", reply: "1", by: BY, now: NOW, project: "bakery", ...e });

describe("who wrote a record (RISA-1840)", () => {
  const here = (/** @type {string | undefined} */ session) =>
    byHere({ RISA_MACHINE_NAME: "mac-b", ...(session ? { RISA_SESSION: session } : {}) }, "bakery");

  it("names a coordinator's role, from either name order, in place of its session", () => {
    for (const name of ["Cdr Vale · coordinator (bakery)", "coordinator (bakery) · Commander Vale"]) {
      const by = here(name);
      expect(by.role).toBe("coordinator");
      expect(byText(by)).toBe("mac-b (bakery, coordinator)");
    }
  });

  it("tells a backlog session's record from a coordinator's", () => {
    expect(here("Adm Morrow · backlog (bakery)").role).toBe("backlog");
  });

  it("reads the role of the session Risa started (RISA_SESSION_NAME) from its record", () => {
    const dir = tempDir("fleet-by-");
    try {
      writeFileSync(join(dir, "coordinator.json"), JSON.stringify({ kind: "coordinator" }));
      writeFileSync(join(dir, "backlog.json"), JSON.stringify({ kind: "backlog" }));
      const env = (/** @type {string} */ name) => ({
        RISA_MACHINE_NAME: "mac-b",
        RISA_SESSION_NAME: name,
        RISA_SESSIONS_DIR: dir,
      });
      const coordinator = byHere(env("coordinator"), "bakery");
      expect(coordinator).toEqual({
        machine: "mac-b",
        project: "bakery",
        session: "coordinator",
        role: "coordinator",
      });
      expect(byText(coordinator)).toBe("mac-b (bakery, coordinator)");
      expect(byHere(env("backlog"), "bakery").role).toBe("backlog");
    } finally {
      removeTemp(dir);
    }
  });

  it("gives no role without a session, and reads an old record as before", () => {
    expect(here(undefined)).toEqual({ machine: "mac-b", project: "bakery", session: null, role: null });
    expect(byText(BY)).toBe("mac-b (orchard, backlog)");
  });
});

describe("the answers codec", () => {
  it("reads an absent file as the empty value and round-trips a file", () => {
    expect(empty).toEqual({ v: 1, seq: 0, answers: [] });
    const one = add(empty, { id: "a1" });
    expect(parseAnswers(renderAnswers(one))).toEqual(one);
    expect(one).toEqual({
      v: 1,
      seq: 1,
      answers: [
        {
          n: 1,
          id: "a1",
          askedAt: question.askedAt,
          kind: "answer",
          reply: "1",
          by: BY,
          at: new Date(NOW).toISOString(),
          applied: null,
        },
      ],
    });
    expect(answersFileFor("bakery")).toBe("bakery.answers.json");
  });

  it("refuses another version and a file that isn't JSON, naming the file", () => {
    expect(() => parseAnswers('{"v":2,"seq":0,"answers":[]}', "bakery.answers.json")).toThrow(
      /^bakery\.answers\.json: version 2, and this release reads v: 1$/,
    );
    expect(() => parseAnswers("{", "bakery.answers.json")).toThrow(/^bakery\.answers\.json: not JSON/);
  });

  it("refuses each case with one line", () => {
    const refused = (/** @type {() => unknown} */ f) => {
      try {
        f();
      } catch (e) {
        expect(e).toBeInstanceOf(FleetError);
        return /** @type {Error} */ (e).message;
      }
      throw new Error("not refused");
    };
    expect(
      refused(() =>
        addAnswer(empty, null, { id: "a1", kind: "answer", reply: "1", by: BY, project: "bakery" }),
      ),
    ).toMatch(/^no digest for bakery in the inbox store/);
    expect(refused(() => add(empty, { id: "a9" }))).toBe(
      "bakery's digest lists no ask a9 (it lists a1, a2, a3, a4, a5)",
    );
    expect(refused(() => add(empty, { id: "a2" }))).toBe("bakery a2 is a report: it takes --done only");
    expect(refused(() => add(empty, { id: "a3" }))).toBe("bakery a3 is already answered: spelt");
    expect(refused(() => add(empty, { id: "a4" }))).toMatch(
      /^bakery a4 already took its default "rye" at .*: too late/,
    );
    // RISA-3095: a triager-settled answer is shown as settled, not as the user's own.
    expect(refused(() => add(empty, { id: "a5" }))).toMatch(
      /^bakery a5 was already settled by a triager with "spelt" at .*: too late/,
    );
    const one = add(empty, { id: "a1" });
    expect(refused(() => add(one, { id: "a1", reply: "spelt", now: NOW + 120_000 }))).toBe(
      'an answer ("1") for bakery a1 already waits to be applied: written by mac-b (orchard, backlog) 2m ago',
    );
  });

  it("takes --done for a report and for an answered ask", () => {
    const r = add(empty, { id: "a2", kind: "done", reply: null });
    expect(r.answers[0]).toMatchObject({ id: "a2", kind: "done", reply: null });
    const a = add(r, { id: "a3", kind: "done", reply: null });
    expect(a.answers.map((e) => e.id)).toEqual(["a2", "a3"]);
  });

  it("drops applied entries older than 7 days at the next add, keeping the rest", () => {
    const old = add(empty, { id: "a1" });
    old.answers[0].applied = { at: new Date(NOW).toISOString(), ok: true, line: "a1 answered: rye" };
    const kept = add(old, { id: "a2", kind: "done", now: NOW + KEEP_MS - 1000 });
    expect(kept.answers.map((e) => e.n)).toEqual([1, 2]);
    kept.answers[1].applied = { at: new Date(NOW).toISOString(), ok: true, line: "a2 dismissed" };
    const later = add(kept, { id: "a3", kind: "done", now: NOW + KEEP_MS + 1000 });
    expect(later.answers.map((e) => e.n)).toEqual([3]);
    expect(later.seq).toBe(3);
  });
});

// ---- two machines ------------------------------------------------------------

const FLEET = fileURLToPath(new URL("./fleet.ts", import.meta.url));
const ASK = fileURLToPath(new URL("../asks/ask.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-asks-"));
afterAll(() => removeTemp(root));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const remote = join(root, "store.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);

// mac-a holds bakery's home: its asks folder and its clone of the store.
const asksDir = join(root, "bakery-asks");
const storeA = storeFor(remote, { env: { ...process.env, RISA_INBOX_STORE: join(root, "mac-a-clones") } });
const storeB = storeFor(remote, {
  env: { ...process.env, RISA_INBOX_STORE: join(root, "mac-b-clones-reader") },
});
/** mac-a's home dispatcher writes bakery's digest from its asks. */
const publish = () =>
  storeA.write(
    "bakery.status.json",
    () =>
      digestText(
        digestOf({
          project: "bakery",
          machine: "mac-a",
          now: Date.now(),
          facts: { rows: [], asks: listAsks(asksDir, { owed: isLateCard }) },
        }),
      ),
    "digest",
    { log: () => {} },
  );
/** mac-a's tick step, on a freshly fetched copy (the message watcher's part). */
const step = (/** @type {Record<string, any>} */ over = {}) => {
  storeA.names();
  return answersStep({ store: storeA, project: "bakery", asksDir, now: Date.now(), ...over });
};
const entries = () => parseAnswers(storeB.read("bakery.answers.json")).answers;
const entryFor = (/** @type {string} */ id) => entries().find((e) => e.id === id);

// mac-b: orchard's checkout, from which the user answers.
const orchard = join(root, "orchard");
mkdirSync(orchard, { recursive: true });
writeFileSync(
  join(orchard, "risa.json"),
  JSON.stringify({ ...sample, name: "orchard", inbox: { repo: remote } }),
);
const machineB = join(root, "machine-b.json");
writeFileSync(machineB, JSON.stringify({ repos: [{ path: orchard }] }));
const envB = {
  ...process.env,
  HOME: join(root, "home-b"),
  // The store's commits need a git identity: the temp HOME hides the user's (and CI's
  // \`git config --global\`), and git on Linux won't guess one from the host name.
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
  RISA_MACHINE_CONFIG: machineB,
  RISA_MACHINE_NAME: "mac-b",
  RISA_INBOX_STORE: join(root, "mac-b-clones"),
  RISA_SESSION: "backlog",
};
const fleet = (/** @type {string[]} */ args) =>
  spawnSync("node", [FLEET, "--main", orchard, ...args], { encoding: "utf8", env: envB });
const answer = (/** @type {string[]} */ args) => fleet(["answer", "bakery", ...args]);

const ask = (/** @type {Record<string, any>} */ over = {}) =>
  createAsk(asksDir, {
    kind: "question",
    topic: "pantry",
    session: "prd-pantry",
    text: "Which flour for the loaf?",
    options: ["rye", "spelt"],
    recommended: "rye",
    defaults: true,
    ...over,
  });

describe("an answer through the store, from mac-b to mac-a", () => {
  it("answers the local ask by option number, ask --wait prints it, and the entry is marked ok", () => {
    const a = ask();
    publish();
    const r = answer([a.id, "2"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`^filed the answer "spelt" for bakery ${a.id} \\(entry \\d+\\)`));
    expect(entryFor(a.id)).toMatchObject({ reply: "2", by: BY, askedAt: a.askedAt, applied: null });
    const s = step();
    expect(s.applied).toBe(1);
    expect(s.lines).toEqual([
      `fleet: answer of ${a.id} from mac-b (orchard, backlog): ${a.id} answered: spelt`,
    ]);
    expect(getAsk(asksDir, a.id)).toMatchObject({ answer: "spelt", defaulted: false });
    const w = spawnSync("node", [ASK, "ask", "--wait", a.id, "--timeout", "5"], {
      encoding: "utf8",
      env: { ...process.env, RISA_ASKS_DIR: asksDir },
    });
    expect(w.status).toBe(0);
    expect(w.stdout).toBe("spelt\n");
    expect(entryFor(a.id)?.applied).toMatchObject({ ok: true, line: `${a.id} answered: spelt` });
    expect(step().lines).toEqual([]);
  });

  it("refuses a second entry while one waits, and one for an ask answered since (no longer listed)", () => {
    const a = ask();
    publish();
    expect(answer([a.id, "rye"]).status).toBe(0);
    const again = answer([a.id, "spelt"]);
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(
      /fleet: not filed: an answer \("rye"\) for bakery a\d+ already waits to be applied: written by mac-b \(orchard, backlog\)/,
    );
    step();
    publish();
    const late = answer([a.id, "spelt"]);
    expect(late.status).toBe(1);
    expect(late.stderr).toContain(`not filed: bakery's digest lists no ask ${a.id}`);
    expect(answer(["a99", "rye"]).stderr).toContain("bakery's digest lists no ask a99");
    expect(fleet(["answer", "pantry", "a1", "rye"]).stderr).toContain("not filed: no digest for pantry");
  });

  it("--done dismisses a report", () => {
    const r = createAsk(asksDir, { kind: "report", topic: "pantry", text: "The oven is fixed." });
    publish();
    expect(answer([r.id, "thanks"]).stderr).toContain(`bakery ${r.id} is a report: it takes --done only`);
    const done = answer([r.id, "--done"]);
    expect(done.stderr).toBe("");
    expect(done.stdout).toMatch(new RegExp(`^filed a dismiss for bakery ${r.id}`));
    expect(step().lines).toEqual([
      `fleet: dismiss of ${r.id} from mac-b (orchard, backlog): ${r.id} dismissed`,
    ]);
    expect(getAsk(asksDir, r.id)?.doneAt).toBeTruthy();
    expect(entryFor(r.id)?.applied?.ok).toBe(true);
  });

  it("an entry whose askedAt isn't the local ask's applies nothing", () => {
    const a = ask();
    publish();
    expect(answer([a.id, "rye"]).status).toBe(0);
    // The asks folder was emptied and the id reused by a later ask.
    const file = join(asksDir, `${a.id}.json`);
    writeFileSync(file, JSON.stringify({ ...a, askedAt: "2026-11-30T09:00:00.000Z" }));
    const s = step();
    expect(s.applied).toBe(0);
    expect(getAsk(asksDir, a.id)?.answeredAt).toBeNull();
    expect(entryFor(a.id)?.applied).toMatchObject({
      ok: false,
      line: expect.stringContaining("another ask"),
    });
  });

  it("an answer to an ask that has since defaulted is refused with the queue's line, and risa fleet prints it", () => {
    const a = ask();
    publish();
    expect(answer([a.id, "spelt"]).status).toBe(0);
    expect(settleAsk(asksDir, a.id, { now: Date.now() + 31 * 60_000 }).settled).toBe(true);
    const s = step();
    expect(s.applied).toBe(0);
    expect(getAsk(asksDir, a.id)?.answer).toBe("rye");
    const mark = entryFor(a.id)?.applied;
    expect(mark).toMatchObject({
      ok: false,
      line: expect.stringMatching(new RegExp(`^${a.id} was decided for you`)),
    });
    const view = fleet(["bakery"]);
    expect(view.status).toBe(0);
    expect(view.stdout).toContain(`  refused: answer to ${a.id} ("spelt") from mac-b (orchard, backlog) `);
    expect(view.stdout).toContain(`: ${a.id} was decided for you`);
  });

  it("a step whose mark write fails applies nothing twice on the next run", () => {
    const a = ask();
    publish();
    expect(answer([a.id, "rye"]).status).toBe(0);
    storeA.names();
    const failing = {
      read: storeA.read,
      write: () => {
        throw new StoreError("the store is offline");
      },
    };
    const first = answersStep({ store: failing, project: "bakery", asksDir, now: Date.now() });
    expect(first.lines.at(-1)).toMatch(
      /^fleet: couldn't mark bakery\.answers\.json \(the store is offline\)/,
    );
    const at = getAsk(asksDir, a.id)?.answeredAt;
    expect(at).toBeTruthy();
    expect(entryFor(a.id)?.applied).toBeNull();
    const second = step({ now: Date.now() + 60_000 });
    expect(second.lines).toEqual([
      `fleet: answer of ${a.id} from mac-b (orchard, backlog): ${a.id} answered: rye`,
    ]);
    expect(getAsk(asksDir, a.id)?.answeredAt).toBe(at);
    expect(entryFor(a.id)?.applied?.ok).toBe(true);
  });

  it("shows an answer not yet applied, and a dry run changes nothing", () => {
    const a = ask();
    publish();
    expect(answer([a.id, "spelt"]).status).toBe(0);
    expect(fleet(["bakery"]).stdout).toMatch(
      new RegExp(
        `  not yet applied: answer to ${a.id} \\("spelt"\\) from mac-b \\(orchard, backlog\\) \\d+s ago`,
      ),
    );
    const s = step({ dryRun: true });
    expect(s.lines).toEqual([`fleet: would apply "spelt" to ${a.id} from mac-b (orchard, backlog)`]);
    expect(getAsk(asksDir, a.id)?.answeredAt).toBeNull();
    expect(entryFor(a.id)?.applied).toBeNull();
  });

  it("an unreadable answers file is one line and applies nothing", () => {
    const store = { read: () => '{"v":9}', write: () => null };
    expect(answersStep({ store, project: "bakery", asksDir, now: NOW })).toEqual({
      lines: ["fleet: bakery.answers.json: version 9, and this release reads v: 1; no answer applied"],
      applied: 0,
      marks: [],
    });
  });
});

// ---- the tick ----------------------------------------------------------------

describe("the tick's answers step", () => {
  useDispatchRepo();

  /** A stand-in home.ts: AWAY names the project's home elsewhere. */
  const homeOf = ({ away = false } = {}) => ({
    homeTick: () => ({
      name: "fictional",
      me: "mac-a",
      away: away ? { fictional: "mac-b" } : {},
      unknown: [],
      lines: [],
      blocked: away ? "fictional's home isn't here" : null,
      inboxWhy: null,
      state: {},
    }),
  });

  /** A stand-in fleet module: records each answers step's call; the digest step does nothing. */
  const fleetOf = () => {
    /** @type {any[]} */
    const calls = [];
    return {
      calls,
      targetOf: () => ({ store: { read: () => null, write: () => null }, project: "fictional" }),
      charterOf: () => null,
      digestOf: (/** @type {any} */ i) => i,
      digestStep: (/** @type {any} */ o) => ({ lines: [], state: o.state ?? {} }),
      answersStep: (/** @type {any} */ o) => {
        calls.push(o);
        return { lines: ["fleet: answer of a1 from mac-b: a1 answered: rye"], applied: 0, marks: [] };
      },
    };
  };

  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, fixtureEnv);
    cwd = process.cwd();
    process.chdir(fixtureMain);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  const tickWith = async (/** @type {Record<string, any>} */ opts) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const p = pathsOf(fixtureMain, fixtureEnv);
    return { p, lines: tick(p, { env: fixtureEnv, say: () => {}, ...opts }).lines };
  };

  it("with the home held, calls the step once with the asks folder and prints its lines", async () => {
    const f = fleetOf();
    const { p, lines } = await tickWith({ home: homeOf(), fleet: f });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatchObject({ project: "fictional", asksDir: p.asks, dryRun: false });
    expect(lines).toContain("fleet: answer of a1 from mac-b: a1 answered: rye");
  });

  it("with the home away, isn't called", async () => {
    const f = fleetOf();
    await tickWith({ home: homeOf({ away: true }), fleet: f });
    expect(f.calls).toHaveLength(0);
  });

  it("a throw is one fleet: line", async () => {
    const f = {
      ...fleetOf(),
      answersStep: () => {
        throw new Error("the answers broke");
      },
    };
    const { lines } = await tickWith({ home: homeOf(), fleet: f });
    expect(lines).toContain("fleet: the answers broke");
  });
});
