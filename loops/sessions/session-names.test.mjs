// Session names for the outside (RISA-799, RISA-914): session.sh qualifies
// claude's --remote-control name and passes it as --name (and the main backlog's
// tab title), against a throwaway repo with the scripts copied in and a stub
// claude (RISA_CLAUDE_BIN); session requests' matchers
// still find each kind on the new process args; and a pushed question leads with
// the asking session's label (commands/ask-front.ts).
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { keptPersona, machineHeld, machinePersona, userFacing, wornBy } from "./captain.ts";
import { label, personaFor, poolOf, shortLabel } from "../roles/persona.ts";
import { backlogRemoteOf } from "./request-decision.ts";
import { displayName, personaOf, readDisplayName, sessionLabel, startName } from "./session-names.ts";
import { pushLabel } from "../commands/ask-facts.ts";
import { actAs } from "../test-support/in-process.ts";
import { recordVerdict } from "../review/door.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT = loadConfig().config.name;
const CLAUDE = "claude-stub";
const ENV = { RISA_CLAUDE_BIN: CLAUDE };

// Records its args, one per line, and exits.
const STUB = `#!/usr/bin/env bash
mkdir -p "$STUB_STATE"
printf '%s\\n' "$@" > "$STUB_STATE/args"
`;

let root, main, sessions, state, stub, noneConfig, env;
const scripts = (f) => join(main, "loops", f);
const record = (name) => JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));
const record_ = (dir, name) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
const argsSeen = () => readFileSync(join(state, "args"), "utf8").replace(/\n$/, "").split("\n");
/** The value after FLAG in ARGS, or undefined. */
const after = (args, flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
/** The process's command line as ps shows it: the matchers' input. */
const psLine = (args) => [CLAUDE, ...args].join(" ");
const wrap = (name, claudeArgs, extra = {}) => {
  const r = spawnSync("bash", [scripts("sessions/session.sh"), name, "--", ...claudeArgs], {
    cwd: main,
    encoding: "utf8",
    env: { ...env, ...extra },
  });
  expect(r.status, r.stderr).toBe(0);
  return { ...r, args: argsSeen() };
};
/** One start shared by the cases that read it (RISA-3569): run once per name, args and env, its record kept. */
const shared = new Map();
const wrapShared = (name, claudeArgs, extra = {}) => {
  const key = JSON.stringify([name, claudeArgs, extra]);
  if (!shared.has(key)) shared.set(key, { ...wrap(name, claudeArgs, extra), record: record(name) });
  return shared.get(key);
};
const PRD_START = /** @type {[string, string[]]} */ (["prd-t", ["--remote-control", "prd-t", "x"]]);
const BACKLOG_START = /** @type {[string, string[]]} */ ([
  "backlog",
  ["--remote-control", "Janeway", "a prompt"],
]);
const TRIAGE_START = /** @type {[string, string[]]} */ ([
  "backlog-triage",
  ["--remote-control", "backlog - triage", "x"],
]);

beforeAll(() => {
  root = realpathSync(tempDir("session-names-test-"));
  main = join(root, "repo");
  sessions = join(root, "sessions");
  state = join(root, "state");
  mkdirSync(join(root, "bin"));
  stub = join(root, "bin", CLAUDE);
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  noneConfig = join(root, "machine-none.json");
  writeFileSync(noneConfig, JSON.stringify({ flavor: "none", repos: [] }));
  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  mkdirSync(join(main, "loops"));
  copyLoops(main, {
    roots: [
      "sessions/sessions.ts",
      "sessions/session-names.ts",
      "sessions/captain.ts",
      "config/host.ts",
      "config/machine.ts",
      "config/config.ts",
    ].map((f) => `loops/${f}`),
    extra: ["shared/lib.sh", "sessions/session.sh"],
  });
  env = {
    ...process.env,
    ...compileCache(root),
    TRUNK: "dev",
    RISA_CLAUDE_BIN: stub,
    RISA_SESSIONS_DIR: sessions,
    RISA_MACHINE_CONFIG: "",
    STUB_STATE: state,
  };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(state, { recursive: true, force: true });
  rmSync(sessions, { recursive: true, force: true });
});

/** The record hotfix-arm.ts leaves before a hotfix's first start: who started it. */
const startedBy = (name, by) => {
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ kind: "hotfix", by }));
};

