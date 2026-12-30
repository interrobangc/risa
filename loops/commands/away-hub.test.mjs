// Away mode on a real hub (away.ts and fleet-verbs.ts, RISA-5788): a card is found though no digest of its project
// is out, and the session named to accept cards answers one filed since the digest, from another project's checkout.
// The fronts and their hub calls run in this process, one accepted card as a process of its own.
// Every project, session and card is fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inProcHub } from "../../backlog/test-hub-inproc.mjs";
import { asksDirOf, createAsk, getAsk, listAsks } from "../attention/door.ts";
import { ON_HUB } from "../attention/asks-store.ts";
import { AS_CARDED } from "../planning/door.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { nextAway, setAway } from "../sessions/door.ts";
import { hubCall } from "../store/hub.ts";
import { GIT_IDENTITY } from "../test-support/git-init.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { runGroup, removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { awayCommand } from "./away.ts";

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../../backlog/test-backlog-inproc.mjs");
afterAll(inProcHub());

const ATTENTION = new URL("../attention/door.ts", import.meta.url).href;
const FLEET = new URL("./fleet-front.ts", import.meta.url).pathname;
const ASK = new URL("./ask-front.ts", import.meta.url).pathname;
const CARD = new URL("./card.ts", import.meta.url).pathname;
const root = tempDir("away-hub-");
const main = join(root, "bakery");
/** @type {Record<string, any>} */ let env;
/** @type {() => Promise<void>} */ let drop;
const hub = (/** @type {string} */ op, /** @type {any} */ args = {}) =>
  hubCall(op, args, { env: { ...process.env, ...env } });
const at = new Date().toISOString();
const digest = (/** @type {string} */ project, /** @type {Record<string, any>} */ more = {}) =>
  hub("records.put", {
    kind: "digest",
    key: project,
    record: { v: 1, project, machine: "larder", at, asks: [], ...more },
    at,
  });
const card = (/** @type {string} */ project) =>
  hub("asks.create", {
    project,
    machine: "larder",
    ask: {
      kind: "question",
      card: true,
      askedAt: at,
      topic: "pears-0",
      text: "Card",
      options: [AS_CARDED, "Steer"],
    },
  }).id;
/** FRONT with ARGS in this process, under ENV alone. */
const run = async (
  /** @type {string} */ front,
  /** @type {string[]} */ args,
  /** @type {Record<string, any>} */ given,
  cwd = main,
) => {
  const { status, out, err } = await runInProc(front, args, { cwd, env: given });
  return { status, stdout: out, stderr: err };
};
let runs = 0;
/** `fleet ARGS`: the digests a run read are remembered in this process by the store's folder, so each has its own. */
const fleet = (/** @type {string[]} */ args, given = env) =>
  run(FLEET, ["--main", main, ...args], { ...given, RISA_INBOX_STORE: join(root, `clones-${++runs}`) });

/** The answers waiting for PROJECT applied to its asks, all on the hub, as its dispatcher's tick does. */
function applyIn(/** @type {string} */ project) {
  const asksDir = join(root, project, ".loops", ".asks");
  mkdirSync(asksDir, { recursive: true });
  writeFileSync(join(asksDir, ON_HUB), "");
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(join(root, project, "risa.json"), JSON.stringify({ ...sample, name: project }));
  const code = `const { answersStep } = await import(${JSON.stringify(ATTENTION)});
    console.log(JSON.stringify(answersStep(${JSON.stringify({ project, asksDir })})));`;
  const r = runGroup("node", ["--input-type=module", "-e", code], { encoding: "utf8", env });
  expect(r.status, r.stderr).toBe(0);
  expect(JSON.parse(r.stdout), r.stdout).toMatchObject({ applied: 1 });
}

/** Away mode ON, its cards given to bakery's backlog session, or off. */
function awayOn(on = true) {
  const now = new Date().toISOString();
  const by = { machine: "galley", project: "bakery", session: "backlog" };
  const cards = on ? { project: "bakery", session: "backlog" } : null;
  const record = { on, since: now, by, why: null, cards, at: now };
  hub("records.put", { kind: "away-mode", key: "fleet", record, at: now });
}

