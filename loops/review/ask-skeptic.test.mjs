// `risa ask --evidence` and `--reworded` (ask-skeptic.ts): the question filed past a skeptic the
// command runs itself, a stand-in `claude` whose answer each test sets. Filing runs in this process
// (`ask`: the function ask-front.ts calls); `asked` runs the command itself, for how it ends.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { describe as roleGets } from "../roles/door.ts";
import { makeRepo, sampleData } from "../sample-project/repo.mjs";
import { askHere } from "../test-support/ask-here.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { alive, removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { asksDirOf } from "../attention/door.ts";
import { listMessages, ownMailbox } from "../messaging/door.ts";
import { noteOutage } from "../providers/door.ts";
import { fileAsk } from "../commands/ask-filing.ts";
import { readAnswer } from "./ask-skeptic.ts";
import { recordVerdict } from "./records.ts";

const ASK = fileURLToPath(new URL("../commands/ask-front.ts", import.meta.url));

// Answers $FAKE_ANSWER, then says so with its pid in $FAKE_ARGV.answered; keeps its argv and, with FAKE_HANG, hangs beside a child of its own.
const FAKE = `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
if (argv[0] !== "-p") { process.stdout.write("[]"); process.exit(0); }
fs.writeFileSync(process.env.FAKE_ARGV, JSON.stringify(argv));
if (process.env.FAKE_EXIT) process.exit(Number(process.env.FAKE_EXIT));
if (process.env.FAKE_HANG) {
  const c = require("node:child_process").spawn("sleep", ["300"], { stdio: "inherit" });
  fs.writeFileSync(process.env.FAKE_ARGV + ".pids", process.pid + " " + c.pid);
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
} else process.stdout.write(process.env.FAKE_ANSWER, () => {
  fs.writeFileSync(process.env.FAKE_ARGV + ".new", String(process.pid));
  fs.renameSync(process.env.FAKE_ARGV + ".new", process.env.FAKE_ARGV + ".answered");
});
`;

const ITEM = "\n### SAM-1 · bug · The gate sticks\n\n- status: triaged\n- prd:\n- owner:\n- commit:\n";

let root, repo, asks, skeptics, env;
beforeAll(() => {
  root = tempDir("ask-skeptic-");
  repo = join(root, "repo");
  makeRepo(repo, { files: { ...sampleData(), "work/backlog.md": `# Backlog\n\n## Items\n${ITEM}` } });
  mkdirSync(join(root, "bin"));
  const noted = '#!/bin/sh\necho "$2" >> "$NOTED"\n';
  for (const [name, text] of Object.entries({ claude: FAKE, osascript: "#!/bin/sh\n", noted })) {
    writeFileSync(join(root, "bin", name), text);
    chmodSync(join(root, "bin", name), 0o755);
  }
  // The skeptic on the default program, by the machine's entry: these cases are the filing's. One below
  // names nothing, and gets the other program's reviewer.
  writeFileSync(
    join(root, "machine.json"),
    JSON.stringify({ repos: [], agents: { skeptic: { cli: "claude" } } }),
  );
  writeFileSync(join(root, "machine-plain.json"), JSON.stringify({ repos: [] }));
  // A stand-in for the other program: its arguments kept, its answer in the last-message file.
  writeFileSync(
    join(root, "bin", "codex"),
    `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
fs.writeFileSync(process.env.FAKE_ARGV, JSON.stringify(argv));
if (process.env.FAKE_CODEX_SAYS) { fs.writeSync(2, process.env.FAKE_CODEX_SAYS + "\\n"); if (process.env.FAKE_CODEX_KILLED) process.kill(process.pid, "SIGKILL"); process.exit(1); }
fs.writeFileSync(argv[argv.indexOf("--output-last-message") + 1], process.env.FAKE_ANSWER);
`,
  );
  chmodSync(join(root, "bin", "codex"), 0o755);
  writeFileSync(join(root, "evidence.md"), "The gate (SAM-1) sticks in rain; so may SAM-99.\n");
});
afterAll(() => removeTemp(root));
let n = 0;
beforeEach(() => {
  const dir = join(root, `case-${++n}`);
  for (const d of ["asks", "skeptic", "sessions", "tmp"]) mkdirSync(join(dir, d), { recursive: true });
  asks = join(dir, "asks");
  skeptics = join(dir, "skeptic");
  env = {
    ...process.env,
    PATH: `${join(root, "bin")}${delimiter}${process.env.PATH}`,
    TMPDIR: join(dir, "tmp"),
    RISA_CONFIG: join(repo, "risa.json"),
    RISA_CLAUDE_BIN: "",
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_ASKS_DIR: asks,
    RISA_SKEPTIC_DIR: skeptics,
    RISA_SESSIONS_DIR: join(dir, "sessions"),
    RISA_ACCOUNT_STATE: join(dir, "account.json"),
    FAKE_ARGV: join(dir, "argv.json"),
  };
  for (const k of ["RISA_SESSION", "RISA_SESSION_NAME", "RISA_ASK_NOTIFY"]) delete env[k];
});