describe("whether a session is interactive: it talks to the user itself (RISA-5728)", () => {
  it.each([
    ["the main backlog session", { name: "backlog", kind: "backlog" }, true],
    [
      "the main one, whatever its record says",
      { name: "backlog", kind: "backlog", interactive: false },
      true,
    ],
    ["a marked extra one", { name: "backlog-x", kind: "backlog", interactive: true }, true],
    ["an unmarked extra one", { name: "backlog-x", kind: "backlog", interactive: false }, false],
    ["an extra one from before the marks", { name: "backlog-x", kind: "backlog" }, true],
    [
      "a marked researcher",
      { name: "researcher-x", kind: "backlog", role: "researcher", interactive: true },
      true,
    ],
    [
      "an unmarked researcher",
      { name: "researcher-x", kind: "backlog", role: "researcher", interactive: false },
      false,
    ],
    ["a task", { name: "task-x", kind: "backlog", role: "task", interactive: true }, false],
    ["the user's hotfix", { name: "hotfix-x", kind: "hotfix", by: "user" }, true],
    ["an agent's", { name: "hotfix-x", kind: "hotfix", by: "agent" }, false],
    ["one nobody is recorded for", { name: "hotfix-x", kind: "hotfix" }, false],
    ["the inbox", { name: "inbox", kind: "inbox" }, true],
    ["a planner", { name: "plan-x", kind: "plan" }, false],
    ["a kind nobody knows", { name: "x", kind: "" }, false],
  ])("%s", (_who, session, says) => {
    expect(userFacing(session)).toBe(says);
  });
});

