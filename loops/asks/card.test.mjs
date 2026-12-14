// The card module (card.ts, card-gate slice 4) on a files store in a temp dir: findCard,
// the section written and read back, the command in-process (rows and config injected) and
// run as a child process from a temp worktree, finding the asks folder by RISA_ASKS_DIR or
// the main checkout's.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { answerAsk, archiveAsks, createAsk, getAsk, listAsks, settleDue } from "./asks.mjs";
import { findCard, verifyCard } from "./card-gate.mjs";
import { cardCommand, cardSection, readCard, sectionOf, withCard } from "./card.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CARD = new URL("./card.ts", import.meta.url).pathname;
const T0 = Date.parse("2026-11-20T09:00:00Z");
const MIN = 60_000;
const DAY = 86_400_000;
const CONFIG = { paths: { plans: "plans" } };
const TEXT = `**Build:** the gate.

1. Mark the card.
2. Gate the finish.

**Won't do:** a fourth plan file.`;
const PRD = "# PRD: demo\n\n## Problem\n\nNo gate.\n\n## Decisions\n\n| a | b |\n";

let root, dir, wt;
beforeEach(() => {
  root = realpathSync(testTempDir("card-test-"));
  dir = join(root, "asks");
  wt = join(root, "wt");
  mkdirSync(join(wt, ".git"), { recursive: true });
  mkdirSync(join(wt, "plans"));
});

const question = (topic, extra = {}, at = T0) =>
  createAsk(dir, { kind: "question", topic, text: TEXT, now: at, ...extra });
const card = (topic, extra = {}, at = T0) => question(topic, { card: true, ...extra }, at);
const prdFile = (topic = "demo") => join(wt, "plans", `${topic}-prd.md`);

