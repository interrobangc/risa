// A session's launch gathered from its role, the machine and the project (launch-facts.ts). Every config and folder is a temp one; nothing is started.
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import names from "../roles/names.json" with { type: "json" };
import { adapterFor } from "../providers/door.ts";
import { launchSettings } from "../providers/claude/settings.ts";
import { keepFleetMode, setFleetMode } from "../providers/fleet-mode.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { swapNotice } from "./context-hook.ts";
import { hookDecision } from "./context-reminder.ts";
import { inboxEvent } from "./inbox-socket.ts";
import { followLock, launchOf, launchRefusal } from "./launch-facts.ts";
import { writeRecord } from "./record.ts";

/** @type {string} */ let root;
/** @type {Record<string, string | undefined>} */ let env;
beforeAll(() => {
  root = tempDir("launch-facts-");
  const machine = join(root, "machine.json");
  writeFileSync(
    machine,
    JSON.stringify({
      repos: [],
      accounts: [
        { name: "harbor", dir: "/acct/harbor" },
        { name: "lantern", dir: "/acct/lantern" },
      ],
    }),
  );
  writeFileSync(join(root, "quay.json"), JSON.stringify({ account: "lantern" }));
  const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const config = join(root, "risa.json");
  writeFileSync(
    config,
    JSON.stringify({ ...raw, roles: { ...raw.roles, planner: { session: { keep: ["skills"] } } } }),
  );
  env = childEnv({
    PATH: "/usr/bin:/bin",
    HOME: root,
    RISA_MACHINE_CONFIG: machine,
    RISA_ACCOUNT_STATE: join(root, "account.json"),
    RISA_CONFIG: config,
    RISA_SESSIONS_DIR: root,
    RISA_FLEET_NOTE: "kept",
    RISA_SESSION_NAME: "another",
    RISA_NO_HAND_OVER: "1",
  });
});
afterAll(() => removeTemp(root));

const gather = (/** @type {string} */ kind, over = {}) =>
  launchOf({
    name: kind,
    kind,
    background: false,
    words: adapterFor(null).words(["the work"]),
    display: "shown",
    launchId: "l1",
    sessions: root,
    main: null,
    cwd: root,
    env: /** @type {any} */ (env),
    ...over,
  });
/** A terminal session of KIND's settings, as its program is given them. */
const settings = (/** @type {string} */ kind) => {
  const { args } = adapterFor(null).terminal(gather(kind));
  return JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}");
};
const commands = (/** @type {any} */ s, /** @type {string} */ event) =>
  (s.hooks[event] ?? []).flatMap((/** @type {any} */ m) => m.hooks.map((h) => h.command));