describe("session.sh names the session for the outside", () => {
  it("the main backlog: `Adm <given> · backlog (<project>)`, its --name; the record keeps the admiral", () => {
    const shown = `Adm Janeway · backlog (${PROJECT})`;
    const r = wrapShared(...BACKLOG_START);
    expect(after(r.args, "--remote-control")).toBe(shown);
    expect(after(r.args, "--name")).toBe(shown);
    expect(r.args.at(-1)).toBe("a prompt");
    expect(r.record).toMatchObject({ kind: "backlog", remote: "Janeway" });
  });

  it("a hotfix the user started: `Lcdr <its hashed name> · hotfix-t (<project>)`, the same on a second start", () => {
    startedBy("hotfix-t", "user");
    const shown = `${shortLabel(personaFor("hotfix", "hotfix-t"))} · hotfix-t (${PROJECT})`;
    expect(shortLabel(personaFor("hotfix", "hotfix-t"))).toMatch(/^Lcdr \S+$/);
    for (let i = 0; i < 2; i++) {
      const r = wrap("hotfix-t", ["--remote-control", "hotfix-t", "x"]);
      expect(after(r.args, "--remote-control")).toBe(shown);
      expect(after(r.args, "--name")).toBe(shown);
      expect(record("hotfix-t").remote).toBe("hotfix-t");
    }
  });

  it("a session the user doesn't talk to wears no persona (RISA-1688)", () => {
    const r = wrapShared(...PRD_START);
    expect(after(r.args, "--remote-control")).toBe(`prd-t (${PROJECT})`);
    expect(after(r.args, "--name")).toBe(`prd-t (${PROJECT})`);
    // A planner and a slice, as session.sh asks for their names (the start above proves the ask).
    for (const [name, kind] of [
      ["plan-t", "plan"],
      ["slice-t-1", "slice"],
    ])
      expect(startName({ name, kind, remote: name, project: PROJECT }).display, name).toBe(
        `${name} (${PROJECT})`,
      );
    // A hotfix an agent started (its record's by, risa hotfix --by; session.sh reads it in sessions.test's hotfix --open).
    expect(
      startName({ name: "hotfix-a", kind: "hotfix", remote: "hotfix-a", project: PROJECT, by: "agent" })
        .display,
    ).toBe(`hotfix-a (${PROJECT})`);
    expect(personaOf({ name: "hotfix-a", kind: "hotfix", by: "coordinator" })).toBeNull();
    expect(personaOf({ name: "hotfix-a", kind: "hotfix", by: "user" })).toEqual(
      personaFor("hotfix", "hotfix-a"),
    );
    expect(personaOf({ name: "inbox", kind: "inbox" })).toEqual(personaFor("inbox", "inbox"));
    expect(personaOf({ name: "recover", kind: "recovery" })).toBeNull();
  });

  it("a `backlog - <name>` request session gets the project and no persona", () => {
    const r = wrapShared(...TRIAGE_START);
    expect(after(r.args, "--remote-control")).toBe(`backlog - triage (${PROJECT})`);
    expect(after(r.args, "--name")).toBe(`backlog - triage (${PROJECT})`);
    expect(r.record.remote).toBe("backlog - triage");
  });

  it("under flavor none, no persona", () => {
    const none = { RISA_MACHINE_CONFIG: noneConfig };
    // The inbox wears a persona under the default flavor: here session.sh's names read the machine's.
    expect(after(wrap("inbox", ["--remote-control", "inbox", "x"], none).args, "--remote-control")).toBe(
      `inbox (${PROJECT})`,
    );
    expect(displayName({ name: "prd-t", kind: "prd", remote: "prd-t", project: PROJECT }, "none")).toBe(
      `prd-t (${PROJECT})`,
    );
  });

  it("a qualified name isn't qualified twice, in either order or spelling of the flag", () => {
    const q = `Capt Sisko · prd-t (${PROJECT})`;
    // Both orders, as session.sh asks for them (the start below proves the ask).
    const old = `prd-t (${PROJECT}) · Captain Sisko`;
    for (const remote of [q, old])
      expect(startName({ name: "prd-t", kind: "prd", remote, project: PROJECT }).display).toBe(remote);
    const eq = wrap("hotfix-trim", [`--remote-control=hotfix-trim (${PROJECT})`, "x"]);
    // A fresh hotfix leads with the conversation id it records (RISA-1186), after its settings
    // (the inbox keys, offload-last-hop-4).
    expect(eq.args.slice(0, 1)).toEqual(["--settings"]);
    expect(eq.args.slice(eq.args.indexOf("--session-id"))).toEqual([
      "--session-id",
      record("hotfix-trim").session,
      "--permission-mode",
      "auto",
      "--remote-control",
      `hotfix-trim (${PROJECT})`,
      "--name",
      `hotfix-trim (${PROJECT})`,
      "x",
    ]);
    expect(record("hotfix-trim").remote).toBe(`hotfix-trim (${PROJECT})`);
    expect(
      displayName({ name: "backlog", kind: "backlog", remote: `backlog (${PROJECT})`, project: PROJECT }),
    ).toBe(`backlog (${PROJECT})`);
  });

  // `-n` is read as `--name` by the program's words (words.test.mjs).
  it("args that carry --name keep theirs", () => {
    const r = wrap("prd-t", ["--remote-control", "prd-t", "--name", "mine", "x"]);
    expect(r.args.filter((a) => a === "--name" || a === "-n")).toEqual(["--name"]);
    expect(after(r.args, "--name")).toBe("mine");
    expect(after(r.args, "--remote-control")).toBe(`prd-t (${PROJECT})`);
  });

  it("no --remote-control: neither name is added", () => {
    const r = wrap("prd-t", ["--model", "sonnet", "x"]);
    expect(r.args.slice(-3)).toEqual(["--model", "sonnet", "x"]);
    expect(r.args).not.toContain("--name");
    expect(record("prd-t").remote).toBeUndefined();
  });
});