/** Run the command in WT on DIR; { code, out, err }. */
function run(args, { flags = [], backlog } = {}) {
  const out = [];
  const err = [];
  const code = cardCommand(args, {
    env: { RISA_ASKS_DIR: dir },
    cwd: wt,
    config: CONFIG,
    rows: () => [{ topic: "demo", flags }],
    ...(backlog ? { backlog } : {}),
    out: (s) => out.push(s),
    err: (s) => err.push(s),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("findCard (card-gate.mjs, which ask --card reads too)", () => {
  it("returns the newest marked ask of the topic, an archived one too", () => {
    const old = card("demo", {}, T0);
    answerAsk(dir, old.id, "Build it as carded", { now: T0 + MIN });
    question("demo", {}, T0 + 2 * MIN);
    card("other", {}, T0 + 3 * MIN);
    const newer = card("demo", {}, T0 + 4 * MIN);
    answerAsk(dir, newer.id, "Build it as carded", { now: T0 + 5 * MIN });
    archiveAsks(dir, { now: T0 + 3 * DAY });
    expect(getAsk(dir, newer.id).archived).toBe(true);
    expect(findCard(dir, "demo")?.id).toBe(newer.id);
  });

  it("finds nothing for a topic with only unmarked asks", () => {
    question("demo");
    expect(findCard(dir, "demo")).toBeNull();
  });
});

describe("cardSection and readCard", () => {
  it("round-trip the id, the state and a multi-paragraph text with a numbered list", () => {
    const ask = { id: "a12", kind: "question", topic: "demo", text: TEXT, askedAt: "", answer: 'Go "now"' };
    const prd = `${PRD}\n${cardSection(ask)}\n## Later\n\nmore\n`;
    expect(readCard(prd)).toEqual({ id: "a12", state: "answered", answer: 'Go "now"', text: TEXT });
    expect(readCard(`${PRD}\n${cardSection(ask, { unwaited: true })}`)).toEqual({
      id: "a12",
      state: "not waited",
      answer: null,
      text: TEXT,
    });
    expect(readCard(PRD)).toBeNull();
  });

  it("skip a quoted card in a four-backtick fence holding a three-backtick block, reading and replacing only the real one", () => {
    const real = cardSection({ id: "a3", text: "The real card.", answer: "Go" });
    const quoted = cardSection({ id: "a1", text: "A quoted card.", answer: "Example" });
    const example = `${PRD}\n\`\`\`\`markdown\n\`\`\`sh\nrisa card demo\n\`\`\`\n\n${quoted}\`\`\`\`\n\n`;
    const prd = `${example}${real}\n## Later\n\nmore\n`;
    expect(readCard(prd)).toMatchObject({ id: "a3", text: "The real card." });
    expect(sectionOf(prd)).toBe(real);
    const next = cardSection({ id: "a4", text: "The new card.", answer: "Go" });
    expect(withCard(prd, next)).toBe(`${example}${next}\n## Later\n\nmore\n`);
  });

  it("skip a quoted card in a tilde fence that a backtick line doesn't close", () => {
    const real = cardSection({ id: "a3", text: "The real card.", answer: "Go" });
    const quoted = cardSection({ id: "a1", text: "A quoted card.", answer: "Example" });
    const prd = `${PRD}\n~~~\n\`\`\`\n${quoted}~~~\n\n${real}`;
    expect(readCard(prd)).toMatchObject({ id: "a3" });
    expect(sectionOf(`${PRD}\n~~~\n\`\`\`\n${quoted}`)).toBeNull();
  });
});

describe("risa card", () => {
  it("writes the section into a PRD with none and replaces an older one, the rest byte for byte", () => {
    const first = card("demo");
    answerAsk(dir, first.id, "Build it as carded", { now: T0 + MIN });
    writeFileSync(prdFile(), PRD);
    expect(run(["demo"]).code).toBe(0);
    const once = readFileSync(prdFile(), "utf8");
    expect(once.startsWith(PRD)).toBe(true);
    expect(readCard(once)?.id).toBe(first.id);

    const tail = "\n## Out of scope\n\nNothing.\n";
    writeFileSync(prdFile(), once + tail);
    const second = card("demo", {}, T0 + 2 * MIN);
    answerAsk(dir, second.id, "Build it as carded", { now: T0 + 3 * MIN });
    expect(run(["demo"]).code).toBe(0);
    const twice = readFileSync(prdFile(), "utf8");
    expect(readCard(twice)?.id).toBe(second.id);
    expect(twice).toBe(`${PRD}\n${cardSection(getAsk(dir, second.id))}${tail}`);
  });

  it("files an answered card's later parts into its follow-on row, and exits 1 naming one it couldn't (RISA-2333)", () => {
    const text = `${TEXT}\n\nLater, if you want it (demo-later, held for your pick): a lamp timer; dimming.`;
    const c = card("demo", { text });
    answerAsk(dir, c.id, "Build it as carded", { now: T0 + MIN });
    writeFileSync(prdFile(), PRD);
    const calls = [];
    const backlog = (args) => {
      calls.push(args);
      if (args[0] === "list") return { status: 0, stdout: "[]", stderr: "" };
      if (args[2] === "dimming") return { status: 3, stdout: "look-alike: B-9", stderr: "" };
      return { status: 0, stdout: "filed B-5", stderr: "" };
    };
    const r = run(["demo"], { backlog });
    expect(r.code).toBe(1);
    expect(readCard(readFileSync(prdFile(), "utf8"))?.id).toBe(c.id);
    expect(calls[0].slice(0, 3)).toEqual(["prd", "add", "demo-later"]);
    expect(calls.filter((a) => a[0] === "add").map((a) => a[2])).toEqual(["a lamp timer", "dimming"]);
    expect(r.out).toContain("later: B-5 filed in demo-later: a lamp timer");
    expect(r.err).toMatch(
      /later parts not all filed in demo-later:\n {2}"dimming": not filed \(a look-alike exists/,
    );
  });

  it("counts a readable queued add and names an unreadable queue entry as skipped (RISA-2387)", () => {
    const repo = join(root, "repo");
    mkdirSync(join(repo, "plans"), { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    const queue = join(repo, ".loops", ".backlog-queue");
    mkdirSync(queue, { recursive: true });
    const argv = ["add", "feature", "a lamp timer", "--prd", "demo-later", "--status", "triaged"];
    writeFileSync(join(queue, "f1.json"), JSON.stringify({ n: 1, argv }));
    writeFileSync(join(queue, "f2.json"), "{ half an entr");
    const c = card("demo", { text: `${TEXT}\n\nLater, if you want it (demo-later): a lamp timer.` });
    answerAsk(dir, c.id, "Build it as carded", { now: T0 + MIN });
    writeFileSync(join(repo, "plans", "demo-prd.md"), PRD);
    const calls = [];
    const out = [];
    const err = [];
    const code = cardCommand(["demo"], {
      env: { RISA_ASKS_DIR: dir },
      cwd: repo,
      config: CONFIG,
      rows: () => [{ topic: "demo" }, { topic: "demo-later", flags: ["hold"] }],
      backlog: (args) => {
        calls.push(args);
        return { status: 0, stdout: args[0] === "list" ? "[]" : "filed B-5", stderr: "" };
      },
      out: (s) => out.push(s),
      err: (s) => err.push(s),
    });
    expect(code).toBe(0);
    expect(calls.filter((a) => a[0] === "add")).toEqual([]);
    expect(out.join("\n")).toContain('"a lamp timer" already queued for demo-later');
    expect(err).toHaveLength(1);
    expect(err[0]).toContain(join(queue, "f2.json"));
    expect(err[0]).toContain("skipped");
  });

  it("refuses with no card, naming what to run", () => {
    writeFileSync(prdFile(), PRD);
    const r = run(["demo"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("card demo --ask");
    expect(readFileSync(prdFile(), "utf8")).toBe(PRD);
  });

  it("refuses an unanswered card on a row without no-card-wait, and attaches one as not waited on a row with it", () => {
    writeFileSync(prdFile(), PRD);
    const c = card("demo", { unwaited: true });
    expect(run(["demo"]).code).toBe(1);
    expect(readFileSync(prdFile(), "utf8")).toBe(PRD);
    expect(run(["demo"], { flags: ["draft", "no-card-wait"] }).code).toBe(0);
    expect(readCard(readFileSync(prdFile(), "utf8"))).toMatchObject({ id: c.id, state: "not waited" });
  });

  it.each(["Steer: smaller", "Don't build it", "Stop here"])("refuses a card answered %s", (answer) => {
    writeFileSync(prdFile(), PRD);
    const c = card("demo");
    answerAsk(dir, c.id, answer, { now: T0 + MIN });
    expect(run(["demo"]).code).toBe(1);
    expect(readFileSync(prdFile(), "utf8")).toBe(PRD);
  });

  it("refuses a defaulted card", () => {
    writeFileSync(prdFile(), PRD);
    const c = card("demo");
    const file = join(dir, `${c.id}.json`);
    const ask = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      JSON.stringify({ ...ask, answer: "Build it", answeredAt: ask.askedAt, defaulted: true }),
    );
    expect(run(["demo"]).code).toBe(1);
  });

  it("finds and attaches a marked card archived after its answer", () => {
    writeFileSync(prdFile(), PRD);
    const c = card("demo");
    answerAsk(dir, c.id, "Build it as carded", { now: T0 + MIN });
    archiveAsks(dir, { now: T0 + 3 * DAY });
    expect(run(["demo"]).code).toBe(0);
    expect(readCard(readFileSync(prdFile(), "utf8"))?.id).toBe(c.id);
  });

  it("--ask attaches an answered unmarked question, archived too, leaving its file untouched", () => {
    writeFileSync(prdFile(), PRD);
    const q = question("earlier");
    answerAsk(dir, q.id, "Release it", { now: T0 + MIN });
    archiveAsks(dir, { now: T0 + 3 * DAY });
    const file = join(dir, "archive", `${q.id}.json`);
    const before = readFileSync(file, "utf8");
    expect(run(["demo", "--ask", q.id]).code).toBe(0);
    expect(readCard(readFileSync(prdFile(), "utf8"))).toMatchObject({ id: q.id, answer: "Release it" });
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("--ask refuses an unanswered or a defaulted question", () => {
    writeFileSync(prdFile(), PRD);
    const open = question("demo");
    expect(run(["demo", "--ask", open.id]).code).toBe(1);
    const late = question("demo", { options: ["Yes", "No"], recommended: "Yes", defaults: true, waitMin: 1 });
    settleDue(dir, { now: T0 + 2 * MIN });
    expect(getAsk(dir, late.id).defaulted).toBe(true);
    expect(run(["demo", "--ask", late.id]).code).toBe(1);
    expect(readFileSync(prdFile(), "utf8")).toBe(PRD);
  });

  it("--ask attaches an unanswered --no-wait card as not waited only on a no-card-wait row (RISA-2453)", () => {
    writeFileSync(prdFile(), PRD);
    const flagged = { flags: ["draft", "no-card-wait"] };
    const waited = card("demo");
    expect(run(["demo", "--ask", waited.id], flagged).code).toBe(1);
    const c = card("demo", { unwaited: true }, T0 + MIN);
    expect(run(["demo", "--ask", c.id]).code).toBe(1);
    expect(readFileSync(prdFile(), "utf8")).toBe(PRD);
    expect(run(["demo", "--ask", c.id], flagged).code).toBe(0);
    expect(readCard(readFileSync(prdFile(), "utf8"))).toMatchObject({ id: c.id, state: "not waited" });
  });

  it("--show prints the section, or exits 1 with none", () => {
    writeFileSync(prdFile(), PRD);
    expect(run(["demo", "--show"]).code).toBe(1);
    const c = card("demo");
    answerAsk(dir, c.id, "Build it as carded", { now: T0 + MIN });
    run(["demo"]);
    const r = run(["demo", "--show"]);
    expect(r.code).toBe(0);
    expect(`${r.out}\n`).toBe(cardSection(getAsk(dir, c.id)));
  });
});

describe("risa card --answered (RISA-2183)", () => {
  const cardFile = (text = TEXT) => {
    const f = join(root, "card.md");
    writeFileSync(f, text);
    return f;
  };
  const asks = () => listAsks(dir, { all: true });

  it("files the tab's card answered with the user's words and attaches it, which the gate accepts", () => {
    writeFileSync(prdFile(), PRD);
    const r = run(["demo", "--answered", "Build it as carded", "--text-file", cardFile(`${TEXT}\n`)]);
    expect(r.code).toBe(0);
    expect(asks()).toHaveLength(1);
    const [ask] = asks();
    expect(ask).toMatchObject({ card: true, topic: "demo", text: TEXT, answer: "Build it as carded" });
    expect(ask.settled).toBeUndefined();
    const prd = readFileSync(prdFile(), "utf8");
    expect(readCard(prd)).toMatchObject({ id: ask.id, state: "answered", text: TEXT });
    expect(verifyCard(prd, { dir, topic: "demo" }).ok).toBe(true);
  });

  it.each([
    ["no-go words", ["--answered", "Stop here", "--text-file", "FILE"], 1],
    ["empty words", ["--answered", "  ", "--text-file", "FILE"], 1],
    ["an empty file", ["--answered", "Go", "--text-file", "EMPTY"], 1],
    ["a missing file", ["--answered", "Go", "--text-file", "nope.md"], 1],
    ["no --text-file", ["--answered", "Go"], 2],
    ["--ask", ["--answered", "Go", "--text-file", "FILE", "--ask", "a1"], 2],
    ["--show", ["--answered", "Go", "--text-file", "FILE", "--show"], 2],
  ])("refuses %s, filing no ask and writing no section", (_, args, code) => {
    writeFileSync(prdFile(), PRD);
    const file = cardFile();
    const empty = join(root, "empty.md");
    writeFileSync(empty, "\n");
    const argv = args.map((a) => (a === "FILE" ? file : a === "EMPTY" ? empty : a));
    expect(run(["demo", ...argv]).code).toBe(code);
    expect(asks()).toEqual([]);
    expect(readFileSync(prdFile(), "utf8")).toBe(PRD);
  });

  it("files the card's later parts once, as --ask does", () => {
    writeFileSync(prdFile(), PRD);
    const text = `${TEXT}\n\nLater, if you want it (demo-later, held for your pick): a lamp timer; dimming.`;
    const calls = [];
    const backlog = (args) => {
      calls.push(args);
      return { status: 0, stdout: args[0] === "list" ? "[]" : "filed B-5", stderr: "" };
    };
    const r = run(["demo", "--answered", "Build it as carded", "--text-file", cardFile(text)], { backlog });
    expect(r.code).toBe(0);
    expect(calls.filter((a) => a[0] === "add").map((a) => a[2])).toEqual(["a lamp timer", "dimming"]);
  });
});

describe("risa card as a child process", () => {
  /** A main checkout with a worktree; the PRD in the worktree under the sample config's plans folder. */
  function checkout() {
    const main = join(root, "main");
    const git = (/** @type {string[]} */ args, cwd = main) =>
      execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });
    mkdirSync(main);
    git(["init", "-q", "-b", "main"]);
    writeFileSync(join(main, "README.md"), "demo\n");
    git(["add", "."]);
    git(["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "init"]);
    const tree = join(root, "tree");
    git(["worktree", "add", "-q", "-b", "plan/demo", tree]);
    const plans = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).paths.plans;
    mkdirSync(join(tree, plans), { recursive: true });
    writeFileSync(join(tree, plans, "demo-prd.md"), PRD);
    return { main, tree, prd: join(tree, plans, "demo-prd.md") };
  }

  const child = (/** @type {string} */ cwd, /** @type {Record<string, string>} */ extra) => {
    const { RISA_ASKS_DIR: _a, ...env } = process.env;
    return runGroup(process.execPath, [CARD, "demo"], {
      cwd,
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: SAMPLE_CONFIG, ...extra },
      limit: 60,
    });
  };

  it("finds the card in RISA_ASKS_DIR, and with it unset in the main checkout's folder", () => {
    const { main, tree, prd } = checkout();
    const c = card("demo");
    answerAsk(dir, c.id, "Build it as carded", { now: T0 + MIN });
    const r = child(tree, { RISA_ASKS_DIR: dir });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(readCard(readFileSync(prd, "utf8"))?.id).toBe(c.id);

    writeFileSync(prd, PRD);
    dir = join(main, ".loops", ".asks");
    question("demo");
    const m = card("demo", {}, T0 + MIN);
    answerAsk(dir, m.id, "Build it as carded", { now: T0 + 2 * MIN });
    const u = child(tree, {});
    expect(u.stderr).toBe("");
    expect(u.status).toBe(0);
    expect(readCard(readFileSync(prd, "utf8"))?.id).toBe(m.id);
  });
});
