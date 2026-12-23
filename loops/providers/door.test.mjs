// A made-up third agent program, through the door: a copy of loops/ gets one new file in adapters/
// and nothing else changes. It grows with what the door answers (RISA-4804).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";
import { adapterFor } from "./door.ts";

/** The program: a process that sleeps, its id kept in the session's folder with what it was sent. */
const PARROT = `import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { processOf, runs, startOf, terminateTree } from "../../shared/processes.ts";
import { Refusal } from "../adapter.ts";
import type { Adapter } from "../adapter.ts";
import type { AccountFacts } from "../login.ts";
import type { Written } from "../transcripts.ts";

/** Its one account: logged in while its perch is there. */
const account: AccountFacts = {
  login: (_dir, { env = process.env, now = Date.now() } = {}) => ({ loggedIn: !!env.PARROT_HOME, fingerprint: null, plan: null, at: now }),
  loginLine: () => "parrot perch",
  refusal: (dir, ask) => (account.login(dir, ask).loggedIn ? null : "the parrot flew off; log in: parrot perch"),
  plan: () => "seed",
  home: (env = process.env) => env.PARROT_HOME ?? "",
  trusts: () => true,
};

/** Its log is the session's own file: a line a text it was sent, each answered with one word. */
const lines = (log: string) => readFileSync(log, "utf8").trim().split("\\n");
const wrote: Written = {
  run: ({ name }) => name ?? null,
  turnsFile: ({ name, files }) => (name && files ? join(files, name) : null),
  turnFiles: null,
  turns: (log, { from = 0 } = {}) => ({
    turns: from ? [] : lines(log).map((text) => ({ run: basename(log), role: "user", text, at: null })),
    end: readFileSync(log).length,
  }),
  tail: (log, { turns = 1 } = {}) => lines(log).slice(-turns).map((text) => ({ role: "user", text, at: null })),
  size: (log) => lines(log).length,
  loginSigns: (log) => ({ home: dirname(log), refusedAt: null, goodAt: 1 }),
  notifiedAt: () => null,
  agentLog: () => null,
  agentRun: (log) => ({ prompt: lines(log)[0], briefs: [], handedBack: null, lastText: null, waiting: [] }),
  refused: () => [],
  root: (env = process.env) => env.PARROT_HOME ?? "",
  roots: (env = process.env) => [env.PARROT_HOME ?? ""],
  folderName: (dir) => dir,
  folders: () => [],
  logs: () => [],
  loose: (root) => readdirSync(root).filter((f) => f.startsWith("polly")).map((f) => join(root, f)),
  under: (dir) => wrote.loose(dir),
  agentLogs: () => [],
  has: (root) => wrote.loose(root).length > 0,
  place: (log) => ({ cwd: dirname(log), branch: null }),
  opening: (log) => ({ prompt: lines(log)[0], start: "" }),
  usage: (log) => ({
    replies: lines(log).map((_, i) => ({ id: log + i, model: "squawk", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cacheWrite5m: 0, cacheWrite1h: 0, at: null, begun: i, commands: [] })),
    malformed: 0,
    prompt: lines(log)[0],
    start: "",
  }),
  described: () => undefined,
  title: () => null,
  follow: null,
};

const start = (cwd: string) => {
  const child = spawn("sleep", ["60"], { cwd, detached: true, stdio: "ignore" });
  child.unref();
  const pid = child.pid as number;
  return { pid, started: new Date(startOf(pid) as number).toISOString(), bgId: undefined, configDir: "" };
};

export const adapter: Adapter = {
  id: "parrot",
  wrote,
  account,
  can: { remoteControl: false, liveInput: true, attach: false, skills: false, sandbox: false, ownUsage: true, hosted: false, companion: false },
  sessionVars: ["PARROT_NEST"],
  terminal: ({ prompt, env }) => ({ args: ["parrot", prompt ?? ""], env }),
  conversationOf: (_args, env) => env.PARROT_NEST ?? null,
  launch({ name, cwd, files, prompt, model }) {
    if (model && model !== "squawk") throw new Refusal(name + ": the parrot doesn't speak " + model);
    writeFileSync(join(files, name), prompt + "\\n");
    return { ...start(cwd), sessionId: "parrot-" + name };
  },
  resume: (record, prompt) => {
    appendFileSync(join(record.files as string, record.name as string), prompt + "\\n");
    return { ...start("/"), sessionId: record.sessionId };
  },
  send: (record, text) => appendFileSync(join(record.files as string, record.name as string), text + "\\n"),
  stop: (record) => ({ ok: terminateTree(record.pid as number) === null, said: "" }),
  remove: () => ({ ok: true, said: "" }),
  state: (record) =>
    processOf(record.pid as number) ? { state: "live", pid: record.pid as number } : { state: "gone" },
  ours: (args) => runs(args, "parrot"),
  service: (args) => runs(args, "parrot-roost"),
  find: ({ name, table }) => {
    const pid = [...table].find(([, p]) => p.args === "parrot " + name)?.[0];
    return pid ? { state: "live", pid, fields: { pid, cli: "parrot" } } : { state: "none" };
  },
  ownJob: (env) => (env.PARROT_JOB ? { id: env.PARROT_JOB, pid: null } : null),
  stopJob: () => ({ ok: true, said: "" }),
  attachLine: () => null,
  oneShot: ({ prompt }) => ["parrot", prompt],
};
`;