const ON_GATE = ["--topic", "gate", "--option", "Oil it", "--option", "Swap it"];
/** `ask` on topic `gate` with ARGS, the skeptic answering ANSWER, as a command of its own. */
const asked = (answer, args, more = {}) =>
  runGroup(process.execPath, [ASK, "ask", ...ON_GATE, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...env, FAKE_ANSWER: answer, ...more },
  });
/** The same in this process, under that environment and folder: the result as `asked` gives it. */
const ask = (answer, args, more = {}) =>
  askHere(() => fileAsk([...ON_GATE, ...args], async () => {}), {
    env: { ...env, FAKE_ANSWER: answer, ...more },
    cwd: repo,
  });
const EVIDENCED = () => ["--question", "Fix the gate?", "--evidence", join(root, "evidence.md")];
const DEFAULTS = ["--recommend", "Oil it", "--defaults"];
const withEvidence = (answer, args = DEFAULTS, more) => ask(answer, [...EVIDENCED(), ...args], more);
const stored = (dir, id) =>
  existsSync(join(dir, `${id}.json`)) ? JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")) : null;
const filed = () => stored(asks, "a1");
const recorded = (id = "s1") => stored(skeptics, id);
const ran = () => existsSync(env.FAKE_ARGV);
const nothing = () => expect([filed(), recorded()]).toEqual([null, null]);