describe("a researcher wears the researcher persona; a task none (RISA-2082)", () => {
  const roled = (name, role, remote, flags = []) => {
    const r = runGroup(
      "bash",
      [
        scripts("sessions/session.sh"),
        name,
        "--kind",
        "backlog",
        "--role",
        role,
        ...flags,
        "--",
        "--remote-control",
        remote,
        "x",
      ],
      { cwd: main, encoding: "utf8", env, limit: 30 },
    );
    expect(r.status, r.stderr).toBe(0);
    return argsSeen();
  };

  it("a researcher's display name, label and record; a task's plain name", () => {
    const p = personaFor("researcher", "backlog-dig");
    expect(p).not.toBeNull();
    const shown = `${shortLabel(p)} · backlog - dig (${PROJECT})`;
    const args = roled("backlog-dig", "researcher", "backlog - dig", ["--interactive"]);
    expect(after(args, "--remote-control")).toBe(shown);
    expect(after(args, "--name")).toBe(shown);
    expect(record("backlog-dig")).toMatchObject({
      kind: "backlog",
      role: "researcher",
      interactive: true,
      remote: "backlog - dig",
    });
    // Unmarked, it wears none, whatever its record from before says (RISA-5728).
    const plain = roled("backlog-dig", "researcher", "backlog - dig");
    expect(after(plain, "--remote-control")).toBe(`backlog - dig (${PROJECT})`);
    expect(record("backlog-dig").interactive).toBe(false);
    expect(sessionLabel({ ...record("backlog-dig"), name: "backlog-dig" })).toBe("");
    const rec = { name: "backlog-dig", kind: "backlog", remote: "backlog - dig", role: "researcher" };
    expect(sessionLabel(rec)).toBe(label(p));
    expect(wornBy("backlog-dig", { kind: "backlog", role: "researcher" })).toBe(p.name);

    // A task's role, as session.sh passes it to its names (the start above proves the pass).
    expect(
      startName({
        name: "backlog-ship-v1",
        kind: "backlog",
        role: "task",
        remote: "backlog - ship-v1",
        project: PROJECT,
      }).display,
    ).toBe(`backlog - ship-v1 (${PROJECT})`);
    expect(personaOf({ name: "backlog-ship-v1", kind: "backlog", role: "task" })).toBeNull();
    // Interactive, and found by its area.
    const lead = { name: "lead-tides", kind: "backlog", role: "lead", interactive: true };
    expect([userFacing(lead), personaOf(lead)]).toEqual([true, null]);
    expect(wornBy("backlog-ship-v1", { kind: "backlog", role: "task" })).toBeNull();
    // The main backlog and a plain request, as before.
    expect(personaOf({ name: "backlog", kind: "backlog", remote: "Morrow" })).toEqual({
      rank: "Admiral",
      name: "Morrow",
    });
    expect(personaOf({ name: "backlog-triage", kind: "backlog", remote: "backlog - triage" })).toBeNull();
    expect(wornBy("backlog-triage", { kind: "backlog" })).toBeNull();
  });

  it("two researchers on one machine wear different names: a live one's is held", () => {
    const pool = poolOf("researcher", "starfleet");
    expect(pool.length).toBeGreaterThan(1);
    // Two names whose hashed researchers are the same.
    const first = "backlog-r0";
    const want = personaFor("researcher", first).name;
    let second = "";
    for (let i = 1; !second; i++)
      if (personaFor("researcher", `backlog-r${i}`).name === want) second = `backlog-r${i}`;
    const repo = join(root, "machine-repo");
    const dir = join(repo, ".loops", ".sessions");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${first}.json`),
      JSON.stringify({ kind: "backlog", role: "researcher", pid: 1 }),
    );
    writeFileSync(
      join(dir, `${second}.json`),
      JSON.stringify({ kind: "backlog", role: "researcher", pid: 2 }),
    );
    const machine = { repos: [{ path: repo }] };
    const live = (r) => r.pid === 1;
    expect(machineHeld({ machine, live, flavor: "starfleet" })).toEqual([want]);
    const p = machinePersona("researcher", second, "starfleet", { sessions: dir, machine, live });
    expect(p.name).not.toBe(want);
    // The stepped one is kept, in its record and by startName's keep.
    expect(keptPersona("researcher", second, p, "starfleet")).toBe(p.name);
    expect(record_(dir, second).persona).toBe(p.name);
    // A task's record holds no name.
    writeFileSync(join(dir, `${first}.json`), JSON.stringify({ kind: "backlog", role: "task", pid: 1 }));
    expect(machineHeld({ machine, live, flavor: "starfleet" })).toEqual([]);
    expect(
      startName({
        name: "backlog-ship",
        kind: "backlog",
        role: "task",
        remote: "backlog - ship",
        project: "p",
      }),
    ).toEqual({ display: "backlog - ship (p)", persona: "" });
  });
});

describe("a display name read back (RISA-1039)", () => {
  const P = "caretook";
  const main = { name: "backlog", kind: "backlog", project: P };

  it("leads with the abbreviated rank: `Adm Morrow · backlog (caretook)`", () => {
    expect(displayName({ ...main, remote: "Morrow" })).toBe("Adm Morrow · backlog (caretook)");
    const lcdr = personaFor("hotfix", "hotfix-x");
    expect(
      displayName({ name: "hotfix-x", kind: "hotfix", by: "user", remote: "hotfix-x", project: P }),
    ).toBe(`${shortLabel(lcdr)} · hotfix-x (caretook)`);
    // A marked extra backlog session draws from the backlog's pool; one from before the marks has none.
    const extra = { name: "backlog-x", kind: "backlog", remote: "backlog - x", project: P };
    expect(displayName({ ...extra, interactive: true })).toBe(
      `${shortLabel(personaFor("backlog", "backlog-x"))} · backlog - x (caretook)`,
    );
    expect(displayName(extra)).toBe("backlog - x (caretook)");
  });

  it("an old-order name is qualified and reads back to the same role, project and persona", () => {
    const old = "backlog (caretook) · Admiral Morrow";
    expect(displayName({ ...main, remote: old })).toBe(old);
    const back = { name: "backlog", project: P, persona: { rank: "Admiral", name: "Morrow" } };
    expect(readDisplayName(old)).toEqual(back);
    expect(readDisplayName("Adm Morrow · backlog (caretook)")).toEqual(back);
    expect(readDisplayName("hotfix-x (caretook) · Lieutenant Commander Scott")).toEqual({
      name: "hotfix-x",
      project: P,
      persona: { rank: "Lieutenant Commander", name: "Scott" },
    });
    expect(readDisplayName("Lcdr Scott · hotfix-x (caretook)")?.persona).toEqual({
      rank: "Lieutenant Commander",
      name: "Scott",
    });
    // The main backlog's persona from a qualified record, either order; the push label keeps the full rank.
    for (const remote of [old, "Adm Morrow · backlog (caretook)"]) {
      expect(personaOf({ ...main, remote })).toEqual({ rank: "Admiral", name: "Morrow" });
      expect(sessionLabel({ ...main, remote })).toBe("Admiral Morrow");
    }
    expect(readDisplayName("backlog - triage (caretook)")).toEqual({
      name: "backlog - triage",
      project: P,
      persona: null,
    });
    expect(readDisplayName("Morrow")).toBeNull();
  });

  it("the main backlog's persona from a bare remote: one word of letters only (RISA-1019)", () => {
    expect(personaOf({ ...main, remote: "Morrow" })).toEqual({ rank: "Admiral", name: "Morrow" });
    expect(personaOf({ ...main, remote: "backlog" })).toBeNull();
    expect(personaOf({ ...main, remote: "Mor row" })).toBeNull();
    expect(personaOf({ ...main, remote: "Morrow2" })).toBeNull();
    expect(personaOf({ ...main, remote: null })).toBeNull();
  });

  it("under flavor none, `<name> (<project>)` as before", () => {
    expect(displayName({ ...main, remote: "backlog" }, "none")).toBe("backlog (caretook)");
    expect(displayName({ name: "prd-t", kind: "prd", remote: "prd-t", project: P }, "none")).toBe(
      "prd-t (caretook)",
    );
  });

  it("the matchers find each kind under either order", () => {
    for (const remote of ["Adm Ross · backlog (caretook)", "backlog (caretook) · Admiral Ross"]) {
      const ps = psLine(["--remote-control", remote, "x"]);
      expect(backlogRemoteOf(ps, ENV), remote).toBe("backlog");
    }
    const req = psLine(["--remote-control", "backlog - triage (caretook)", "x"]);
    expect(backlogRemoteOf(req, ENV)).toBe("backlog-triage");
  });
});

describe("the matchers on the new process args, unchanged", () => {
  it("the main backlog under an admiral the old captain matchers don't know is still the backlog", () => {
    const { args } = wrapShared(...BACKLOG_START);
    const ps = psLine(args);
    expect(ps).toContain(`--remote-control Adm Janeway · backlog (${PROJECT})`);
    expect(backlogRemoteOf(ps, ENV)).toBe("backlog");
    // The bare admiral, as it ran before: neither matcher knows it.
    expect(backlogRemoteOf(psLine(["--remote-control", "Janeway", "x"]), ENV)).toBeNull();
  });

  it("a request session is its own name, never the main backlog", () => {
    const ps = psLine(wrapShared(...TRIAGE_START).args);
    expect(backlogRemoteOf(ps, ENV)).toBe("backlog-triage");
  });

  it("an orchestrator is no backlog session", () => {
    const prd = psLine(wrapShared(...PRD_START).args);
    expect(backlogRemoteOf(prd, ENV)).toBeNull();
  });
});

describe("a pushed question carries the asking session's label", () => {
  let asks, skeptic, osa;
  beforeAll(() => {
    osa = join(root, "osa");
    mkdirSync(osa);
    writeFileSync(join(osa, "osascript"), "#!/bin/sh\n");
    chmodSync(join(osa, "osascript"), 0o755);
  });
  beforeEach(() => {
    asks = mkdtempSync(join(root, "asks-"));
    skeptic = mkdtempSync(join(root, "skeptic-"));
  });
  const Q = "Land wave 1 now?";
  const ask = (extra = {}, session = []) => {
    const id = recordVerdict(skeptic, {
      kind: "ask",
      verdict: "ask",
      why: "the user's call",
      topic: "demo",
      question: Q,
      offers: ["yes", "no"],
      askerClass: "waits",
    }).id;
    const r = spawnSync(
      "node",
      [
        join(HERE, "..", "commands/ask-front.ts"),
        "ask",
        "--topic",
        "demo",
        "--question",
        Q,
        "--option",
        "yes",
        "--option",
        "no",
        "--waits",
        "--skeptic",
        id,
        ...session,
      ],
      {
        encoding: "utf8",
        env: {
          ...env,
          PATH: `${osa}:${process.env.PATH}`,
          RISA_ASKS_DIR: asks,
          RISA_SKEPTIC_DIR: skeptic,
          ...extra,
        },
      },
    );
    expect(r.status, r.stderr).toBe(0);
    const stored = JSON.parse(readFileSync(join(asks, "a1.json"), "utf8"));
    expect(stored.text).toBe(Q);
    return r.stdout.split("\n")[1];
  };

  /** What the push of an ask leads with, asked of its function: the hotfix below runs the command. */
  const leads = (/** @type {Record<string, string>} */ extra = {}) => {
    const { leave } = actAs({ env: { ...env, ...extra } });
    try {
      return pushLabel("demo");
    } finally {
      leave();
    }
  };

  it("a user-started hotfix's push leads with its persona; the ask holds the bare question", () => {
    startedBy("hotfix-t", "user");
    const officer = label(personaFor("hotfix", "hotfix-t"));
    expect(ask({ RISA_SESSION_NAME: "hotfix-t" })).toBe(
      `Now send a PushNotification: ${officer} · demo: ${Q}`,
    );
  });

  it("an orchestrator's push, or an agent-started hotfix's, has no label (RISA-1688)", () => {
    expect(ask({ RISA_SESSION_NAME: "prd-t" })).toBe(`Now send a PushNotification: demo: ${Q}`);
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "hotfix-a.json"), JSON.stringify({ kind: "hotfix", by: "coordinator" }));
    expect(leads({ RISA_SESSION_NAME: "hotfix-a" })).toBe("");
  });

  it("the main backlog's leads with its record's admiral", () => {
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "backlog.json"), JSON.stringify({ kind: "backlog", remote: "Ross" }));
    expect(leads({ RISA_SESSION_NAME: "backlog" })).toBe("Admiral Ross · ");
  });

  it("a researcher's push leads with its persona; a task's has none (RISA-2082)", () => {
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "backlog-dig.json"),
      JSON.stringify({ kind: "backlog", role: "researcher" }),
    );
    expect(leads({ RISA_SESSION_NAME: "backlog-dig" })).toBe(
      `${label(personaFor("researcher", "backlog-dig"))} · `,
    );
    // A task's, from the role the push reads above.
    expect(sessionLabel({ name: "backlog-ship", kind: "backlog", role: "task" })).toBe("");
  });

  it("no label under none, without a session, or for a request session", () => {
    startedBy("hotfix-t", "user");
    expect(leads({ RISA_SESSION_NAME: "hotfix-t" })).not.toBe("");
    expect(leads({ RISA_SESSION_NAME: "hotfix-t", RISA_MACHINE_CONFIG: noneConfig })).toBe("");
    expect(leads({ RISA_SESSION_NAME: "" })).toBe("");
    // A request session, from the kind the push reads off its name (the hotfix above).
    expect(sessionLabel({ name: "backlog-triage", kind: "backlog", remote: null })).toBe("");
  });

  it("no label for the dispatcher's own asks", () => {
    const r = spawnSync(
      "node",
      [
        join(HERE, "..", "commands/ask-front.ts"),
        "ask",
        "--topic",
        "demo",
        "--question",
        Q,
        "--session",
        "dispatch",
      ],
      {
        encoding: "utf8",
        env: {
          ...env,
          PATH: `${osa}:${process.env.PATH}`,
          RISA_ASKS_DIR: asks,
          RISA_SKEPTIC_DIR: skeptic,
          RISA_SESSION_NAME: "prd-t",
        },
      },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.split("\n")[1]).toBe(`Now send a PushNotification: demo: ${Q}`);
  });
});