describe("a session's launch", () => {
  it("drops what its role does, less what the project's config keeps", () => {
    for (const kind of ["prd", "plan", "slice", "side", "backlog", "inbox", "tender"]) {
      expect(gather(kind).drops, kind).toContain("connectors");
      expect(gather(kind).drops?.includes("skills"), kind).toBe(kind !== "plan");
    }
    expect(gather("hotfix").drops).toEqual([]);
  });

  it("gives full access to a topic's builder, a hotfix, a planner and a lead alone, and to none where the machine keeps the sandbox (RISA-6046)", () => {
    const full = (/** @type {any} */ over = {}) =>
      names.kinds.filter((kind) => gather(kind, { background: true, cli: "codex", ...over }).fullAccess);
    expect(full()).toEqual(["hotfix", "plan"]);
    // The mark counts on a topic's own session alone.
    expect(full({ builder: true })).toEqual(["hotfix", "plan", "prd"]);
    expect(full({ role: "lead" })).toEqual(["backlog", "hotfix", "plan"]);
    expect(full({ role: "researcher" })).toEqual(["hotfix", "plan"]);
    const machine = join(root, "sandboxed.json");
    writeFileSync(machine, JSON.stringify({ repos: [], builder: { sandbox: true } }));
    const kept = { env: { ...env, RISA_MACHINE_CONFIG: machine } };
    expect(full({ builder: true, ...kept })).toEqual([]);
    expect(full({ role: "lead", ...kept })).toEqual([]);
  });

  it("gives a lead the reasoning effort its record holds, and no other session one left there (RISA-6379)", () => {
    const sessions = join(root, "efforts");
    writeRecord(sessions, "lead-tides", { kind: "backlog", role: "lead", effort: "high" });
    writeRecord(sessions, "backlog-tides", { kind: "backlog", effort: "high" });
    const effort = (/** @type {string} */ name, /** @type {string} */ role = "") =>
      gather("backlog", { name, role, sessions, background: true, cli: "codex" }).effort;
    expect([effort("lead-tides", "lead"), effort("backlog-tides")]).toEqual(["high", undefined]);
  });

  it("hands its program those drops as settings, over its own hooks and environment", () => {
    for (const kind of ["prd", "plan", "slice", "side", "backlog", "inbox", "tender"]) {
      const s = settings(kind);
      expect(s, kind).toMatchObject({
        disableClaudeAiConnectors: true,
        enabledPlugins: { "cc-plugin-easel@builtin": false },
        env: { ENABLE_CLAUDEAI_MCP_SERVERS: "false" },
      });
      // The project's config keeps the planner's skills.
      expect(s.disableBundledSkills, kind).toBe(kind === "plan" ? undefined : true);
    }
    const hotfix = settings("hotfix");
    for (const key of ["disableClaudeAiConnectors", "enabledPlugins", "disableBundledSkills"])
      expect(hotfix).not.toHaveProperty(key);
  });

  it("runs the context hook where its role has settings, else the recorder; a background slice its own", () => {
    const hook = (/** @type {any} */ l) => l.env.RISA_CONTEXT_HOOK.split("/").at(-1);
    expect(hook(gather("prd"))).toBe("context.ts");
    expect(hook(gather("hotfix"))).toBe("inbox-record.ts");
    expect(hook(gather("hotfix", { background: true }))).toBe("context.ts");
    expect(hook(gather("slice", { background: true }))).toBe("slice-context.ts");
  });

  it("runs a coordinator's and a tender's context watch in the background too, on every event it reads (RISA-4767)", () => {
    for (const kind of ["coordinator", "tender"]) {
      const launch = gather(kind, { background: true });
      expect(launch.env.RISA_CONTEXT_HOOK, kind).toMatch(/\/sessions\/context\.ts$/);
      const file = JSON.parse(readFileSync(String(launch.hooks?.file), "utf8"));
      for (const event of ["PreToolUse", "PostToolUse", "Stop", "UserPromptSubmit"])
        expect(
          commands(file, event).some((/** @type {string} */ c) => c.includes("RISA_CONTEXT_HOOK")),
          `${kind} ${event}`,
        ).toBe(true);
    }
  });

  /** What a background session of KIND hears on a call at 900k of context, by the settings it is started with, and its records' folder. */
  const heardPastLimit = (/** @type {string} */ kind) => {
    const home = join(root, `watched-${kind}`);
    const sessions = join(home, ".sessions");
    mkdirSync(sessions, { recursive: true });
    const launch = gather(kind, { background: true, sessions });
    const s = launchSettings(launch, /** @type {any} */ (env), { background: true });
    // The record a background launch leaves: the hook knows its session by the launch's id, as it has no pid.
    const at = new Date().toISOString();
    writeFileSync(
      join(sessions, `${kind}.json`),
      JSON.stringify({
        ...{ pid: 99_999_999, kind, started: at },
        ...{ headless: true, launchId: "l1", sessionId: "s1" },
      }),
    );
    const transcript = join(home, `${kind}.jsonl`);
    const usage = { input_tokens: 900_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const message = { model: "claude-opus-5-6", usage };
    writeFileSync(transcript, `${JSON.stringify({ type: "assistant", message })}\n`);
    const event = { hook_event_name: "PostToolUse", session_id: "s1", transcript_path: transcript };
    const said = commands(s, "PostToolUse").map(
      (/** @type {string} */ command) =>
        runGroup("sh", ["-c", command], {
          encoding: "utf8",
          input: JSON.stringify(event),
          env: { ...launch.env, ...s.env, PATH: process.env.PATH },
        }).stdout,
    );
    return { said: said.join("\n"), home, settings: s };
  };

  it("tells a background coordinator past its limit, by the settings it is started with (RISA-4767)", () => {
    expect(heardPastLimit("coordinator").said).toMatch(/additionalContext/);
  });

  it("records a background hotfix's and recovery's size and state, and tells them nothing of it (RISA-6061)", () => {
    for (const kind of ["hotfix", "recovery"]) {
      const { said, home, settings: s } = heardPastLimit(kind);
      expect(said, kind).not.toMatch(/additionalContext/);
      const size = JSON.parse(readFileSync(join(home, ".context", `${kind}.json`), "utf8"));
      expect(size, kind).toMatchObject({ size: 900_000 });
      const beat = readdirSync(home, { recursive: true }).map(String);
      expect(
        beat.some((f) => f.includes(kind) && /session\.json$/.test(f)),
        `${kind}: ${beat.join(", ")}`,
      ).toBe(true);
      // It is watched, and given no leave it hadn't: a side agent's rule.
      expect(s.permissions?.allow ?? [], kind).not.toContain("Bash(risa land:*)");
    }
  });

  it("where it has no hooks of its own, each it is given notes the session's socket", () => {
    const s = settings("hotfix");
    const events = Object.keys(s.hooks).filter((event) =>
      commands(s, event).some((/** @type {string} */ c) => c.includes("RISA_CONTEXT_HOOK")),
    );
    expect(events).toContain("UserPromptSubmit");
    for (const hook_event_name of events)
      expect(inboxEvent({ hook_event_name }, {}), hook_event_name).toBe(true);
    expect(inboxEvent({ hook_event_name: "PreToolUse" }, {})).toBe(false);
    expect(inboxEvent({ hook_event_name: "Stop" }, { cli: "codex" })).toBe(false);
  });

  it("a side agent in a terminal has the context hook beside its job result writer, and no permissions", () => {
    const s = settings("side");
    for (const event of ["PreToolUse", "PostToolUse", "Stop"])
      expect(
        commands(s, event).some((/** @type {string} */ c) => c.includes("RISA_CONTEXT_HOOK")),
        event,
      ).toBe(true);
    // Last but for phone chat's hand, which every launch gets.
    const stops = commands(s, "Stop").filter((/** @type {string} */ c) => !c.includes("chat-hand.sh"));
    expect(stops.at(-1)).toContain('agent-job-result.ts" stop-hook');
    expect(s).not.toHaveProperty("permissions");
  });

  it("a slice's hand-off writer goes with it in the background alone; a prd has none", () => {
    expect(gather("slice", { background: true }).hooks?.stop).toEqual([
      expect.stringMatching(/^node ".*\/handoff-hook\.ts" .*\|\| true$/),
    ]);
    expect(gather("slice").hooks?.stop).toEqual([]);
    expect(gather("prd", { background: true }).hooks?.stop).toEqual([]);
  });

  it("keeps Risa's own variables for the background's service, its pid emptied, none of the session that started it", () => {
    const { kept, env: own } = gather("plan", { background: true });
    expect(kept).toMatchObject({
      PATH: "/usr/bin:/bin",
      RISA_FLEET_NOTE: "kept",
      RISA_SESSION_NAME: "plan",
      RISA_SESSION_ID: "l1",
      RISA_SESSIONS_DIR: root,
      RISA_SESSION_PID: "",
    });
    expect(kept).not.toHaveProperty("HOME");
    expect(own).not.toHaveProperty("RISA_NO_HAND_OVER");
  });

  it("acts on the hub as its own launch where it sits in a seat, and as no other's anywhere (RISA-6352)", () => {
    const from = { ...env, RISA_SEAT_LAUNCH: "l0", RISA_OPEN_LAUNCH: "l0", RISA_SESSION_ID: "l0" };
    const given = (/** @type {string} */ name, /** @type {string} */ kind, background = true) =>
      gather(kind, { name, background, env: from }).env;
    for (const background of [true, false])
      for (const name of ["coordinator", "tender", "backlog"])
        expect(given(name, name, background).RISA_SEAT_LAUNCH, name).toBe("l1");
    // An extra backlog chat is of the same kind and sits in none; nor does any other, whoever opened it.
    for (const [name, kind] of [
      ["backlog-notes", "backlog"],
      ["hotfix-quay", "hotfix"],
      ["prd-dawn", "prd"],
    ]) {
      const got = given(/** @type {string} */ (name), /** @type {string} */ (kind));
      expect([got.RISA_SEAT_LAUNCH, got.RISA_OPEN_LAUNCH], name).toEqual([undefined, undefined]);
    }
  });

  it("opens on its record's account, else the current one", () => {
    expect(gather("prd", { name: "quay" }).account?.dir).toBe("/acct/lantern");
    expect(gather("prd").account?.dir).toBe("/acct/harbor");
  });

  it("hears of a swap made after its launch, never of the one before it, whatever the fleet's lock chose (RISA-5636)", () => {
    const state = (/** @type {string} */ account, /** @type {string} */ at) => {
      const file = join(root, "swapped.json");
      writeFileSync(file, JSON.stringify({ account, from: "lantern", at }));
      return file;
    };
    const e = { ...env, RISA_HUB_URL: "postgres://fictional.invalid/launch-swap" };
    Object.assign(e, { RISA_ACCOUNT_STATE: state("harbor", "2026-12-02T09:00:00Z") });
    const row = { mode: "fleet-locked", account: "lantern", why: "drain it", at: "2026-12-01T09:00:00Z" };
    keepFleetMode(/** @type {any} */ (e), /** @type {any} */ (row));
    const open = (/** @type {string} */ name, /** @type {any} */ rec) => {
      writeFileSync(join(root, `${name}.json`), JSON.stringify(rec));
      const { account, env: own } = gather(rec.kind, { name, background: true, env: e });
      return { ...own, CLAUDE_CONFIG_DIR: account?.dir };
    };
    const told = (/** @type {string} */ name, /** @type {any} */ rec, /** @type {any} */ own) =>
      swapNotice(rec, name, root, own, () => false)?.at ?? null;

    // The lock opens it on lantern, this machine's current is harbor: each fresh one would be told in turn.
    const rec = { kind: "prd", topic: "cove", managed: true };
    const cove = open("prd-cove", rec);
    expect(cove.CLAUDE_CONFIG_DIR).toBe("/acct/lantern");
    expect(told("prd-cove", rec, cove)).toBeNull();
    // One an older release opened says nothing of what it saw: told, as before.
    expect(told("prd-cove", rec, { ...cove, RISA_SWAP_SEEN: undefined })).toBe("2026-12-02T09:00:00Z");
    state("harbor", "2026-12-03T09:00:00Z");
    expect(told("prd-cove", rec, cove)).toBe("2026-12-03T09:00:00Z");
    // Once: what the hook then keeps in the record quiets that swap.
    const decide = (/** @type {any} */ current) =>
      hookDecision(current, {
        pid: 1,
        size: 10_000,
        now: Date.parse("2026-12-03T09:05:00Z"),
        limit: 175_000,
        remindMs: 600_000,
        swap: swapNotice(rec, "prd-cove", root, cove, () => false),
      });
    const first = decide(null);
    expect(first.message).toContain("moved from lantern to harbor");
    expect(decide(first.record).message).toBeNull();
    // A lane goes by its record's own moves.
    const lane = { ...rec, topic: "reef", account: "lantern", accountAt: "2026-12-03T10:00:00Z" };
    const reef = open("prd-reef", lane);
    expect(told("prd-reef", lane, reef)).toBeNull();
    const moved = { ...lane, account: "harbor", accountAt: "2026-12-03T11:00:00Z" };
    expect(told("prd-reef", moved, reef)).toBe("2026-12-03T11:00:00Z");
    // The record names no account any more: the machine's swap, which its launch had seen too, then a later one.
    expect(told("prd-reef", rec, reef)).toBeNull();
    // A planner's record names its claim's account for the launch alone.
    const plan = { kind: "plan", topic: "dune", managed: true };
    const dune = open("plan-dune", { ...plan, account: "lantern" });
    expect(dune.CLAUDE_CONFIG_DIR).toBe("/acct/lantern");
    expect(told("plan-dune", plan, dune)).toBeNull();
    state("harbor", "2026-12-04T09:00:00Z");
    expect(told("prd-reef", rec, reef)).toBe("2026-12-04T09:00:00Z");
    expect(told("plan-dune", plan, dune)).toBe("2026-12-04T09:00:00Z");
  });

  it("under a fleet lock opens every kind on the locked account, and refuses where it isn't listed (RISA-2660)", () => {
    const lock = (/** @type {string} */ account, /** @type {string} */ hub) => {
      const e = { ...env, RISA_HUB_URL: `postgres://fictional.invalid/${hub}` };
      const row = { mode: "fleet-locked", account, why: "drain it", at: "2026-12-01T09:00:00Z" };
      keepFleetMode(/** @type {any} */ (e), /** @type {any} */ (row));
      return /** @type {any} */ (e);
    };
    const listed = lock("lantern", "launch-listed");
    for (const kind of ["plan", "hotfix", "prd"])
      expect(gather(kind, { env: listed }).account?.dir, kind).toBe("/acct/lantern");
    const unlisted = lock("pantry", "launch-unlisted");
    for (const kind of ["plan", "hotfix"])
      expect(() => gather(kind, { env: unlisted }), kind).toThrow(/pantry.*doesn't list/);
    // A session whose record names a listed account stays on it.
    expect(gather("prd", { name: "quay", env: unlisted }).account?.dir).toBe("/acct/lantern");
    // Said before the session it replaces is ended, on Codex too, whose start goes through the same account choice.
    const refused = (/** @type {string} */ name, /** @type {any} */ on) =>
      launchRefusal({
        cli: "codex",
        kind: "plan",
        name,
        main: root,
        env: { ...on, RISA_LOGIN_CHECK: "off" },
      });
    const bin = join(root, "codex-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "codex"), "#!/bin/sh\n");
    chmodSync(join(bin, "codex"), 0o755);
    expect(refused("plan-cove", { ...unlisted, PATH: bin })).toMatch(/pantry.*doesn't list/);
    expect(refused("plan-cove", { ...listed, PATH: bin })).toBeNull();
    // Nor under a stand-in claude on a real checkout's records, which session.sh refuses.
    const real = { RISA_SESSIONS_DIR: "/checkout/.loops/.sessions", RISA_CLAUDE_BIN: "/x/stub" };
    expect(refused("plan-cove", { ...listed, PATH: bin, ...real })).toMatch(/stand-in/);
  });

  it("moves a fresh session's record onto the fleet's locked account, and refuses it where that isn't listed (RISA-6345)", () => {
    const file = join(root, "prd-skiff.json");
    const keep = { kind: "prd", topic: "skiff", account: "harbor", accountAt: "2026-12-01T09:00:00Z" };
    const under = (/** @type {any} */ row, /** @type {string} */ hub) => {
      const e = { ...env, RISA_HUB_URL: `postgres://fictional.invalid/${hub}` };
      keepFleetMode(/** @type {any} */ (e), row);
      writeFileSync(file, JSON.stringify(keep));
      return e;
    };
    const follow = (/** @type {any} */ e) => {
      followLock("prd", root, "prd-skiff", root, e);
      return JSON.parse(readFileSync(file, "utf8"));
    };
    const row = { mode: "fleet-locked", account: "lantern", why: "drain it", at: "2026-12-01T09:00:00Z" };
    const locked = under(row, "follow-locked");
    const moved = follow(locked);
    expect(moved).toMatchObject({ account: "lantern", accountLock: true });
    expect(Date.parse(moved.accountAt)).toBeGreaterThan(Date.parse(keep.accountAt));
    expect(gather("prd", { name: "prd-skiff", env: locked }).account?.dir).toBe("/acct/lantern");
    // No lock, one that can't be read, and one shell's own folder leave it.
    expect(follow(under(null, "follow-none"))).toEqual(keep);
    expect(follow(under("unread", "follow-unread"))).toEqual(keep);
    expect(follow({ ...under(row, "follow-own"), RISA_CLAUDE_CONFIG_DIR: "/acct/own" })).toEqual(keep);
    const unlisted = under({ ...row, account: "pantry" }, "follow-unlisted");
    expect(() => follow(unlisted)).toThrow(/pantry.*doesn't list/);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(keep);
    // A hand-over asks it before it ends the session.
    const at = { cli: "claude", kind: "prd", name: "prd-skiff", main: root };
    const e = /** @type {any} */ ({ ...unlisted, RISA_LOGIN_CHECK: "off", RISA_CLAUDE_BIN: "/x/stub" });
    expect(launchRefusal({ ...at, env: e })).toMatch(/pantry.*doesn't list/);
  });

  it(
    "a start follows the lock when fresh, and stays on its account when its conversation goes on (RISA-6345)",
    async () => {
      const { url, drop } = await freshHub(join(root, "start-hub"));
      try {
        const e = { ...env, PATH: process.env.PATH, RISA_HUB_URL: url, RISA_CLAUDE_BIN: "/x/stub" };
        setFleetMode(
          { mode: "fleet-locked", account: "lantern", why: "drain it", at: "2026-12-01T09:00:00Z" },
          { env: /** @type {any} */ (e) },
        );
        const start = (/** @type {string} */ name, /** @type {string[]} */ words) => {
          const out = join(root, `out-${name}`);
          mkdirSync(out);
          writeFileSync(join(root, `${name}.json`), JSON.stringify({ kind: "prd", account: "harbor" }));
          const own = ["--out", out, "--claim", name, String(process.pid), "--how", "background"];
          const about = ["--kind", "prd", "--main", root, "--project", "quay", "--", ...words, "the work"];
          const script = new URL("./session-start.ts", import.meta.url).pathname;
          const r = runGroup(process.execPath, [script, ...own, ...about], { env: e, encoding: "utf8" });
          expect(r.stderr).not.toMatch(/launch:/);
          const set = readFileSync(join(out, "env"), "utf8").split("\0");
          const { account } = JSON.parse(readFileSync(join(root, `${name}.json`), "utf8"));
          return { account, dir: set.find((w) => w.startsWith("CLAUDE_CONFIG_DIR=")) };
        };
        expect(start("prd-fresh", [])).toEqual({
          account: "lantern",
          dir: "CLAUDE_CONFIG_DIR=/acct/lantern",
        });
        expect(start("prd-kept", ["--resume", "0f0f0f0f-1111-4222-8333-444444444444"])).toEqual({
          account: "harbor",
          dir: "CLAUDE_CONFIG_DIR=/acct/harbor",
        });
      } finally {
        await drop();
      }
    },
    scaledWait(60_000),
  );

  it("trusts a session's folder, and hands it no agent definitions", () => {
    const session = gather("plan", { background: true });
    expect(session).toMatchObject({ trusted: true });
    // A skeptic is a run of its own (review's), so a session is handed no definitions of one.
    expect(session.agents).toBeUndefined();
  });
});
