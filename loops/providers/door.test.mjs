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
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { processOf, runs, startOf, terminateTree } from "../../shared/processes.ts";
import type { Adapter } from "../adapter.ts";

const start = (cwd: string) => {
  const child = spawn("sleep", ["60"], { cwd, detached: true, stdio: "ignore" });
  child.unref();
  const pid = child.pid as number;
  return { pid, started: new Date(startOf(pid) as number).toISOString(), bgId: undefined, configDir: "" };
};

export const adapter: Adapter = {
  id: "parrot",
  can: { remoteControl: false, liveInput: true, attach: false, skills: false, sandbox: false, ownUsage: true, hosted: false, companion: false },
  launch({ name, cwd, files, prompt }) {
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
import { adapterFor, findLaunch, oursAbove, ownJob, sessionPids } from ${JSON.stringify(door)};
const [files] = process.argv.slice(1);
const parrot = adapterFor({ cli: "parrot" });
const said = { can: parrot.can, oneShot: parrot.oneShot({ prompt: "hi" }) };
const record = { cli: "parrot", name: "polly", files, ...parrot.launch({ name: "polly", cwd: files, files, env: process.env, prompt: "one" }) };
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
said.left = findLaunch({ name: "polly", cwd: files, files, settingsFile: "", homes: [], table });
said.job = ownJob({ PARROT_JOB: "j1" });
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

  it("has its processes, a launch it left running and its background job found", () => {
    expect(said.pids).toEqual([[6], 6, null]);
    expect(said.left).toMatchObject({ state: "live", pid: 6, fields: { cli: "parrot" } });
    expect(said.job).toMatchObject({ id: "j1", cli: "parrot" });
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
