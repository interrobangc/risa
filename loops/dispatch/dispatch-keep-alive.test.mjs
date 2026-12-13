// The dispatcher's keep-alive tick and the inbox session's keep-alive:
// dispatch.mjs on dispatch-fixture.mjs's throwaway repo; and every project's backlog
// session standing, off the machine config's first repo too (a stub end command and a
// fictional machine config).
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
import { createAsk, dismissAsk } from "../asks/asks.mjs";
import { HELPER_SESSION } from "../dispatch.mjs";
import { KEEP_SESSION } from "./dispatch-pick.mjs";
import { KEEP_OPTIONS } from "./keep-alive.mjs";
import { spawnGroup } from "../test-support/test-temp.mjs";
import { mailboxDir } from "../asks/messages.mjs";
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
  CLAUDE,
} from "./dispatch-fixture.mjs";

// The keep-alive's decisions (the start grace, the quick deaths, a stop, a trusted folder)
// are keepAliveDecision's and inboxUntrusted's, read in process in keep-alive.test.mjs and
// sessions/open-session.test.mjs. The ticks here show the dispatcher acting on them: what it
// writes, opens and files. Each dispatcher run is seconds of node children (RISA-3644), so a
// case reaches its state by writing it, not by ticking there.

useDispatchRepo();