beforeAll(async () => {
  const at = await freshHub(join(root, "hub"));
  drop = at.drop;
  const remote = join(root, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }),
  );
  writeFileSync(join(sessions, "backlog.json"), JSON.stringify({ kind: "backlog", pid: 4242 }));
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
  env = toolChildEnv({
    ...GIT_IDENTITY,
    PATH: process.env.PATH ?? "",
    HOME: join(root, "home"),
    RISA_MACHINE_CONFIG: machine,
    RISA_MACHINE_NAME: "galley",
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: "backlog",
    RISA_SESSION_PID: "4242",
    RISA_HUB_URL: at.url,
  });
});
afterAll(async () => {
  await drop?.();
  removeTemp(root);
});

it("sends a card of a project with no digest, and takes its acceptor's answer before a digest lists it", async () => {
  const id = card("orchard");
  /** @type {string[][]} */
  const [sent, err] = [[], []];
  const code = await awayCommand(["on", "--cards", "backlog"], {
    main,
    env,
    cwd: main,
    out: () => {},
    err: (l) => void err.push(l),
    given: {
      machines: () => [],
      sleep: async () => {},
      sender: async () => (_, text) => {
        sent.push(text);
        return null;
      },
    },
  });
  expect(code).toBe(0);
  // Bakery's own asks are still files: that is said.
  expect(err.join("\n")).toMatch(/on the hub yet: bakery/);
  expect(sent.join("\n")).toContain(`fleet answer orchard ${id} "${AS_CARDED}"`);

  const steer = await fleet(["answer", "orchard", id, "Steer"]);
  expect(steer.status, steer.stderr).toBe(1);
  expect(hub("asks.get", { project: "orchard", id }).ask.answer).toBeUndefined();
  const taken = runGroup("node", [FLEET, "--main", main, "answer", "orchard", id, AS_CARDED], {
    encoding: "utf8",
    env,
  });
  expect(taken.status, taken.stderr).toBe(0);
  const { answers } = hub("answers.list", { project: "orchard" }).orchard;
  expect(answers).toHaveLength(1);
  const acceptedBy = { project: "bakery", session: "backlog" };
  expect(answers[0]).toMatchObject({ id, acceptedBy });

  // Applied by orchard's own dispatcher, the ask itself says both.
  applyIn("orchard");
  expect(hub("asks.get", { project: "orchard", id }).ask).toMatchObject({ answer: AS_CARDED, acceptedBy });
});

it("leaves a card the user has answered, not applied yet, to the user's answer", async () => {
  awayOn();
  const id = card("orchard");
  digest("orchard", {
    asks: [{ id, kind: "question", card: true, askedAt: at, options: [AS_CARDED, "Steer"] }],
  });
  // No session: the user's own terminal.
  const own = { ...env };
  for (const k of ["RISA_SESSION_NAME", "RISA_SESSION_PID"]) delete own[k];
  const said = await fleet(["answer", "orchard", id, "Steer"], {
    ...own,
    RISA_NO_SESSION: "1",
    RISA_SESSIONS_DIR: join(root, "none"),
  });
  expect(said.status, said.stderr).toBe(0);
  const late = await fleet(["answer", "orchard", id, AS_CARDED]);
  expect(late.stderr).toMatch(/already waits to be applied/);
  const filed = hub("answers.list", { project: "orchard" }).orchard.answers.filter(
    (/** @type {any} */ e) => e.id === id,
  );
  expect(filed.map((/** @type {any} */ e) => e.reply)).toEqual(["Steer"]);
  expect(hub("asks.get", { project: "orchard", id }).ask.answer).toBeUndefined();
});

it("in its own project the named session's answer waits behind the user's too, and never takes another ask of the id", async () => {
  awayOn();
  const dir = asksDirOf(main, {});
  const { id } = createAsk(dir, {
    kind: "question",
    topic: "pears-0",
    text: "Card",
    options: [AS_CARDED, "Steer"],
    card: true,
  });
  const accept = () => run(ASK, ["answer", id, "1"], { ...env, RISA_ASKS_DIR: dir });
  const first = await accept();
  expect(first.status, first.stderr).toBe(0);
  // Filed, for the dispatcher to apply: a second finds it there, as it would the user's.
  expect(getAsk(dir, id)?.answeredAt).toBeNull();
  expect(hub("answers.list", { project: "bakery" }).bakery.answers).toMatchObject([
    { id, acceptedBy: { project: "bakery", session: "backlog" } },
  ]);
  expect((await accept()).stderr).toMatch(/already waits to be applied/);

  // An older release's digest names a card by an id that another card has on the hub.
  const taken = card("orchard");
  const old = {
    id: taken,
    kind: "question",
    askedAt: "2026-11-30T09:00:00.000Z",
    options: [AS_CARDED, "Steer"],
  };
  digest("orchard", { asks: [old] });
  expect((await fleet(["answer", "orchard", taken, AS_CARDED])).status).toBe(1);
});

