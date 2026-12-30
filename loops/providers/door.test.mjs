// A made-up third agent program, through the door: a copy of loops/ gets one new file in adapters/
// and nothing else changes. It grows with what the door answers (RISA-4804).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { PARROT } from "../test-support/parrot-fixture.ts";
import { removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";
import { adapterFor, programOfModel } from "./door.ts";

/** One session of it from launch to resume, by another module's hand: each answer, as JSON. */
const LIFE = (/** @type {string} */ door) => `
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Refusal, adapterFor, adapters, can, programOfModel, findLaunch, isOwnAccount, onOwnAccount, oursAbove, ownJob, sessionPids, withoutSession } from ${JSON.stringify(door)};
const [files] = process.argv.slice(1);
const parrot = adapterFor({ cli: "parrot" });
const said = { can: parrot.can, oneShot: parrot.oneShot({ prompt: "hi" }) };
const record = { cli: "parrot", name: "polly", files, ...parrot.launch({ name: "polly", cwd: files, files, env: process.env, prompt: "one" }) };
try {
  parrot.launch({ name: "polly", cwd: files, files, env: process.env, kept: {}, prompt: "no", model: "opus" });
} catch (e) {
  said.refused = [e instanceof Refusal, e.message];
}
said.models = ["squawk", "opus", "claude-opus-4-8[1m]", "gpt-9-test"].map((m) => programOfModel(m));
try {
  programOfModel("warble-3");
} catch (e) {
  said.noProgram = [e instanceof Refusal, e.message];
}
said.shapes = [parrot.refusal({ conversation: true }), parrot.refusal({ terminal: true })];
said.terminal = parrot.terminal({ prompt: "hi", env: {} }).args;
said.nested = [parrot.conversationOf("", { PARROT_NEST: "n1" }), withoutSession({ PARROT_NEST: "n1", CLAUDECODE: "1", KEPT: "1" })];
said.live = parrot.state(record).state;
parrot.send(record, "two", () => (said.sending = [...(said.sending ?? []), readFileSync(join(files, "polly"), "utf8").includes("two")]));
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
said.words = [parrot.words(["go", "on"]).prompt, parrot.command(true), parrot.version()];
said.own = [onOwnAccount("parrot")?.label, onOwnAccount(null), isOwnAccount(parrot.account.key({ PARROT_HOME: "/p" })), can("parrot", "liveInput"), can("macaw", "liveInput")];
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
    // Its caller is told once, before the session has the text (RISA-5993).
    expect(said.sending).toEqual([false]);
  });

  it("refuses a model it doesn't take, saying so, and starts nothing", () => {
    expect(said.refused).toEqual([true, "polly: the parrot doesn't speak opus"]);
    expect(said.heard[0]).toBe("one");
  });

  it("is the program of the model its one file names, beside the others', and an unknown model is refused by name", () => {
    expect(said.models).toEqual(["parrot", "claude", "claude", "codex"]);
    expect(said.noProgram[0]).toBe(true);
    expect(said.noProgram[1]).toContain('"warble-3"');
    expect(said.noProgram[1]).toContain("squawk");
    expect(said.shapes[0]).toBeTruthy();
    expect(said.shapes[1]).toBeNull();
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

  it("reads its own words, and is known to run on an account of its own", () => {
    expect(said.words).toEqual(["go on", "parrot", { skipped: "it has none" }]);
    expect(said.own).toEqual(["Parrot", null, true, true, false]);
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

describe("a start's shape, asked before any launch", () => {
  const codex = adapterFor("codex");
  const launch = { name: "s", launchId: "l", cwd: "/", files: "/", env: {}, kept: {}, display: "" };

  it("is refused on Codex in a terminal, with a tool list and with a conversation, and a launch of that shape for the same reason", () => {
    const shapes = [
      [{ terminal: true }, () => codex.terminal({ ...launch, prompt: "p" })],
      [{ tools: true }, () => codex.launch({ ...launch, prompt: "p", tools: { only: ["Read"] } })],
      [{ conversation: true }, () => codex.launch({ ...launch, prompt: "p", conversation: { last: true } })],
    ];
    for (const [shape, start] of shapes) {
      const why = codex.refusal({ ...shape, prompt: true });
      expect(why).toBeTruthy();
      expect(start).toThrow(/** @type {string} */ (why));
    }
  });

  it("is none for a background start with a model and a prompt, and none on the default program", () => {
    expect(codex.refusal({ terminal: false, prompt: true })).toBeNull();
    expect(adapterFor(null).refusal({ terminal: true, tools: true, conversation: true })).toBeNull();
  });

  it("without the copy, no program runs the parrot's model", () => {
    expect(() => programOfModel("squawk")).toThrow('"squawk"');
  });
});
