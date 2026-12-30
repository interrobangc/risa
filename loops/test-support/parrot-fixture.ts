// A made-up third agent program, for the tests that give a copy of loops/ one new adapter file
// (providers/door.test.mjs, dispatch/codex-roles.test.mjs). It grows with what the door answers (RISA-4804).

/** The program: a process that sleeps, its id kept in the session's folder with what it was sent. */
export const PARROT = `import { spawn } from "node:child_process";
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
  key: (env = process.env) => "parrot:" + (env.PARROT_HOME ?? ""),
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
  entries: null,
  said: null,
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
  label: "Parrot",
  wrote,
  account,
  can: { remoteControl: false, liveInput: true, attach: false, skills: false, sandbox: false, ownUsage: true, hosted: false, companion: false, accounts: false, agents: false, permissionMode: false, posts: false, background: false, lastMessage: false },
  models: { runs: (name) => name === "squawk", named: ["squawk"] },
  refusal: ({ conversation }) => (conversation ? "the parrot starts every talk afresh" : null),
  outage: ({ missing }) => (missing ? "the parrot isn't there" : null),
  words: (words) => ({ prompt: words.join(" "), others: [] }),
  command: () => "parrot",
  version: () => ({ skipped: "it has none" }),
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
  send: (record, text, sending) => {
    sending();
    appendFileSync(join(record.files as string, record.name as string), text + "\\n");
  },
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
