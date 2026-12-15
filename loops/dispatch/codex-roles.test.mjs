// The orchestrator and topic-planner roles on Codex (codex-adapter-later-2 slice 4): the
// machine config's two roles, the adapter's kind-to-role and headless kinds, sessionLine's
// Codex line, and a tick on dispatch-fixture.mjs's throwaway repo whose `prd` start runs the
// real session.sh and headless.ts against a fake `codex` first on PATH (nothing real is
// started). All projects, machines and models are fictional.
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { sessionLine } from "./base.ts";
import { machineProblems } from "../config/machine.ts";
import { agentFor, agentRoleOfKind, headlessHere } from "../sessions/agent-cli.ts";
import {
  HERE,
  ok,
  openCalls,
  root,
  scripts,
  sessions,
  setRows,
  state,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";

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

  it("headlessHere adds prd for a Codex orchestrator and plan for a Codex topic planner, whatever headless lists", () => {
    expect(headlessHere({ ...machine(CODEX_ORCH), headless: [] })).toEqual(["prd"]);
    expect(headlessHere(machine({ "topic-planner": { cli: "codex", model: "m" } }))).toEqual(["plan"]);
    // The one-shot planner job is not the topic planner.
    expect(headlessHere(machine({ planner: { cli: "codex", model: "m" } }))).toEqual([]);
    expect(headlessHere(machine({ orchestrator: { cli: "claude" } }))).toEqual([]);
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

  // Codex's session id, as its first `--json` event gives it (fictional).
  const THREAD = "0199a7c4-2b3e-7f10-9d2c-5e6f7a8b9c0d";
  // The fake codex: its call to <state>/codex.json, the first event (none with FAKE_CODEX
  // silent), then a sleep, killed by the test (gone on its own after two minutes).
  const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
fs.writeFileSync(path.join(process.env.STUB_STATE, "codex.json"), JSON.stringify({ argv: process.argv.slice(2), pid: process.pid }));
if (process.env.FAKE_CODEX !== "silent") console.log(JSON.stringify({ type: "thread.started", thread_id: "${THREAD}" }));
setTimeout(() => process.exit(0), 120000);
`;

  beforeAll(() => {
    // The real wrapper and launch over the fixture's stand-ins; a prompt that says its CLI.
    for (const f of ["sessions/session.sh", "sessions/headless.ts", "shared/lib.sh"])
      copyFileSync(join(HERE, "..", f), scripts(f));
    writeFileSync(
      scripts("prompt.sh"),
      `#!/usr/bin/env bash\necho "the prompt on \${RISA_AGENT_CLI:-claude}"\n`,
    );
    writeFileSync(join(root, "bin", "codex"), FAKE_CODEX);
    for (const f of [scripts("sessions/session.sh"), scripts("prompt.sh"), join(root, "bin", "codex")])
      chmodSync(f, 0o755);
  });

  afterEach(() => {
    const file = join(state, "codex.json");
    if (!existsSync(file)) return;
    const { pid } = JSON.parse(readFileSync(file, "utf8"));
    for (const target of [-pid, pid])
      try {
        process.kill(target, "SIGKILL");
      } catch {
        /* gone */
      }
  });

  const codexMachine = () => {
    const file = join(root, "machine-codex.json");
    writeFileSync(file, JSON.stringify({ repos: [], agents: CODEX_ORCH }));
    return { RISA_MACHINE_CONFIG: file, STUB_NEW_MAKE: "1", RISA_HEADLESS_WAIT: "10" };
  };

  it("a prd start records a headless session with cli codex, on the role's model and the Codex prompt", () => {
    setRows([{ topic: "a", state: "planned" }]);
    const out = ok(["--once"], codexMachine());
    expect(out).toContain("  prd-a: started headless");
    const record = JSON.parse(readFileSync(join(sessions, "prd-a.json"), "utf8"));
    expect(record).toMatchObject({ cli: "codex", headless: "true", kind: "prd" });
    const { argv } = JSON.parse(readFileSync(join(state, "codex.json"), "utf8"));
    expect(argv.slice(0, 3)).toEqual(["exec", "-m", "gpt-test"]);
    expect(argv.at(-1)).toContain("the prompt on codex");
    expect(openCalls()).toEqual([]);
  });

  it("a Codex launch that fails opens no tab and starts nothing", () => {
    setRows([{ topic: "a", state: "planned" }]);
    const out = ok(["--once"], { ...codexMachine(), FAKE_CODEX: "silent", RISA_HEADLESS_WAIT: "0" });
    expect(out).toContain("prd-a: headless launch failed");
    expect(out).toContain("nothing started");
    expect(openCalls()).toEqual([]);
    expect(existsSync(join(root, "repo", ".loops", "a"))).toBe(false);
  });
});