it("answers another project's asks from the main chat by the same rules, in that project's queue, and ends none", async () => {
  const file = join(main, "risa.json");
  const before = readFileSync(file, "utf8");
  const config = JSON.parse(before);
  writeFileSync(file, JSON.stringify({ ...config, tool: { ...config.tool, self: true } }));
  try {
    awayOn();
    digest("orchard", { shared: true });
    const ask = (/** @type {string[]} */ args, more = {}) =>
      run(ASK, args, { ...env, RISA_CONFIG: file, RISA_ASKS_DIR: asksDirOf(main, {}), ...more });
    const answer = (/** @type {string} */ id, /** @type {string} */ reply, more = {}) =>
      ask(["answer", `orchard/${id}`, reply], more);
    const ofOrchard = (/** @type {string} */ id) => hub("asks.get", { project: "orchard", id }).ask;
    const queued = (/** @type {string} */ project, /** @type {string} */ id) =>
      (hub("answers.list", { project })[project]?.answers ?? []).filter(
        (/** @type {any} */ e) => e.id === id,
      );
    const acceptedBy = { project: "bakery", session: "backlog" };

    // A card: the named session's build waits in orchard's queue, behind any answer of the user's there.
    const id = card("orchard");
    const bakerys = hub("answers.list", { project: "bakery" }).bakery?.answers.length ?? 0;
    expect((await answer(id, "Steer")).status).toBe(1);
    expect(queued("orchard", id)).toEqual([]);
    const taken = await answer(id, "1");
    expect(taken.status, taken.stderr).toBe(0);
    expect(taken.stdout).toContain(`orchard/${id} accepted: ${AS_CARDED}`);
    expect(ofOrchard(id).answeredAt ?? null).toBeNull();
    expect(queued("orchard", id)).toMatchObject([{ reply: "1", acceptedBy }]);
    expect(hub("answers.list", { project: "bakery" }).bakery?.answers.length ?? 0).toBe(bakerys);
    expect((await answer(id, "1")).stderr).toMatch(/already waits to be applied/);

    // Another backlog session of the main project isn't the one named for cards.
    const sessions = join(main, ".loops", ".sessions");
    writeFileSync(join(sessions, "backlog-pears.json"), JSON.stringify({ kind: "backlog", pid: 4343 }));
    const extra = { RISA_SESSION_NAME: "backlog-pears", RISA_SESSION_PID: "4343" };
    const other = card("orchard");
    const refused = await answer(other, "1", extra);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/away mode/);
    expect(queued("orchard", other)).toEqual([]);
    expect(ofOrchard(other).answeredAt ?? null).toBeNull();

    // Any other question says which session answered it, and one that waits for the user isn't dismissed.
    const ripe = { kind: "question", askedAt: at, topic: "pears-0", text: "Ripe?", options: ["yes", "no"] };
    const plain = hub("asks.create", { project: "orchard", machine: "larder", ask: ripe }).id;
    const done = await ask(["asks", "--done", `orchard/${plain}`]);
    expect(done.status).toBe(1);
    expect(done.stderr).toMatch(/away mode is on/);
    expect(ofOrchard(plain).doneAt ?? null).toBeNull();
    const said = await answer(plain, "1");
    expect(said.status, said.stderr).toBe(0);
    expect(ofOrchard(plain)).toMatchObject({ answer: "yes", awayBy: acceptedBy });
  } finally {
    writeFileSync(file, before);
  }
});

