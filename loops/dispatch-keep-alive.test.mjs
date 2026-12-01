// The dispatcher's keep-alive tick and the inbox session's keep-alive:
// dispatch.mjs on dispatch-fixture.mjs's throwaway repo; and the idle close of an
// on-demand backlog session (on-demand.mjs idleDecision, and the tick with a stub end
// command and a fictional machine config).
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HELPER_SESSION } from "./dispatch.mjs";
import { createMessage, mailboxDir } from "./messages.mjs";
import { keepAliveDecision } from "./keep-alive.mjs";
import { idleDecision } from "./on-demand.mjs";
import {
  root,
  main,
  loops,
  sessions,
  asks,
  env,
  inboxDir,
  claudeConfig,
  scripts,
  calls,
  setClock as setClockSecs,
  openCalls,
  ok,
  dstate,
  setRows,
  setClock,
  T0,
  deadRecord,
  answer,
  askFile,
  until,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";

useDispatchRepo();

describe("the keep-alive tick", () => {
  const on = { RISA_KEEP_SESSIONS: "on" };
  const keptOpens = () => openCalls().filter((c) => c[0] === "backlog");
  const dieAndTick = (at) => {
    setClock(at);
    return ok(["--once"], on);
  };

  it("opens a managed backlog session through the opener, with no record to start from", () => {
    expect(ok(["--once"], on)).toContain("keep-alive backlog: open (no live backlog session)");
    expect(keptOpens()).toEqual([["backlog", "--background"]]);
    expect(JSON.parse(readFileSync(join(sessions, "backlog.json"), "utf8"))).toEqual({
      kind: "backlog",
      managed: true,
    });
  });

  it("clears an ended record's end and keeps its model", () => {
    deadRecord("backlog", { kind: "backlog", managed: false, model: "opus", exit: 1 });
    ok(["--once"], on);
    const r = JSON.parse(readFileSync(join(sessions, "backlog.json"), "utf8"));
    expect(r).toEqual({ kind: "backlog", managed: true, model: "opus" });
  });

  it("takes no slot: a start the slots allow happens on the same tick", () => {
    setRows([{ topic: "a", state: "planned" }]);
    const out = ok(["--once"], { ...on, RISA_MAX_PRDS: "1" });
    expect(out).toContain("start a:");
    expect(keptOpens()).toHaveLength(1);
    expect(calls("new")).toEqual(["prd a"]);
  });

  it("a kept session whose tab never opens records no quick death, and opens on a later tick", () => {
    ok(["--once"], on);
    const before = dstate().keepAlive.backlog;
    setClock(T0 + 180);
    const out = ok(["--once"], { ...on, STUB_OPEN_FAIL: "backlog" });
    expect(out).toContain("  backlog: its tab never opened, not counted as a death");
    expect(dstate().keepAlive.backlog).toEqual(before);
    // A first open that fails leaves no entry at all.
    rmSync(join(loops, ".dispatch.json"));
    ok(["--once"], { ...on, STUB_OPEN_FAIL: "backlog" });
    expect(dstate().keepAlive?.backlog).toBeUndefined();
    setClock(T0 + 360);
    ok(["--once"], on);
    expect(dstate().keepAlive.backlog).toEqual({ deaths: 0, openedAt: (T0 + 360) * 1000 });
  });

  it("counts an unrecorded --remote-control backlog process as live", () => {
    writeFileSync(join(root, "processes"), "claude-stub --model opus --remote-control backlog You are\n");
    ok(["--once"], on);
    expect(keptOpens()).toEqual([]);
  });

  it("opens this project's backlog session with only another project's live (RISA-1230)", () => {
    // The fixture project is named "fixture"; the live one is another project's.
    writeFileSync(
      join(root, "processes"),
      "claude-stub --remote-control Adm Morrow · backlog (risa) You are\n",
    );
    expect(ok(["--once"], on)).toContain("keep-alive backlog: open (no live backlog session)");
    expect(keptOpens()).toEqual([["backlog", "--background"]]);
    writeFileSync(
      join(root, "processes"),
      "claude-stub --remote-control Adm Morrow · backlog (fixture) You are\n",
    );
    rmSync(join(loops, ".dispatch.json"));
    rmSync(join(sessions, "backlog.json"));
    expect(ok(["--once"], on)).not.toContain("keep-alive backlog: open");
  });

  it("counts a captain-named backlog session as live: by its record, or by its process", () => {
    writeFileSync(join(root, "processes"), "claude-stub --model opus --remote-control Picard You are\n");
    ok(["--once"], on);
    expect(keptOpens()).toEqual([]);
  });

  it("reopens a dead captain-named backlog session, its record still backlog with its last captain", () => {
    deadRecord("backlog", { kind: "backlog", model: "opus", remote: "Picard" });
    expect(ok(["--once"], on)).toContain("keep-alive backlog: open (no live backlog session)");
    expect(keptOpens()).toEqual([["backlog", "--background"]]);
    // The opener draws the next captain against it (open-session.mjs).
    expect(JSON.parse(readFileSync(join(sessions, "backlog.json"), "utf8"))).toMatchObject({
      kind: "backlog",
      managed: true,
      remote: "Picard",
    });
  });

  it("doesn't reopen inside the start grace, and asks at the third quick death", () => {
    ok(["--once"], on);
    dieAndTick(T0 + 30);
    expect(keptOpens()).toHaveLength(1);
    dieAndTick(T0 + 180);
    dieAndTick(T0 + 360);
    expect(keptOpens()).toHaveLength(3);
    const out = dieAndTick(T0 + 540);
    expect(out).toContain("keep-alive backlog: ask");
    expect(keptOpens()).toHaveLength(3);
    const { id } = dstate().keepAlive.backlog.asked;
    expect(askFile(id)).toMatchObject({ session: "dispatch-keep", defaults: false });
    expect(openCalls().some((c) => c[3] === HELPER_SESSION)).toBe(true);
    dieAndTick(T0 + 720);
    expect(keptOpens()).toHaveLength(3);
  });

  const toQuestion = () => {
    ok(["--once"], on);
    dieAndTick(T0 + 180);
    dieAndTick(T0 + 360);
    dieAndTick(T0 + 540);
    return dstate().keepAlive.backlog.asked.id;
  };

  it('"open again" opens on the next tick with the count cleared', () => {
    answer(toQuestion(), "open again");
    expect(dieAndTick(T0 + 600)).toContain("may be opened again");
    expect(keptOpens()).toHaveLength(4);
    expect(dstate().keepAlive.backlog.deaths).toBe(0);
  });

  it('"stop keeping it alive" holds across ticks', () => {
    answer(toQuestion(), "stop keeping it alive");
    dieAndTick(T0 + 600);
    dieAndTick(T0 + 4000);
    expect(keptOpens()).toHaveLength(3);
    expect(dstate().keepAlive.backlog).toEqual({ stopped: true });
  });

  it("a dismissed question is asked again, never read as an open", () => {
    const id = toQuestion();
    execFileSync("node", [scripts("ask.mjs"), "asks", "--done", id], {
      env: { ...env, RISA_ASKS_DIR: asks },
      encoding: "utf8",
    });
    expect(dieAndTick(T0 + 600)).toContain("asking again");
    expect(keptOpens()).toHaveLength(3);
    expect(dstate().keepAlive.backlog.asked.id).not.toBe(id);
  });

  it("a dispatcher start clears a stop", async () => {
    answer(toQuestion(), "stop keeping it alive");
    dieAndTick(T0 + 600);
    expect(dstate().keepAlive.backlog).toEqual({ stopped: true });
    const child = spawn("node", [scripts("dispatch.mjs"), "--every", "60"], {
      cwd: main,
      env: { ...env, ...on },
      stdio: "ignore",
    });
    try {
      await until(() => keptOpens().length === 4);
      expect(dstate().keepAlive.backlog.stopped).toBeUndefined();
    } finally {
      child.kill("SIGTERM");
      await until(() => !existsSync(join(loops, ".dispatch.lock")));
    }
  });

  it("paused or switched off opens nothing; --dry-run says what it would do and writes nothing", () => {
    ok(["--once"]);
    expect(keptOpens()).toEqual([]);
    ok(["--pause", "t"]);
    ok(["--once"], on);
    expect(keptOpens()).toEqual([]);
    ok(["--resume"]);
    expect(ok(["--dry-run"], on)).toContain("keep-alive backlog: open");
    expect(keptOpens()).toEqual([]);
    expect(existsSync(join(sessions, "backlog.json"))).toBe(false);
  });
});

describe("the inbox session's keep-alive", () => {
  const on = { RISA_KEEP_SESSIONS: "on" };
  const inboxOpens = () => openCalls().filter((c) => c[0] === "inbox");
  /** The inbox folder made and trusted, as a first `pnpm prd inbox` by hand leaves it. */
  const trust = () => {
    mkdirSync(inboxDir, { recursive: true });
    writeFileSync(
      claudeConfig,
      JSON.stringify({ projects: { [inboxDir]: { hasTrustDialogAccepted: true } } }),
    );
  };
  const backlogLive = "claude-stub --remote-control backlog You are\n";

  it("opens nothing while its folder is missing or untrusted, and says why", () => {
    writeFileSync(join(root, "processes"), backlogLive);
    expect(ok(["--dry-run"], on)).toContain(`keep-alive inbox: its directory ${inboxDir} doesn't exist yet`);
    mkdirSync(inboxDir, { recursive: true });
    expect(ok(["--dry-run"], on)).toContain("isn't trusted yet: run `pnpm prd inbox` once by hand");
    ok(["--once"], on);
    expect(inboxOpens()).toEqual([]);
    expect(existsSync(join(sessions, "inbox.json"))).toBe(false);
  });

  const inboxReports = () =>
    existsSync(asks)
      ? readdirSync(asks)
          .map((f) => askFile(f.replace(/\.json$/, "")))
          .filter((a) => a.session === "dispatch-keep" && a.kind === "report")
      : [];

  it("files one report naming the folder and `inbox` while it can't open (RISA-978)", () => {
    writeFileSync(join(root, "processes"), backlogLive);
    mkdirSync(inboxDir, { recursive: true });
    expect(ok(["--once"], on)).toContain("keep-alive inbox: reported it can't open");
    ok(["--once"], on);
    const reports = inboxReports();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ topic: "dispatch" });
    expect(reports[0].text).toContain("`pnpm prd inbox`");
    expect(reports[0].text).toContain(realpathSync(inboxDir));
    expect(dstate().inboxReported).toBe(true);
  });

  it("trusted clears the record, so untrusted again files a second report", () => {
    writeFileSync(join(root, "processes"), backlogLive);
    mkdirSync(inboxDir, { recursive: true });
    ok(["--once"], on);
    trust();
    ok(["--once"], on);
    expect(dstate().inboxReported).toBeUndefined();
    rmSync(claudeConfig, { force: true });
    ok(["--once"], on);
    expect(inboxReports()).toHaveLength(2);
  });

  it("a dry run files none and says it would; switched off, none", () => {
    writeFileSync(join(root, "processes"), backlogLive);
    mkdirSync(inboxDir, { recursive: true });
    expect(ok(["--dry-run"], on)).toContain("keep-alive inbox: would report it can't open");
    expect(inboxReports()).toEqual([]);
    ok(["--once"], { RISA_KEEP_SESSIONS: "off" });
    expect(inboxReports()).toEqual([]);
    expect(dstate().inboxReported).toBeUndefined();
  });

  it("opens a managed inbox session through the opener once trusted, outside the PRD slots", () => {
    trust();
    writeFileSync(join(root, "processes"), backlogLive);
    setRows([{ topic: "a", state: "planned" }]);
    const out = ok(["--once"], { ...on, RISA_MAX_PRDS: "1" });
    expect(out).toContain("keep-alive inbox: open (no live inbox session)");
    expect(out).toContain("start a:");
    expect(inboxOpens()).toEqual([["inbox", "--background"]]);
    expect(JSON.parse(readFileSync(join(sessions, "inbox.json"), "utf8"))).toEqual({
      kind: "inbox",
      managed: true,
    });
  });

  it("keeps a dead record's model and directory, and asks at the third quick death", () => {
    trust();
    writeFileSync(join(root, "processes"), backlogLive);
    deadRecord("inbox", { kind: "inbox", model: "sonnet", dir: inboxDir, managed: false });
    ok(["--once"], on);
    expect(JSON.parse(readFileSync(join(sessions, "inbox.json"), "utf8"))).toEqual({
      kind: "inbox",
      managed: true,
      model: "sonnet",
      dir: inboxDir,
    });
    for (const at of [180, 360]) {
      setClock(T0 + at);
      ok(["--once"], on);
    }
    expect(inboxOpens()).toHaveLength(3);
    setClock(T0 + 540);
    expect(ok(["--once"], on)).toContain("keep-alive inbox: ask");
    expect(inboxOpens()).toHaveLength(3);
    expect(askFile(dstate().keepAlive.inbox.asked.id).text).toContain("The inbox session died 3 times");
  });

  it("counts a --remote-control inbox process as live", () => {
    trust();
    writeFileSync(
      join(root, "processes"),
      `${backlogLive}claude-stub --model opus --remote-control inbox You are\n`,
    );
    ok(["--once"], on);
    expect(inboxOpens()).toEqual([]);
  });
});

