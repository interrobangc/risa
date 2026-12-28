// The orchestrator and topic-planner roles on Codex (codex-adapter-later-2 slice 4): the
// machine config's two roles, the adapter's kind-to-role and headless kinds, sessionLine's
// Codex line, and a tick on dispatch-fixture.mjs's throwaway repo whose `prd` start runs the
// real session.sh and headless.ts against the fake app-server (test-support/fake-codex-app-server.ts)
// first on PATH as `codex` (nothing real is started). All projects, machines and models are fictional.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { sessionLine } from "./session-line.ts";
import { machineProblems } from "../config/machine.ts";
import { countsAs } from "../roles/door.ts";
import { headlessHere } from "../sessions/agent-cli.ts";
import { programFor } from "../sessions/program-choice.ts";
import { CHAT_FOLDER } from "../sessions/chat-run.ts";
import { HEADLESS_KINDS } from "../sessions/headless.ts";
import {
  HERE,
  dstate,
  env as fixtureEnv,
  git,
  loops,
  main,
  ok,
  openCalls,
  root,
  scripts,
  sessions,
  setRows,
  state,
  until,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";
import { loadDispatch, useTickProcess } from "./dispatch-place-fixture.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import { PARROT } from "../test-support/parrot-fixture.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CODEX_ORCH = { orchestrator: { cli: "codex", model: "gpt-test" } };
const machine = (/** @type {Record<string, unknown>} */ agents) => ({ repos: [], path: "/m.json", agents });

describe("the machine config's orchestrator and topic-planner roles", () => {
  it("accepts both, and refuses a codex entry with no model", () => {
    expect(
      machineProblems({
        repos: [],
        agents: { ...CODEX_ORCH, "topic-planner": { cli: "codex", model: "gpt-test" } },
      }),
    ).toEqual([]);
    for (const role of ["orchestrator", "topic-planner"])
      expect(machineProblems({ repos: [], agents: { [role]: { cli: "codex" } } })).toEqual([
        `agents.${role}.model: a codex role needs a model`,
      ]);
  });
});

describe("the adapter's kinds", () => {
  it("headlessHere answers every kind, whichever role runs on Codex and whatever headless lists", () => {
    expect(headlessHere({ ...machine(CODEX_ORCH), headless: [] })).toEqual([...HEADLESS_KINDS]);
  });
});

describe("sessionLine on Codex", () => {
  const s = /** @type {const} */ ({ topic: "t", dir: "/l/t", wrapper: "/b/session.sh", model: "opus" });

  it("a prd start: headless, --cli codex, the role's model, the Codex prompt env, no Remote Control", () => {
    const agent = programFor({ role: "orchestrator", machine: machine(CODEX_ORCH) });
    const line = sessionLine({ ...s, kind: "prd", agent });
    expect(line).toContain(" prd-t --auto --managed --headless --cli codex -- ");
    expect(line).toContain("--model gpt-test ");
    expect(line).not.toContain("--model opus");
    expect(line).toContain('"$(RISA_AGENT_CLI=codex /b/prompt.sh orchestrator t --auto)"');
    expect(line).not.toContain("--remote-control");
  });

  it("an entry of a model alone starts the role on the model's program; one naming the default program's model starts it there", () => {
    const of = (/** @type {string} */ model) =>
      sessionLine({
        ...s,
        kind: "prd",
        agent: programFor({ role: "orchestrator", machine: machine({ orchestrator: { model } }) }),
      });
    expect(of("gpt-test")).toContain("--headless --cli codex -- --model gpt-test ");
    expect(of("sonnet")).not.toContain("--cli");
    expect(of("sonnet")).toContain("--remote-control prd-t ");
  });

  it("with no agents entry, the line is as without an agent, for both kinds", () => {
    for (const kind of /** @type {const} */ (["prd", "plan"])) {
      const agent = programFor({ role: countsAs(kind).machine, machine: machine(undefined) });
      for (const headless of [false, true]) {
        const line = sessionLine({ ...s, kind, headless, agent });
        expect(line).toBe(sessionLine({ ...s, kind, headless }));
        expect(line).toContain(`--remote-control ${kind}-t `);
        expect(line).not.toContain("--cli");
        expect(line).not.toContain("RISA_AGENT_CLI");
      }
    }
  });
});

describe("the tick starts a Codex orchestrator headless", () => {
  useDispatchRepo();

  // Each app-server run (a file a run, named by its pid): its argv, its pid and its driver's
  // (ppid), its thread's model and its first turn's text.
  const codexRuns = () =>
    readdirSync(state)
      .filter((f) => f.startsWith("codex-") && f.endsWith(".jsonl"))
      .map((f) => {
        const got = fakeRecord(join(state, f));
        const head = got.find((m) => m.argv);
        return {
          file: join(state, f),
          ...head,
          model: got.find((m) => m.method === "thread/start")?.params.model,
          text: got.find((m) => m.method === "turn/start")?.params.input[0].text,
        };
      });
  // Ends every run's driver (its group: the app-server and the companion in it) and forgets the runs. Once all are
  // gone, phone chat's files go too: a companion killed in a change leaves the chat's lock, which would refuse the
  // name's next start for 30 s (RISA-5712).
  const killRuns = async () => {
    const runs = codexRuns();
    for (const run of runs) {
      for (const target of [-run.ppid, run.ppid, run.pid])
        try {
          process.kill(target, "SIGKILL");
        } catch {
          /* gone */
        }
      rmSync(run.file);
    }
    await until(() => !runs.some((run) => alive(-run.ppid)));
    rmSync(join(loops, CHAT_FOLDER), { recursive: true, force: true });
  };
  beforeAll(() => {
    // The real wrapper and launch over the fixture's stand-ins; a prompt that says its CLI.
    for (const f of ["sessions/session.sh", "sessions/headless.ts", "shared/lib.sh"])
      copyFileSync(join(HERE, "..", f), scripts(f));
    writeFileSync(
      scripts("prompt.sh"),
      `#!/usr/bin/env bash\necho "the prompt on \${RISA_AGENT_CLI:-claude}"\n`,
    );
    codexShim(join(root, "bin"));
    // A silent app-server: thread/start never answered, so no thread is ever named.
    writeFileSync(join(root, "codex-silent.jsonl"), JSON.stringify({ on: "thread/start", raw: [] }) + "\n");
    for (const f of [scripts("sessions/session.sh"), scripts("prompt.sh")]) chmodSync(f, 0o755);
  });
  const SILENT = () => ({ FAKE_CODEX_SCRIPT: join(root, "codex-silent.jsonl") });

  afterEach(killRuns);

  const codexMachine = () => {
    const file = join(root, "machine-codex.json");
    writeFileSync(file, JSON.stringify({ repos: [], agents: CODEX_ORCH }));
    return {
      RISA_MACHINE_CONFIG: file,
      STUB_NEW_MAKE: "1",
      RISA_HEADLESS_WAIT: "10",
      FAKE_CODEX_RECORD: join(state, "codex-%p.jsonl"),
      FAKE_CODEX_SCRIPT: "",
    };
  };

  it("a prd start records a headless session with cli codex, on the role's model and the Codex prompt", () => {
    setRows([{ topic: "a", state: "planned" }]);
    const out = ok(["--once"], codexMachine());
    expect(out).toContain("  prd-a: started headless");
    const record = JSON.parse(readFileSync(join(sessions, "prd-a.json"), "utf8"));
    expect(record).toMatchObject({ cli: "codex", headless: "true", kind: "prd" });
    const [run] = codexRuns();
    expect(run.argv.slice(0, 2)).toEqual(["--dangerously-bypass-hook-trust", "app-server"]);
    expect(run.model).toBe("gpt-test");
    expect(run.text).toContain("the prompt on codex");
    expect(openCalls()).toEqual([]);
  });

  const landerMachine = (/** @type {string} */ landerModel) => {
    const file = join(root, "machine-lander.json");
    writeFileSync(file, JSON.stringify({ repos: [], sessions: { landerModel } }));
    return { ...codexMachine(), RISA_MACHINE_CONFIG: file };
  };

  it("a lander topic whose setting names another program's model starts on that program", () => {
    setRows([{ topic: "a", state: "planned", flags: ["lander"] }]);
    const out = ok(["--once"], landerMachine("gpt-lander"));
    expect(out).toContain("  prd-a: started headless");
    expect(JSON.parse(readFileSync(join(sessions, "prd-a.json"), "utf8"))).toMatchObject({ cli: "codex" });
    expect(codexRuns()[0].model).toBe("gpt-lander");
  });

  it("a lander topic whose setting names a model nobody runs is refused with the model named, and nothing starts", () => {
    setRows([{ topic: "a", state: "planned", flags: ["lander"] }]);
    const out = ok(["--once"], landerMachine("warble-3"));
    expect(out).toContain('"warble-3"');
    expect(out).not.toContain("started headless");
    expect(codexRuns()).toEqual([]);
    expect(openCalls()).toEqual([]);
  });

  it("a Codex launch that fails opens no tab and starts nothing", () => {
    setRows([{ topic: "a", state: "planned" }]);
    const out = ok(["--once"], { ...codexMachine(), ...SILENT(), RISA_HEADLESS_WAIT: "0" });
    expect(out).toContain("prd-a: its Codex launch failed");
    expect(out).toContain("nothing started");
    expect(openCalls()).toEqual([]);
    expect(existsSync(join(root, "repo", ".loops", "a"))).toBe(false);
  });

  // RISA-4035: a failed Codex start counts as the death check's deaths; at the limit it is no
  // longer launched but asked about, and its orderer hears once, with the failure line.
  describe("a Codex start that keeps failing", () => {
    useTickProcess();
    // A wait the silent fake outlives, so its call is written before the launch stops it: a
    // zero deadline could stop it first (the wave 82 flake).
    const FAILS = () => ({ ...SILENT(), RISA_HEADLESS_WAIT: "3" });
    /** One tick in this process on the Codex machine, EXTRA in its environment; TOLD its mailbox. */
    const tickOnce = async (
      /** @type {Record<string, string>} */ extra,
      /** @type {string[]} */ told = [],
    ) => {
      const { pathsOf, tick } = await loadDispatch();
      const env = { ...fixtureEnv, ...codexMachine(), ...extra };
      Object.assign(process.env, env);
      return tick(pathsOf(main, env), { env, say: () => {}, tell: (t) => void told.push(t) });
    };
    // The fixture's rm.sh leaves the branch a failed start made; the next start makes it again.
    const launched = async (/** @type {string} */ topic) => {
      try {
        git(main, "branch", "-D", `prd/${topic}`);
      } catch {
        /* no start made one */
      }
      const was = codexRuns().length > 0;
      await killRuns();
      return was;
    };

    it("stops launching at the limit, asks with the failure line, and tells its orderer once", async () => {
      const { writeGo } = await import(scripts("scheduling/wave-min.ts"));
      writeGo(join(loops, ".wave-go"), "c", {
        by: "coordinator",
        why: "one bug",
        at: "2026-12-06T00:00:00Z",
      });
      setRows([{ topic: "c", state: "planned" }]);
      /** @type {string[]} */
      const told = [];
      for (let i = 0; i < 2; i++) {
        const r = await tickOnce(FAILS(), told);
        expect(r.action).toBe("start");
        expect(await launched("c")).toBe(true);
      }
      const line = dstate().codexFailed["prd-c"];
      expect(line).toBeTruthy();
      expect(dstate().reopens["prd-c"]).toBe(2);
      expect(told).toHaveLength(1);
      expect(told[0]).toContain(line);
      const third = await tickOnce(FAILS(), told);
      expect(third.action).toBe("ask");
      expect(await launched("c")).toBe(false);
      expect(third.lines.join("\n")).toContain(line);
      // While the ask is open the topic waits on it: still no launch.
      expect((await tickOnce(FAILS(), told)).action).not.toBe("start");
      expect(codexRuns()).toEqual([]);
      expect(told).toHaveLength(1);
      setRows([]);
    });

    it("one success after a failure clears its count", async () => {
      setRows([{ topic: "d", state: "planned" }]);
      // The state one failed launch leaves (the case above counts them), written: a failure waits out the silent fake.
      writeFileSync(
        join(loops, ".dispatch.json"),
        JSON.stringify({ reopens: { "prd-d": 1 }, codexFailed: { "prd-d": "headless: prd-d didn't start" } }),
      );
      const r = await tickOnce({ FAKE_CODEX_SCRIPT: "", RISA_HEADLESS_WAIT: "10" });
      expect(r.lines.join("\n")).toContain("prd-d: started headless");
      expect(dstate().reopens?.["prd-d"]).toBeUndefined();
      expect(dstate().codexFailed?.["prd-d"]).toBeUndefined();
    });
  });
});

/** What dispatch makes of an orchestrator on the parrot, and its session started: each answer, as JSON. */
const THIRD = (/** @type {string} */ from) => `
import { sessionLine } from "${from}/dispatch/session-line.ts";
import { pick } from "${from}/scheduling/pick.ts";
import { pathsOf } from "${from}/dispatch/state.ts";
import { limitsOf } from "${from}/dispatch/step-limits.ts";
import { loadMachineConfig } from "${from}/config/machine.ts";
import { programFor } from "${from}/sessions/program-choice.ts";
const [main] = process.argv.slice(1);
const facts = (env) => {
  const f = { now: Date.now(), ownDrains: {}, ownKinds: {}, pinDrains: {}, rows: [{ topic: "t", state: "planned" }] };
  const { acct } = limitsOf(pathsOf(main, env), { facts: f, records: [] }, env, (l) => console.error(l));
  const { action, why } = pick(f);
  return { drain: f.ownDrains.parrot, kinds: f.ownKinds, usage: f.drain.state, login: acct.logins.all.find((l) => l.own), action, why };
};
const agent = programFor({ role: "orchestrator", machine: loadMachineConfig() });
const { PARROT_HOME: _home, ...flown } = process.env;
console.log(JSON.stringify({
  line: sessionLine({ kind: "prd", topic: "t", dir: main, wrapper: "/b/session.sh", agent }),
  full: facts(process.env),
  out: facts({ ...flown, RISA_USAGE_DIR: main + "/none" }),
}));
`;

describe("a third agent program in dispatch", () => {
  it("gets a start, a drain reading and a login fact from its one new file", () => {
    const repo = testTempDir("dispatch-third-");
    copyLoops(repo, {
      roots: [
        "loops/dispatch/step-limits.ts",
        "loops/dispatch/session-line.ts",
        "loops/sessions/headless.ts",
      ],
    });
    const from = join(repo, "loops");
    writeFileSync(join(from, "providers", "adapters", "parrot.ts"), PARROT);
    const usage = join(repo, "usage");
    const files = join(repo, "sessions", ".headless");
    for (const dir of [usage, files]) mkdirSync(dir, { recursive: true });
    const machineFile = join(repo, "machine.json");
    writeFileSync(
      machineFile,
      JSON.stringify({ repos: [], agents: { orchestrator: { cli: "parrot", model: "squawk" } } }),
    );
    const at = new Date().toISOString();
    const resetsAt = new Date(Date.now() + 3600_000).toISOString();
    writeFileSync(
      join(usage, "p.json"),
      JSON.stringify({
        session: "p",
        pid: 1,
        account: `parrot:${repo}`,
        windows: { fiveHour: { percent: 100, at, resetsAt } },
      }),
    );
    const env = childEnv({
      PATH: process.env.PATH,
      HOME: join(repo, "home"),
      RISA_CONFIG: FIXTURE_CONFIG,
      RISA_MACHINE_CONFIG: machineFile,
      RISA_ACCOUNT_STATE: join(repo, "account.json"),
      RISA_SESSIONS_DIR: join(repo, "sessions"),
      RISA_USAGE_DIR: usage,
      RISA_USAGE_WATCH: "",
      RISA_LOGIN_CHECK: "",
      RISA_CLAUDE_BIN: "/usr/bin/true",
      RISA_MAIN: repo,
      PARROT_HOME: repo,
    });
    const node = (/** @type {string[]} */ args) =>
      runGroup(process.execPath, args, { encoding: "utf8", cwd: repo, env });
    const r = node(["--input-type=module", "-e", THIRD(from), repo]);
    expect(r.status, String(r.stderr)).toBe(0);
    const said = JSON.parse(String(r.stdout));
    expect(said.line).toContain("--headless --cli parrot -- --model squawk ");
    expect(said.line).toContain('"$(RISA_AGENT_CLI=parrot /b/prompt.sh orchestrator t --auto)"');
    // Its own limit holds its kind, the machine's accounts untouched.
    expect(said.full).toMatchObject({
      kinds: { prd: "parrot" },
      drain: { state: "limited" },
      usage: "normal",
      login: { name: "Parrot", own: "parrot", loggedIn: true },
    });
    expect(said.full.action).not.toBe("start");
    expect(said.full.why).toContain("Parrot usage is limited");
    // Logged out, it holds it too.
    expect(said.out).toMatchObject({
      drain: { state: "draining", why: "Parrot is logged out (run parrot perch)" },
      login: { loggedIn: false },
    });

    const started = node([
      join(from, "sessions", "headless.ts"),
      ...["launch", "prd-t", "prd", "--display", "prd-t", "--cli", "parrot", "--", "the", "work"],
    ]);
    const pid = Number(/^pid=(\d+)$/m.exec(String(started.stdout))?.[1]);
    try {
      expect(started.status, String(started.stderr)).toBe(0);
      expect(String(started.stdout)).toMatch(/^cli=parrot$/m);
      expect(readFileSync(join(files, "prd-t"), "utf8")).toBe("the work\n");
    } finally {
      if (pid) process.kill(-pid, "SIGKILL");
    }
  });
});