it("goes on, on again, off and off again on the hub's one row, each seen by the view, and never over another's", async () => {
  const run = async (/** @type {string[]} */ ...args) => {
    /** @type {string[]} */
    const said = [];
    const say = (/** @type {string} */ l) => void said.push(l);
    const given = { machines: () => [], sleep: async () => {} };
    expect(
      await awayCommand(args, { main, env, cwd: main, out: say, err: say, given }),
      said.join("\n"),
    ).toBe(0);
    return said.join("\n");
  };
  const view = async () => JSON.parse(await run("--json"));
  /** The row after an off, and after an off again: written anew, off since the first. */
  const twiceOff = async () => {
    await run("off");
    const once = await view();
    expect(once).toMatchObject({ on: false, unread: null });
    await run("off");
    const twice = await view();
    expect(twice).toEqual({ ...once, at: expect.any(String) });
    expect(Date.parse(twice.at)).toBeGreaterThan(Date.parse(once.at));
  };
  await twiceOff();

  await run("on", "--why", "to the market");
  const { unread, ...first } = await view();
  expect([unread, first.on, first.why]).toEqual([null, true, "to the market"]);
  await run("on", "--why", "still there");
  const second = await view();
  expect(second).toMatchObject({ on: true, why: "still there", since: first.since });
  expect(Date.parse(second.at)).toBeGreaterThan(Date.parse(first.at));

  // Made from the row before: another has come between, and stays.
  expect(setAway(nextAway(first, { on: false, by: first.by }), first, { env })).toBe(false);
  expect(await view()).toEqual(second);
  await twiceOff();
});

it("queues the acceptor's build of a card of its own, and nothing for its settle (RISA-5823)", async () => {
  awayOn();
  const dir = asksDirOf(main, {});
  const { id } = createAsk(dir, {
    kind: "question",
    card: true,
    topic: "plums-0",
    text: "Card",
    options: [AS_CARDED, "Steer"],
  });
  const answer = (/** @type {string[]} */ ...more) =>
    run(ASK, ["answer", id, AS_CARDED, ...more], {
      ...env,
      RISA_CONFIG: join(main, "risa.json"),
      RISA_ASKS_DIR: dir,
    });
  const queued = () =>
    (hub("answers.list", { project: "bakery" }).bakery?.answers ?? []).filter(
      (/** @type {any} */ a) => a.id === id,
    );
  const settled = await answer("--settled");
  expect(settled.status, settled.stderr).toBe(1);
  expect(queued()).toEqual([]);
  const taken = await answer();
  expect(taken.status, taken.stderr).toBe(0);
  expect(queued()).toHaveLength(1);
  expect(getAsk(dir, id)).toMatchObject({ answeredAt: null });
});

describe("a lead whose launch no record has (RISA-1427)", async () => {
  const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  /** The env of a headless launch under a lead's name, which matches no record. */
  const unmatched = () => {
    const { RISA_SESSION_PID: _pid, ...rest } = env;
    return { ...rest, RISA_SESSION_NAME: "lead-ovens", RISA_SESSION_ID: "launch-unknown" };
  };

  it.each([true, false])("answers no card by any of the three commands, away mode on: %s", async (on) => {
    awayOn(on);
    const asks = join(root, `asks-${on}`);
    const own = createAsk(asks, {
      kind: "question",
      topic: "pears-0",
      text: "Card",
      options: [AS_CARDED, "Steer"],
      card: true,
    });
    const theirs = card("orchard");
    const wt = join(root, `wt-${on}`);
    const file = join(wt, SAMPLE.paths.plans, "pears-0-prd.md");
    mkdirSync(dirname(file), { recursive: true });
    runGroup("git", ["init", "-q", wt]);
    const prd = "# PRD: pears-0\n\n## Problem\n\nNo pears.\n\n## Decisions\n\n| a | b |\n";
    writeFileSync(file, prd);
    writeFileSync(join(wt, "card.md"), "**Build:** the pears.\n\n1. Poach them.\n");

    const asLead = { ...unmatched(), RISA_ASKS_DIR: asks, RISA_CONFIG: join(main, "risa.json") };
    const said = ["--said", "bake them"];
    const card1 = ["pears-0", "--answered", AS_CARDED, "--text-file", join(wt, "card.md")];
    const tried = [
      await run(ASK, ["answer", own.id, "1", ...said], asLead),
      await run(CARD, card1, asLead, wt),
      await fleet(["answer", "orchard", theirs, AS_CARDED, ...said], asLead),
    ];
    for (const { status, stderr } of tried) {
      expect(status, stderr).toBe(1);
      expect(stderr).toContain("lead-ovens is a lead, which never answers a card");
    }
    // Nothing was answered, nor a card filed as answered.
    expect(listAsks(asks, { all: true }).map((a) => [a.id, a.answeredAt])).toEqual([[own.id, null]]);
    expect(readFileSync(file, "utf8")).toBe(prd);
    const queued = hub("answers.list", { project: "orchard" }).orchard?.answers ?? [];
    expect(queued.filter((/** @type {any} */ e) => e.id === theirs)).toEqual([]);
  });
});