describe("ask --evidence", () => {
  it("files the question on ask, past a skeptic that saw the question and the items named", () => {
    const r = asked("ask\nIt costs money.\n", [...EVIDENCED(), ...DEFAULTS]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.split("\n")[0]).toBe("a1");
    expect(filed()).toMatchObject({ recommended: "Oil it", skeptic: { id: "s1", verdict: "ask" } });
    expect(filed().answer ?? null).toBeNull();
    const argv = JSON.parse(readFileSync(env.FAKE_ARGV, "utf8"));
    expect(argv[argv.indexOf("--agent") + 1]).toBe("risa-skeptic");
    const brief = argv.at(-1);
    for (const text of ["Fix the gate?", "- Swap it", "sticks in rain", "The gate sticks"])
      expect(brief).toContain(text);
    expect(brief).toMatch(/## The item SAM-99\n\nIt couldn't be read/);
  });

  it("with nothing set, asks the other program's reviewer, as the skeptic role with the topic's flags", async () => {
    const r = await withEvidence("ask\nIt costs money.\n", [], {
      RISA_MACHINE_CONFIG: join(root, "machine-plain.json"),
    });
    expect(r.status, r.stderr).toBe(0);
    const argv = JSON.parse(readFileSync(env.FAKE_ARGV, "utf8"));
    expect(argv[0]).toBe("exec");
    expect(argv[argv.indexOf("-m") + 1]).toBe(roleGets("skeptic", { when: "job" }).reviewers[0].model);
    expect(argv[argv.indexOf("--sandbox") + 1]).toBe("read-only");
    // A question with no recommendation waits for the user.
    expect(recorded()).toMatchObject({ verdict: "ask", askerClass: "waits" });
  });

  it("with that program out, asks the next reviewer and files the question; the user and the coordinator hear once an outage", async () => {
    const plain = { RISA_MACHINE_CONFIG: join(root, "machine-plain.json") };
    const out = { ...plain, FAKE_CODEX_SAYS: "Error: Not logged in. Run `codex login`." };
    const all = () =>
      readdirSync(asks)
        .filter((f) => /^a\d+\.json$/.test(f))
        .map((f) => JSON.parse(readFileSync(join(asks, f), "utf8")));
    const of = (/** @type {string} */ kind) => all().filter((a) => a.kind === kind);
    const mail = () => listMessages(ownMailbox(repo, env)).filter((m) => m.text.includes("logged out"));
    const before = mail().length;
    const { model } = roleGets("skeptic", { when: "job" }).reviewers[1];
    for (const n of [1, 2]) {
      const r = await withEvidence("ask\nIt costs money.\n", undefined, out);
      expect(r.status, r.stderr).toBe(0);
      expect(recorded(`s${n}`)).toMatchObject({ verdict: "ask", model });
      expect(of("question")).toHaveLength(n);
      expect(of("report")).toHaveLength(1);
      expect(mail()).toHaveLength(before + 1);
    }
    expect(of("report")[0].text).toContain(model);
    // It answers again: the checks are back on it, and the next outage is news.
    expect((await withEvidence("ask\nIt costs money.\n", undefined, plain)).status).toBe(0);
    expect(recorded("s3").model).toBe(roleGets("skeptic", { when: "job" }).reviewers[0].model);
    expect(of("report")).toHaveLength(1);
    expect((await withEvidence("ask\nIt costs money.\n", undefined, out)).status).toBe(0);
    expect(of("report")).toHaveLength(2);
  });

  it("tells the user and the coordinator once of a model that keeps failing for a reason nobody knows (RISA-5459)", async () => {
    const plain = { RISA_MACHINE_CONFIG: join(root, "machine-plain.json") };
    const refused = { ...plain, FAKE_CODEX_SAYS: "ERROR: unexpected status 403 Forbidden: no such model" };
    const reports = () =>
      readdirSync(asks)
        .filter((f) => /^a\d+\.json$/.test(f))
        .map((f) => JSON.parse(readFileSync(join(asks, f), "utf8")))
        .filter((a) => a.kind === "report");
    const mail = () => listMessages(ownMailbox(repo, env)).filter((m) => m.text.includes("status 403"));
    const before = mail().length;
    const { model } = roleGets("skeptic", { when: "job" }).reviewers[0];
    for (const told of [0, 0, 1, 1]) {
      await expect(withEvidence("ask\nIt costs money.\n", undefined, refused)).rejects.toThrow("status 403");
      expect(reports()).toHaveLength(told);
      expect(mail()).toHaveLength(before + told);
    }
    expect(reports()[0].text).toContain(model);
    // Once it answered, its failures are counted anew.
    expect((await withEvidence("ask\nIt costs money.\n", undefined, plain)).status).toBe(0);
    await expect(withEvidence("ask\nIt costs money.\n", undefined, refused)).rejects.toThrow("status 403");
    expect(reports()).toHaveLength(1);
  });

  it("tells the user of an outage whose teller died before it told", async () => {
    const out = {
      RISA_MACHINE_CONFIG: join(root, "machine-plain.json"),
      FAKE_CODEX_SAYS: "Error: Not logged in. Run `codex login`.",
    };
    const reports = () =>
      readdirSync(asks).filter(
        (f) => /^a\d+\.json$/.test(f) && JSON.parse(readFileSync(join(asks, f), "utf8")).kind === "report",
      ).length;
    const notes = join(dirname(env.RISA_ACCOUNT_STATE), "program-outages");
    const mail = () => listMessages(ownMailbox(repo, env)).filter((m) => m.text.includes("logged out"));
    const before = mail().length;
    noteOutage({ ...env }, "codex", "Codex is logged out");
    const [note] = readdirSync(notes);
    const left = readFileSync(join(notes, note), "utf8");
    // The second time its teller had told of it, and died before it marked that.
    for (const _ of [1, 2]) {
      writeFileSync(join(notes, note), left);
      const old = new Date(Date.now() - 600_000);
      utimesSync(join(notes, note), old, old);
      expect((await withEvidence("ask\nIt costs money.\n", undefined, out)).status).toBe(0);
      expect(reports()).toBe(1);
      expect(mail()).toHaveLength(before + 1);
      expect(JSON.parse(readFileSync(join(notes, note), "utf8")).told).toBe(true);
    }
    // Left unmarked for longer than a done message is kept, it may have been sent: the user alone is told.
    const since = new Date(Date.now() - 6 * 24 * 60 * 60_000);
    writeFileSync(join(notes, note), JSON.stringify({ ...JSON.parse(left), since: since.toISOString() }));
    utimesSync(join(notes, note), since, since);
    const r = await withEvidence("ask\nIt costs money.\n", undefined, out);
    expect(r.stderr).toContain("coordinator isn't told");
    expect(reports()).toBe(2);
    expect(mail()).toHaveLength(before + 1);
    expect(JSON.parse(readFileSync(join(notes, note), "utf8")).told).toBe(true);
  });

  it("tells of an outage another project noted, whose teller died, in that project", async () => {
    const other = join(dirname(env.RISA_ACCOUNT_STATE), "other");
    makeRepo(other, { files: sampleData() });
    noteOutage({ ...env }, "codex", "Codex is logged out", { by: other });
    const notes = join(dirname(env.RISA_ACCOUNT_STATE), "program-outages");
    const old = new Date(Date.now() - 600_000);
    utimesSync(join(notes, readdirSync(notes)[0]), old, old);
    const r = await withEvidence("ask\nIt costs money.\n", undefined, {
      RISA_MACHINE_CONFIG: join(root, "machine-plain.json"),
      FAKE_CODEX_SAYS: "Error: Not logged in. Run `codex login`.",
    });
    expect(r.status, r.stderr).toBe(0);
    const kindsIn = (/** @type {string} */ dir) =>
      readdirSync(dir)
        .filter((f) => /^a\d+\.json$/.test(f))
        .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")).kind);
    expect(kindsIn(asksDirOf(other, {}))).toEqual(["report"]);
    expect(kindsIn(asks)).toEqual(["question"]);
    expect(
      listMessages(ownMailbox(other, {})).map((m) => m.text),
      r.stderr,
    ).toEqual([expect.stringContaining("logged out")]);
  });

  it("tells the user and the coordinator once of an outage no run can note, whatever the session and the program's own line", async () => {
    const reports = () =>
      readdirSync(asks).filter(
        (f) => /^a\d+\.json$/.test(f) && JSON.parse(readFileSync(join(asks, f), "utf8")).kind === "report",
      ).length;
    const mail = () => listMessages(ownMailbox(repo, env)).filter((m) => m.text.includes("usage limit"));
    const before = mail().length;
    // The notes' folder is a file here, so none can be written.
    writeFileSync(join(dirname(env.RISA_ACCOUNT_STATE), "program-outages"), "");
    const notified = join(dirname(env.RISA_ACCOUNT_STATE), "notified");
    for (const [session, at] of [
      ["prd-gate", "9:40 AM"],
      ["prd-barn", "2:15 PM"],
    ]) {
      const r = await withEvidence("ask\nIt costs money.\n", undefined, {
        RISA_MACHINE_CONFIG: join(root, "machine-plain.json"),
        RISA_SESSION: session,
        RISA_ASK_NOTIFY: "noted",
        NOTED: notified,
        FAKE_CODEX_SAYS: `ERROR: You've hit your usage limit. Try again at ${at}.`,
      });
      expect(r.status, r.stderr).toBe(0);
      expect(reports(), r.stderr).toBe(1);
      expect(mail()).toHaveLength(before + 1);
    }
    const heard = readFileSync(notified, "utf8").trim().split("\n");
    expect(heard.filter((kind) => kind === "report")).toHaveLength(1);
  });

  it("ends at its limit though the notification of an outage's report hangs, and the hook with it", async () => {
    const hook = join(root, "bin", "hangs");
    const pid = join(dirname(env.RISA_ACCOUNT_STATE), "hook.pid");
    writeFileSync(hook, '#!/bin/sh\n[ "$2" != report ] || { echo $$ >"$HOOK_PID"; exec sleep 300; }\n');
    chmodSync(hook, 0o755);
    const r = asked("ask\nIt costs money.\n", [...EVIDENCED(), ...DEFAULTS], {
      RISA_MACHINE_CONFIG: join(root, "machine-plain.json"),
      RISA_ASK_SKEPTIC_MIN: String(scaledWait(4000) / 60_000),
      RISA_ASK_NOTIFY: hook,
      RISA_ASK_NOTIFY_TIMEOUT: "250",
      HOOK_PID: pid,
      FAKE_CODEX_SAYS: "Error: Not logged in. Run `codex login`.",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain("stopped with the review");
    const ids = readdirSync(asks).filter((f) => /^a\d+\.json$/.test(f));
    expect(ids.map((f) => stored(asks, f.replace(".json", "")).kind).sort()).toEqual(["question", "report"]);
    await expect.poll(() => alive(Number(readFileSync(pid, "utf8")))).toBe(false);
  });

  it.each([
    ["while the next reviewer runs", { FAKE_HANG: "1" }],
    ["while it waits for the telling alone", {}],
  ])("interrupted %s, leaves no notification of an outage's report running (RISA-5720)", async (_, more) => {
    const hook = join(root, "bin", "hangs-too");
    const pid = join(dirname(env.RISA_ACCOUNT_STATE), "hook.pid");
    writeFileSync(
      hook,
      '#!/bin/sh\n[ "$2" != report ] || { echo $$ >"$HOOK_PID.new"; mv "$HOOK_PID.new" "$HOOK_PID"; exec sleep 300; }\n',
    );
    chmodSync(hook, 0o755);
    const review = spawnGroup(process.execPath, [ASK, "ask", ...ON_GATE, ...EVIDENCED(), ...DEFAULTS], {
      cwd: repo,
      stdio: "ignore",
      env: {
        ...env,
        RISA_MACHINE_CONFIG: join(root, "machine-plain.json"),
        RISA_ASK_NOTIFY: hook,
        RISA_ASK_NOTIFY_TIMEOUT: "250",
        HOOK_PID: pid,
        FAKE_ANSWER: "ask\nIt costs money.\n",
        FAKE_CODEX_SAYS: "Error: Not logged in. Run `codex login`.",
        ...more,
      },
    });
    const ended = new Promise((done) => review.once("exit", (_code, signal) => done(signal)));
    const within = { timeout: scaledWait(30_000) };
    await expect.poll(() => existsSync(pid), within).toBe(true);
    if (more.FAKE_HANG) await expect.poll(() => existsSync(`${env.FAKE_ARGV}.pids`), within).toBe(true);
    else {
      // The hook can start while the next reviewer still runs: the telling is alone once that one has gone.
      const answered = `${env.FAKE_ARGV}.answered`;
      await expect.poll(() => existsSync(answered), within).toBe(true);
      await expect.poll(() => alive(Number(readFileSync(answered, "utf8"))), within).toBe(false);
    }
    // As a terminal's Ctrl-C: the review's whole group, which the telling isn't in.
    process.kill(-Number(review.pid), "SIGTERM");
    // By the signal, not by an end of its own once the telling was cut off.
    expect(await ended).toBe("SIGTERM");
    await expect.poll(() => alive(Number(readFileSync(pid, "utf8"))), within).toBe(false);
  });

  it("passes over no program whose run was ended by a signal, whatever it had said", () => {
    const r = asked("ask\nFine.\n", [...EVIDENCED(), ...DEFAULTS], {
      RISA_MACHINE_CONFIG: join(root, "machine-plain.json"),
      FAKE_CODEX_SAYS: "Error: Not logged in. Run `codex login`.",
      FAKE_CODEX_KILLED: "1",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("killed (SIGKILL)");
    nothing();
  });

  it("files it as decided on decide, with the option offered whatever its case", async () => {
    const r = await withEvidence("decide  swap IT \nOil washes off.\n");
    expect(r.status, r.stderr).toBe(0);
    expect(filed()).toMatchObject({ answer: "Swap it", skeptic: { verdict: "decide" } });
    expect(recorded()).toMatchObject({ verdict: "decide", option: "Swap it" });
  });

  it("files a question that waits for the user, though the skeptic would decide it", async () => {
    const r = await withEvidence("decide Oil it\nCheap.\n", ["--recommend", "Oil it", "--waits"]);
    expect(r.status, r.stderr).toBe(0);
    expect(filed().answer ?? null).toBeNull();
    expect(recorded()).toMatchObject({ verdict: "ask", askerClass: "waits" });
  });

  it.each([
    ["an answer it can't read", "decide Paint it\nNicer.\n", {}],
    ["a failed run", "ask\nFine.\n", { FAKE_EXIT: "3" }],
  ])("records and files nothing on %s, keeping what there is", (_what, answer, more) => {
    const r = asked(answer, [...EVIDENCED(), ...DEFAULTS], more);
    expect(r.status).toBe(1);
    nothing();
    const kept = /are in (\S+)/.exec(r.stderr)[1];
    expect(existsSync(join(kept, "brief.md"))).toBe(true);
  });

  it.each([
    ["an option that wasn't offered", "decide Paint it\nNicer.\n", "isn't one of the options"],
    ["no verdict", "I think you should ask.\nYes.\n", "no verdict"],
    ["no why", "ask\n", "no line of why"],
    ["an empty answer", " \n", "no verdict"],
  ])("can't read an answer with %s", (_what, answer, why) => {
    expect(readAnswer(answer, ["Oil it", "Swap it"])).toContain(why);
  });

  it("names an empty evidence file before a missing rules doc, filing nothing", () => {
    // A config with no rules docs beside it, so only what is read first is named.
    const bare = join(env.TMPDIR, "bare");
    mkdirSync(bare);
    copyFileSync(join(repo, "risa.json"), join(bare, "risa.json"));
    const empty = join(bare, "evidence.md");
    writeFileSync(empty, " \n");
    const from = (file) =>
      asked(
        "ask\nIt costs money.\n",
        ["--question", "Fix the gate?", "--defaults", "--recommend", "Oil it", "--evidence", file],
        {
          RISA_CONFIG: join(bare, "risa.json"),
        },
      );
    const first = from(empty);
    expect(first.status).toBe(1);
    expect(first.stderr).toContain(`${empty} is empty`);
    const filled = from(join(root, "evidence.md"));
    expect(filled.status).toBe(1);
    expect(filled.stderr).not.toContain("is empty");
    expect(filled.stderr).toMatch(/needs \S+, and it's missing/);
    expect(ran()).toBe(false);
    nothing();
  });

  it("ends the skeptic's every process at the time limit, recording and filing nothing", () => {
    const r = asked("", [...EVIDENCED(), ...DEFAULTS], { FAKE_HANG: "1", RISA_ASK_SKEPTIC_MIN: "0.05" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("3 seconds");
    nothing();
    const pids = readFileSync(`${env.FAKE_ARGV}.pids`, "utf8").split(" ").map(Number);
    expect(pids.map(alive)).toEqual([false, false]);
  });

  it.each([
    ["no word on silence", ["--recommend", "Oil it"]],
    ["a recommendation not offered", ["--recommend", "Paint it", "--defaults"]],
    ["a verdict of its own too", ["--waits", "--skeptic", "s1"]],
    ["a card with no --waits", ["--card"]],
  ])("never starts the skeptic on a question refused for %s", async (_what, args) => {
    const r = await withEvidence("ask\nFine.\n", args);
    expect(r.status).toBe(1);
    expect(ran()).toBe(false);
    nothing();
  });
});

describe("ask --reworded", () => {
  const reworded = (id, args = DEFAULTS) =>
    ask("", ["--question", "Oil or swap the gate's hinge?", "--reworded", id, ...args]);
  const verdict = (more = {}) =>
    recordVerdict(skeptics, {
      kind: "ask",
      verdict: "ask",
      why: "theirs",
      topic: "gate",
      question: "Fix the gate?",
      offers: ["Oil it", "Swap it"],
      askerClass: "defaults",
      wording: "Say what breaks.",
      ...more,
    }).id;

  it("files the corrected question once, after a run that wanted other wording filed nothing", async () => {
    const first = asked("ask\nIt costs money.\n\n**Wording:** Name the hinge.\nAnd the price.\n", [
      ...EVIDENCED(),
      ...DEFAULTS,
    ]);
    expect(first.status).toBe(3);
    expect(first.stdout).toMatch(/Name the hinge\.\nAnd the price\.[\s\S]*--reworded s1/);
    expect(filed()).toBeNull();
    const r = await reworded("s1");
    expect(r.status, r.stderr).toBe(0);
    expect(filed()).toMatchObject({ text: "Oil or swap the gate's hinge?", skeptic: { id: "s2" } });
    expect(recorded("s2").askerClass).toBe("defaults");
    expect((await reworded("s1")).status).toBe(1);
    expect(stored(asks, "a2")).toBeNull();
  });

  it("reads a wording part that asks for nothing as none", () => {
    const read = readAnswer("ask\nIt costs money.\nWording: none\n", ["Oil it", "Swap it"]);
    expect(read).toEqual({ verdict: "ask", option: null, why: "It costs money.", wording: null });
  });

  it.each([
    ["an old record", { now: Date.now() - 2 * 3_600_000 }],
    ["a decide", { verdict: "decide", option: "Oil it" }],
    ["another topic's", { topic: "fence" }],
    ["one with no wording part", { wording: null }],
    ["a --waits question come back as --defaults", { askerClass: "waits" }],
  ])("refuses %s, filing nothing and leaving it unused", async (_what, more) => {
    const id = verdict(more);
    expect((await reworded(id)).status).toBe(1);
    expect(filed()).toBeNull();
    expect(existsSync(join(skeptics, `${id}.used`))).toBe(false);
  });

  it("refuses a --defaults question come back as --waits", async () => {
    expect((await reworded(verdict(), ["--recommend", "Oil it", "--waits"])).status).toBe(1);
    expect(filed()).toBeNull();
  });
});