describe("the idle close", () => {
  const MIN = 60_000;
  const NOW = Date.parse("2026-11-29T12:00:00Z");
  const OPENED = NOW - 60 * MIN;
  const facts = (/** @type {Record<string, any>} */ over = {}) => ({
    entry: { deaths: 0, openedAt: OPENED, onDemand: true },
    record: {
      name: "backlog",
      live: true,
      started: new Date(OPENED + 20_000).toISOString(),
      rotating: false,
    },
    standing: false,
    heartbeat: {
      lastStart: new Date(NOW - 40 * MIN).toISOString(),
      lastEnd: new Date(NOW - 40 * MIN).toISOString(),
      stoppedAt: new Date(NOW - 31 * MIN).toISOString(),
      running: {},
    },
    busy: false,
    undelivered: 0,
    dirty: [],
    openAsks: [],
    now: NOW,
    idleMin: 30,
    ...over,
  });
  const beat = (/** @type {Record<string, any>} */ over) => ({ ...facts().heartbeat, ...over });
  const at = (/** @type {number} */ ms) => new Date(ms).toISOString();

  it("closes when everything holds", () => {
    expect(idleDecision(facts())).toEqual({ action: "close", why: "idle 31 min" });
  });

  it("a call that only waits doesn't hold it; its start counts as its last turn", () => {
    const running = {
      t1: { tool: "Bash", at: at(NOW - 35 * MIN), command: "bash loops/prd.sh ask --wait a12" },
    };
    const hb = beat({ lastStart: at(NOW - 35 * MIN), stoppedAt: null, running });
    expect(idleDecision(facts({ heartbeat: hb }))).toEqual({ action: "close", why: "idle 35 min" });
  });

  it.each([
    ["standing", { standing: true }, "it stands"],
    ["no onDemand mark", { entry: { deaths: 0, openedAt: OPENED } }, "not opened on demand"],
    [
      "a named session",
      { record: { ...facts().record, name: "backlog-ops" } },
      "a named session (backlog-ops)",
    ],
    [
      "a record started before openedAt",
      { record: { ...facts().record, started: at(OPENED - 10 * MIN) } },
      "another session",
    ],
    [
      "a record started past the grace",
      { record: { ...facts().record, started: at(OPENED + 3 * MIN) } },
      "another session",
    ],
    ["no live record", { record: { ...facts().record, live: false } }, "no live backlog session"],
    ["rotating", { record: { ...facts().record, rotating: true } }, "being rotated"],
    ["29 minutes", { heartbeat: beat({ stoppedAt: at(NOW - 29 * MIN) }) }, "idle 29 of 30 min"],
    [
      "a running call",
      {
        heartbeat: beat({
          stoppedAt: null,
          running: { t1: { tool: "Bash", at: at(NOW - 40 * MIN), command: "pnpm test" } },
        }),
      },
      "a call running (Bash)",
    ],
    ["no heartbeat", { heartbeat: null }, "no heartbeat"],
    ["a busy command", { busy: true }, "a busy command under it"],
    ["an undelivered message", { undelivered: 1 }, "1 undelivered message"],
    ["an unreadable mailbox", { undelivered: null }, "its mailbox can't be read"],
    [
      "a dirty backlog file",
      { dirty: ["plans/backlog.md"] },
      "an uncommitted backlog file (plans/backlog.md)",
    ],
    ["an open question", { openAsks: [{ id: "a7" }] }, "an open question it filed (a7)"],
  ])("%s keeps it open, the why naming it", (_what, over, why) => {
    const d = idleDecision(facts(over));
    expect(d.action).toBe("none");
    expect(d.why).toContain(why);
  });

  it("a live on-demand session with nothing waiting is live, and its count clears", () => {
    const [d] = keepAliveDecision({
      kinds: ["backlog"],
      sessions: [{ name: "backlog", live: true }],
      processes: [],
      keep: { backlog: { deaths: 1, openedAt: OPENED, onDemand: true } },
      now: NOW,
      onDemand: {
        standing: false,
        why: "the front door is elsewhere",
        wake: { open: false, why: "nothing waiting" },
      },
    });
    expect(d).toEqual({ kind: "backlog", action: "none", why: "live", reset: true });
  });

  describe("the tick", () => {
    const on = { RISA_KEEP_SESSIONS: "on" };
    let procs = /** @type {import("node:child_process").ChildProcess[]} */ ([]);
    let env = /** @type {Record<string, string>} */ ({});
    const END_SH = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/end.calls"
pid=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pid)' "$RISA_SESSIONS_DIR/$1.json")
kill "$pid"
echo "Ending $1 (pid $pid)."
`;
    const keptOpens = () => openCalls().filter((c) => c[0] === "backlog");
    const machine = (/** @type {string[]} */ paths) => {
      const file = join(root, "machine.json");
      writeFileSync(file, JSON.stringify({ repos: paths.map((path) => ({ path, work: true })) }));
      return file;
    };
    const heartbeats = () => join(loops, ".heartbeat");
    /** Real seconds now; the dispatcher's clock is set 31 minutes on. */
    let nowS = 0;
    /** A live backlog session on a real process, its heartbeat's last turn ended at nowS. */
    const liveBacklog = () => {
      const child = spawn("bash", ["-c", "while :; do sleep 1; done"], { detached: true, stdio: "ignore" });
      procs.push(child);
      mkdirSync(sessions, { recursive: true });
      const started = Date.now();
      writeFileSync(
        join(sessions, "backlog.json"),
        JSON.stringify({
          pid: child.pid,
          kind: "backlog",
          managed: true,
          started: new Date(started).toISOString(),
        }),
      );
      mkdirSync(join(heartbeats(), "backlog"), { recursive: true });
      const t = new Date(nowS * 1000).toISOString();
      writeFileSync(
        join(heartbeats(), "backlog", "session.json"),
        JSON.stringify({
          session: "backlog",
          pid: child.pid,
          agent: null,
          lastStart: t,
          lastEnd: t,
          stoppedAt: t,
          running: {},
        }),
      );
      return started;
    };
    const mark = (/** @type {number} */ openedAt, extra = {}) =>
      writeFileSync(
        join(loops, ".dispatch.json"),
        JSON.stringify({ keepAlive: { backlog: { deaths: 0, openedAt, onDemand: true, ...extra } } }),
      );
    const send = () =>
      createMessage(mailboxDir(main), {
        from: { project: "alpha", machine: "mac-a", session: "backlog" },
        to: "fixture",
        text: "a question for you",
        now: nowS * 1000,
      });

    beforeAll(() => writeFileSync(scripts("end-session.sh"), END_SH));
    beforeEach(() => {
      for (const d of [heartbeats(), mailboxDir(main)]) rmSync(d, { recursive: true, force: true });
      nowS = Math.floor(Date.now() / 1000);
      setClockSecs(nowS + 31 * 60);
      env = { ...on, RISA_MACHINE_CONFIG: machine([join(root, "alpha"), main]) };
    });
    afterEach(() => {
      for (const c of procs)
        try {
          process.kill(-(/** @type {number} */ (c.pid)), "SIGKILL");
        } catch {
          /* gone */
        }
      procs = [];
    });

    it("ends an idle on-demand session once and clears its entry; a message opens it again with deaths 0", () => {
      const started = liveBacklog();
      mark(started - 1000);
      expect(ok(["--once"], env)).toContain("keep-alive backlog: closed (idle 31 min)");
      expect(calls("end")).toEqual(["backlog"]);
      expect(dstate().keepAlive.backlog).toBeUndefined();
      ok(["--once"], env);
      expect(calls("end")).toHaveLength(1);
      expect(keptOpens()).toEqual([]);
      send();
      expect(ok(["--once"], env)).toContain("keep-alive backlog: open (on demand: 1 message waiting)");
      expect(keptOpens()).toEqual([["backlog", "--background"]]);
      expect(dstate().keepAlive.backlog).toEqual({
        deaths: 0,
        openedAt: (nowS + 31 * 60) * 1000,
        onDemand: true,
      });
    });

    it("a dry run prints the decision and ends nothing", () => {
      const started = liveBacklog();
      mark(started - 1000);
      expect(ok(["--dry-run"], env)).toContain("keep-alive backlog: would close (idle 31 min)");
      expect(calls("end")).toEqual([]);
      expect(dstate().keepAlive.backlog.onDemand).toBe(true);
    });

    it("never ends a front door's idle session, nor one opened by hand", () => {
      const started = liveBacklog();
      mark(started - 1000);
      const door = { ...env, RISA_MACHINE_CONFIG: machine([main, join(root, "alpha")]) };
      expect(ok(["--dry-run"], door)).toContain("keep-alive backlog: stays open (it stands");
      ok(["--once"], door);
      rmSync(join(loops, ".dispatch.json"));
      ok(["--once"], env);
      expect(calls("end")).toEqual([]);
    });

    it("never ends one opened by hand after an on-demand one ended: its mark dropped, or its start outside the grace", () => {
      deadRecord("backlog", { kind: "backlog" });
      mark((nowS - 60 * 60) * 1000);
      expect(ok(["--once"], env)).toContain(
        "keep-alive backlog: its on-demand session is gone: mark dropped",
      );
      expect(dstate().keepAlive.backlog).toEqual({ deaths: 0, openedAt: (nowS - 60 * 60) * 1000 });
      liveBacklog();
      ok(["--once"], env);
      expect(calls("end")).toEqual([]);
      // A mark still there, but the live session started long after its open.
      mark((nowS - 60 * 60) * 1000);
      expect(ok(["--dry-run"], env)).toContain("keep-alive backlog: stays open (another session");
      ok(["--once"], env);
      expect(calls("end")).toEqual([]);
    });
  });
});
