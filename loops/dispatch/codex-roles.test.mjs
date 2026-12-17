// The orchestrator and topic-planner roles on Codex (codex-adapter-later-2 slice 4): the
// machine config's two roles, the adapter's kind-to-role and headless kinds, sessionLine's
// Codex line, and a tick on dispatch-fixture.mjs's throwaway repo whose `prd` start runs the
// real session.sh and headless.ts against the fake app-server (test-support/fake-codex-app-server.ts)
// first on PATH as `codex` (nothing real is started). All projects, machines and models are fictional.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { sessionLine } from "./base.ts";
import { machineProblems } from "../config/machine.ts";
import { agentFor, agentRoleOfKind, headlessHere } from "../sessions/agent-cli.ts";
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
  useDispatchRepo,
} from "./dispatch-fixture.mjs";
import { loadDispatch, useTickProcess } from "./dispatch-place-fixture.ts";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";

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
  it("maps a topic planner to topic-planner, an orchestrator and a slice to their own", () => {
    expect(agentRoleOfKind("plan")).toBe("topic-planner");
    expect(agentRoleOfKind("prd")).toBe("orchestrator");
    expect(agentRoleOfKind("slice")).toBe("slice");
  });

  it("headlessHere answers every kind, whichever role runs on Codex and whatever headless lists", () => {
    expect(headlessHere({ ...machine(CODEX_ORCH), headless: [] })).toEqual([...HEADLESS_KINDS]);
  });
});

describe("sessionLine on Codex", () => {
  const s = /** @type {const} */ ({ topic: "t", dir: "/l/t", wrapper: "/b/session.sh", model: "opus" });

  it("a prd start: headless, --cli codex, the role's model, the Codex prompt env, no Remote Control", () => {
    const agent = agentFor("orchestrator", machine(CODEX_ORCH));
    const line = sessionLine({ ...s, kind: "prd", agent });
    expect(line).toContain(" prd-t --auto --managed --headless --cli codex -- ");
    expect(line).toContain("--model gpt-test ");
    expect(line).not.toContain("--model opus");
    expect(line).toContain('"$(RISA_AGENT_CLI=codex /b/prompt.sh orchestrator t --auto)"');
    expect(line).not.toContain("--remote-control");
  });

  it("with no agents entry, the line is as without an agent, for both kinds", () => {
    for (const kind of /** @type {const} */ (["prd", "plan"])) {
      const agent = agentFor(agentRoleOfKind(kind), machine(undefined));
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
  // Ends every run's driver (its group, the app-server in it) and forgets the runs.
  const killRuns = () => {
    for (const run of codexRuns()) {
      for (const target of [-run.ppid, run.ppid, run.pid])
        try {
          process.kill(target, "SIGKILL");
        } catch {
          /* gone */
        }
      rmSync(run.file);
    }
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
    const launched = (/** @type {string} */ topic) => {
      try {
        git(main, "branch", "-D", `prd/${topic}`);
      } catch {
        /* no start made one */
      }
      const was = codexRuns().length > 0;
      killRuns();
      return was;
    };

    it("stops launching at the limit, asks with the failure line, and tells its orderer once", async () => {
      const { writeGo } = await import(scripts("dispatch/wave-min.ts"));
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
        expect(launched("c")).toBe(true);
      }
      const line = dstate().codexFailed["prd-c"];
      expect(line).toBeTruthy();
      expect(dstate().reopens["prd-c"]).toBe(2);
      expect(told).toHaveLength(1);
      expect(told[0]).toContain(line);
      const third = await tickOnce(FAILS(), told);
      expect(third.action).toBe("ask");
      expect(launched("c")).toBe(false);
      expect(third.lines.join("\n")).toContain(line);
      // While the ask is open the topic waits on it: still no launch.
      expect((await tickOnce(FAILS(), told)).action).not.toBe("start");
      expect(codexRuns()).toEqual([]);
      expect(told).toHaveLength(1);
      setRows([]);
    });

    it("one success after a failure clears its count", async () => {
      setRows([{ topic: "d", state: "planned" }]);
      await tickOnce(FAILS());
      expect(launched("d")).toBe(true);
      expect(dstate().reopens["prd-d"]).toBe(1);
      const r = await tickOnce({ FAKE_CODEX_SCRIPT: "", RISA_HEADLESS_WAIT: "10" });
      expect(r.lines.join("\n")).toContain("prd-d: started headless");
      expect(dstate().reopens?.["prd-d"]).toBeUndefined();
      expect(dstate().codexFailed?.["prd-d"]).toBeUndefined();
    });
  });
});