/** One session of it from launch to resume, by another module's hand: each answer, as JSON. */
const LIFE = (/** @type {string} */ door) => `
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Refusal, adapterFor, adapters, findLaunch, oursAbove, ownJob, sessionPids, withoutSession } from ${JSON.stringify(door)};
const [files] = process.argv.slice(1);
const parrot = adapterFor({ cli: "parrot" });
const said = { can: parrot.can, oneShot: parrot.oneShot({ prompt: "hi" }) };
const record = { cli: "parrot", name: "polly", files, ...parrot.launch({ name: "polly", cwd: files, files, env: process.env, prompt: "one" }) };
try {
  parrot.launch({ name: "polly", cwd: files, files, env: process.env, kept: {}, prompt: "no", model: "opus" });
} catch (e) {
  said.refused = [e instanceof Refusal, e.message];
}
said.terminal = parrot.terminal({ prompt: "hi", env: {} }).args;
said.nested = [parrot.conversationOf("", { PARROT_NEST: "n1" }), withoutSession({ PARROT_NEST: "n1", CLAUDECODE: "1", KEPT: "1" })];
said.live = parrot.state(record).state;
parrot.send(record, "two");
said.stopped = parrot.stop(record);
const until = Date.now() + 10_000;
while (parrot.state(record).state === "live" && Date.now() < until);
said.after = parrot.state(record).state;
const again = { ...record, ...parrot.resume(record, "three") };
said.resumed = [parrot.state(again).state, again.sessionId];
parrot.stop(again);
said.heard = readFileSync(join(files, "polly"), "utf8").trim().split("\\n");
const table = new Map([[5, { ppid: 1, args: "parrot-roost" }], [6, { ppid: 5, args: "parrot polly" }], [7, { ppid: 6, args: "sh" }]]);
said.pids = [sessionPids(table), oursAbove(7, table), oursAbove(6, table)];
said.left = findLaunch({ name: "polly", cwd: files, files, homes: [], table });
said.job = ownJob({ PARROT_JOB: "j1" });
const { wrote } = parrot;
const log = wrote.turnsFile(record);
said.wrote = { turns: wrote.turns(log).turns, tail: wrote.tail(log), size: wrote.size(log), signs: wrote.loginSigns(log).goodAt };
const { account } = parrot;
said.account = [account.plan(null), account.login(null, { env: { PARROT_HOME: files } }).loggedIn, account.refusal(null, { env: {} })];
said.used = adapters().flatMap((a) => (a.id === "parrot" ? a.wrote.roots({ PARROT_HOME: files }) : []).flatMap((root) => a.wrote.loose(root).map((l) => [a.wrote.place(l).cwd === files, a.wrote.usage(l).replies.length])));
console.log(JSON.stringify(said));
`;

describe("a third agent program", () => {
  /** @type {any} */
  let said;
  /** @type {string} */
  let repo;
  afterAll(() => removeTemp(repo));
  beforeAll(() => {
    repo = tempDir("providers-door-");
    copyLoops(repo, { roots: ["loops/providers/door.ts"] });
    writeFileSync(join(repo, "loops", "providers", "adapters", "parrot.ts"), PARROT);
    const door = pathToFileURL(join(repo, "loops", "providers", "door.ts")).href;
    const r = runShort(process.execPath, ["--input-type=module", "-e", LIFE(door), repo], {
      encoding: "utf8",
      cwd: repo,
    });
    expect(r.stderr).toBe("");
    said = JSON.parse(r.stdout);
  });

  it("is launched, found, sent a text, stopped and resumed by one new file", () => {
    expect(said.live).toBe("live");
    expect(said.stopped.ok).toBe(true);
    expect(said.after).toBe("gone");
    expect(said.resumed).toEqual(["live", "parrot-polly"]);
    expect(said.heard).toEqual(["one", "two", "three"]);
  });

  it("refuses a model it doesn't take, saying so, and starts nothing", () => {
    expect(said.refused).toEqual([true, "polly: the parrot doesn't speak opus"]);
    expect(said.heard[0]).toBe("one");
  });

  it("opens in a terminal, and nothing started from one of its sessions takes itself for part of it", () => {
    expect(said.terminal).toEqual(["parrot", "hi"]);
    expect(said.nested).toEqual(["n1", { KEPT: "1" }]);
  });

  it("has its processes, a launch it left running and its background job found", () => {
    expect(said.pids).toEqual([[6], 6, null]);
    expect(said.left).toMatchObject({ state: "live", pid: 6, fields: { cli: "parrot" } });
    expect(said.job).toMatchObject({ id: "j1", cli: "parrot" });
  });

  it("has what it wrote read: its turns, size, login and use", () => {
    expect(said.wrote.turns.map((/** @type {any} */ t) => [t.run, t.text])).toEqual([
      ["polly", "one"],
      ["polly", "two"],
      ["polly", "three"],
    ]);
    expect(said.wrote).toMatchObject({ tail: [{ text: "three" }], size: 3, signs: 1 });
    expect(said.used).toEqual([[true, 3]]);
  });

  it("has its account's plan and login told, and a start on a lost login refused", () => {
    expect(said.account).toEqual(["seed", true, "the parrot flew off; log in: parrot perch"]);
  });

  it("answers what it can do and gives its one-off line", () => {
    expect(said.can).toMatchObject({ liveInput: true, attach: false });
    expect(said.oneShot).toEqual(["parrot", "hi"]);
  });
});

describe("adapterFor", () => {
  it("takes an id or a record, Claude's for one that names none, and refuses an unknown id by name", () => {
    expect(adapterFor({ cli: "codex" })).toBe(adapterFor("codex"));
    expect(adapterFor("codex").id).toBe("codex");
    for (const of of [null, {}, { cli: "" }, { headless: "true" }, "claude"])
      expect(adapterFor(of).id).toBe("claude");
    expect(() => adapterFor("parrot")).toThrow('"parrot"');
    expect(() => adapterFor("../registry")).toThrow('"../registry"');
  });
});