describe("the keep-alive tick", () => {
  const on = { RISA_KEEP_SESSIONS: "on" };
  const keptOpens = () => openCalls().filter((c) => c[0] === "backlog");
  const dieAndTick = (at) => {
    setClock(at);
    return ok(["--once"], on);
  };
  /** Where a first keep-alive open at T0 leaves it (the test above's tick), written directly (RISA-1262). */
  const openedAtT0 = () => {
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "backlog.json"), JSON.stringify({ kind: "backlog", managed: true }));
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ keepAlive: { backlog: { deaths: 0, openedAt: T0 * 1000 } } }),
    );
  };

  it("opens a managed backlog session through the opener, with no record to start from", () => {
    expect(ok(["--once"], on)).toContain("keep-alive backlog: open (no live backlog session)");
    expect(keptOpens()).toEqual([["backlog", "--background"]]);
    expect(JSON.parse(readFileSync(join(sessions, "backlog.json"), "utf8"))).toEqual({
      kind: "backlog",
      managed: true,
    });
    expect(dstate().keepAlive.backlog).toEqual({ deaths: 0, openedAt: T0 * 1000 });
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
    openedAtT0();
    const before = dstate().keepAlive.backlog;
    setClock(T0 + 180);
    const out = ok(["--once"], { ...on, STUB_OPEN_FAIL: "backlog" });
    expect(out).toContain("  backlog: its tab never opened, not counted as a death");
    expect(dstate().keepAlive.backlog).toEqual(before);
    // A first open that fails leaves no entry at all: a later tick opens as from none (the first test).
    rmSync(join(loops, ".dispatch.json"));
    ok(["--once"], { ...on, STUB_OPEN_FAIL: "backlog" });
    expect(dstate().keepAlive?.backlog).toBeUndefined();
  });

  it("counts a session whose session.sh is still starting it (its start claim) as live, recorded or not (RISA-1961)", async () => {
    deadRecord("backlog", { kind: "backlog", model: "opus", bye: "2026-01-01T01:00:00Z" });
    const wrapper = spawnGroup("sleep", ["30"], { stdio: "ignore", limit: 60 });
    try {
      await until(() => {
        try {
          return (
            execFileSync("ps", ["-o", "etime=", "-p", String(wrapper.pid)], { encoding: "utf8" }).trim() !==
            ""
          );
        } catch {
          return false;
        }
      });
      writeFileSync(
        join(sessions, "backlog.pending"),
        JSON.stringify({ pid: wrapper.pid, started: new Date().toISOString() }),
      );
      expect(ok(["--once"], on)).not.toContain("keep-alive backlog: open");
      expect(keptOpens()).toEqual([]);
      // A first start, with a claim and no record yet, is live too.
      rmSync(join(sessions, "backlog.json"));
      rmSync(join(loops, ".dispatch.json"), { force: true });
      expect(ok(["--once"], on)).not.toContain("keep-alive backlog: open");
      expect(keptOpens()).toEqual([]);
    } finally {
      wrapper.stopGroup();
      rmSync(join(sessions, "backlog.pending"), { force: true });
    }
  });

  it("opens this project's backlog session with only another project's live (RISA-1230)", () => {
    // The fixture project is named "fixture"; the live one is another project's.
    writeFileSync(
      join(root, "processes"),
      `${CLAUDE} --remote-control Adm Morrow · backlog (risa) You are\n`,
    );
    expect(ok(["--once"], on)).toContain("keep-alive backlog: open (no live backlog session)");
    expect(keptOpens()).toEqual([["backlog", "--background"]]);
    writeFileSync(
      join(root, "processes"),
      `${CLAUDE} --remote-control Adm Morrow · backlog (fixture) You are\n`,
    );
    rmSync(join(loops, ".dispatch.json"));
    rmSync(join(sessions, "backlog.json"));
    expect(ok(["--once"], on)).not.toContain("keep-alive backlog: open");
  });

  it("reopens a dead captain-named backlog session, its record still backlog with its last captain", () => {
    deadRecord("backlog", { kind: "backlog", model: "opus", remote: "Picard" });
    expect(ok(["--once"], on)).toContain("keep-alive backlog: open (no live backlog session)");
    expect(keptOpens()).toEqual([["backlog", "--background"]]);
    // The opener draws the next captain against it (sessions/open-session.ts).
    expect(JSON.parse(readFileSync(join(sessions, "backlog.json"), "utf8"))).toMatchObject({
      kind: "backlog",
      managed: true,
      remote: "Picard",
    });
  });

  // The start grace and the count's arithmetic are keepAliveDecision's (keep-alive.test.mjs).
  it("counts a quick death and reopens, and asks at the third, pushed, with no open", () => {
    openedAtT0();
    dieAndTick(T0 + 180);
    expect(keptOpens()).toHaveLength(1);
    expect(dstate().keepAlive.backlog).toEqual({ deaths: 1, openedAt: (T0 + 180) * 1000 });
    // The second death, written: the third is the ask.
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ keepAlive: { backlog: { deaths: 2, openedAt: (T0 + 360) * 1000 } } }),
    );
    const out = dieAndTick(T0 + 540);
    expect(out).toContain("keep-alive backlog: ask");
    expect(keptOpens()).toHaveLength(1);
    const { id } = dstate().keepAlive.backlog.asked;
    expect(askFile(id)).toMatchObject({ session: "dispatch-keep", defaults: false });
    expect(openCalls().some((c) => c[3] === HELPER_SESSION)).toBe(true);
  });

  // Where the test above leaves it (three quick deaths, its question open), written directly:
  // its ticks again in each test below would cost each one seconds (RISA-1262).
  const toQuestion = () => {
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({
        keepAlive: { backlog: { deaths: 3, openedAt: (T0 + 360) * 1000, asked: { id: "a1" } } },
      }),
    );
    createAsk(asks, {
      kind: "question",
      topic: "backlog",
      session: KEEP_SESSION,
      text: "The backlog session died 3 times within 30 minutes of opening.",
      options: KEEP_OPTIONS,
      now: (T0 + 540) * 1000,
    });
    setClock(T0 + 540);
    return "a1";
  };

  it('"open again" opens on the next tick with the count cleared', () => {
    answer(toQuestion(), "open again");
    expect(dieAndTick(T0 + 600)).toContain("may be opened again");
    expect(keptOpens()).toHaveLength(1);
    expect(dstate().keepAlive.backlog.deaths).toBe(0);
  });

  // That a stop holds on later ticks is keepAliveDecision's (keep-alive.test.mjs).
  it('"stop keeping it alive" stops it, opening nothing', () => {
    answer(toQuestion(), "stop keeping it alive");
    dieAndTick(T0 + 4000);
    expect(keptOpens()).toEqual([]);
    expect(dstate().keepAlive.backlog).toEqual({ stopped: true });
  });

  it("a dismissed question is asked again, never read as an open", () => {
    const id = toQuestion();
    dismissAsk(asks, id, { now: (T0 + 540) * 1000 });
    expect(dieAndTick(T0 + 600)).toContain("asking again");
    expect(keptOpens()).toEqual([]);
    expect(dstate().keepAlive.backlog.asked.id).not.toBe(id);
  });

  it("a dispatcher start clears a stop", async () => {
    // The stop as the test above leaves it, written directly.
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ keepAlive: { backlog: { stopped: true } } }),
    );
    const child = spawn("node", [scripts("dispatch.mjs"), "--every", "60"], {
      cwd: main,
      env: { ...env, ...on },
      stdio: "ignore",
    });
    try {
      await until(() => keptOpens().length === 1);
      expect(dstate().keepAlive.backlog.stopped).toBeUndefined();
    } finally {
      child.kill("SIGTERM");
      await until(() => !existsSync(join(loops, ".dispatch.lock")));
    }
  });

  it("a pause keeps the kept sessions: a paused tick opens a dead tender (RISA-2867)", () => {
    ok(["--pause", "t"]);
    expect(ok(["--once"], on)).toContain("keep-alive tender: open (no live tender session)");
    expect(openCalls().filter((c) => c[0] === "tender")).toHaveLength(1);
  });

  it("switched off opens nothing; --dry-run says what it would do and writes nothing", () => {
    ok(["--once"]);
    expect(keptOpens()).toEqual([]);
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
  const backlogLive = `${CLAUDE} --remote-control backlog You are\n`;

  it("opens nothing while its folder is missing or untrusted, and says why", () => {
    writeFileSync(join(root, "processes"), backlogLive);
    expect(ok(["--dry-run"], on)).toContain(`keep-alive inbox: its directory ${inboxDir} doesn't exist yet`);
    // Made but untrusted: inboxUntrusted's words (sessions/open-session.test.mjs); the tick opens nothing.
    mkdirSync(inboxDir, { recursive: true });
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
    // The first report as the test above files it, written directly: its tick again here costs ~2 s.
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ inboxReported: true }));
    trust();
    ok(["--once"], on);
    expect(dstate().inboxReported).toBeUndefined();
    rmSync(claudeConfig, { force: true });
    ok(["--once"], on);
    expect(inboxReports()).toHaveLength(1);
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
    // Two more quick deaths, written directly: the backlog test above counts them tick by tick.
    const s = dstate();
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({
        ...s,
        keepAlive: { ...s.keepAlive, inbox: { deaths: 2, openedAt: (T0 + 360) * 1000 } },
      }),
    );
    setClock(T0 + 540);
    expect(ok(["--once"], on)).toContain("keep-alive inbox: ask");
    expect(inboxOpens()).toHaveLength(1);
    expect(askFile(dstate().keepAlive.inbox.asked.id).text).toContain("The inbox session died 3 times");
  });

  it("counts a --remote-control inbox process as live", () => {
    trust();
    writeFileSync(
      join(root, "processes"),
      `${backlogLive}${CLAUDE} --model opus --remote-control inbox You are\n`,
    );
    ok(["--once"], on);
    expect(inboxOpens()).toEqual([]);
  });
});

describe("every project's backlog session stands (the on-demand front door is gone)", () => {
  const on = { RISA_KEEP_SESSIONS: "on" };
  let procs = /** @type {import("node:child_process").ChildProcess[]} */ ([]);
  let env = /** @type {Record<string, string>} */ ({});
  const END_SH = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/end.calls"
`;
  const keptOpens = () => openCalls().filter((c) => c[0] === "backlog");
  // This checkout second in the machine config: once off the front door, now standing.
  const machine = () => {
    const file = join(root, "machine.json");
    writeFileSync(
      file,
      JSON.stringify({ repos: [join(root, "alpha"), main].map((path) => ({ path, work: true })) }),
    );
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

  beforeAll(() => writeFileSync(scripts("sessions/end-session.sh"), END_SH));
  beforeEach(() => {
    for (const d of [heartbeats(), mailboxDir(main)]) rmSync(d, { recursive: true, force: true });
    nowS = Math.floor(Date.now() / 1000);
    setClockSecs(nowS + 31 * 60);
    env = { ...on, RISA_MACHINE_CONFIG: machine() };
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

  it("reopens a dead backlog session off the machine config's first repo with nothing waiting", () => {
    deadRecord("backlog", { kind: "backlog" });
    expect(ok(["--once"], env)).toContain("keep-alive backlog: open (no live backlog session)");
    expect(keptOpens()).toEqual([["backlog", "--background"]]);
    expect(dstate().keepAlive.backlog).toEqual({ deaths: 0, openedAt: (nowS + 31 * 60) * 1000 });
  });

  it("never ends an idle one, a leftover onDemand mark included", () => {
    const started = liveBacklog();
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ keepAlive: { backlog: { deaths: 0, openedAt: started - 1000, onDemand: true } } }),
    );
    expect(ok(["--dry-run"], env)).toContain("keep-alive backlog: live");
    ok(["--once"], env);
    expect(calls("end")).toEqual([]);
    expect(keptOpens()).toEqual([]);
  });
});
