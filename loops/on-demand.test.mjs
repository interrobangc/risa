// On-demand backlog sessions (on-demand.mjs, RISA-1169): the front door and the wake
// (pure), the keep-alive's decision with them, and the tick on dispatch-fixture.mjs's
// throwaway repo with a fictional machine config.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { keepAliveDecision } from "./keep-alive.mjs";
import { createMessage, mailboxDir, markDelivered } from "./messages.mjs";
import { ON_DEMAND_VAR, frontDoor, wakeOf } from "./on-demand.mjs";
import {
  root,
  main,
  loops,
  sessions,
  openCalls,
  ok,
  dstate,
  T0,
  deadRecord,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";

const A = "/fictional/git/alpha";
const B = "/fictional/git/bravo";
const machine = (/** @type {any[]} */ repos) => ({ repos, path: "/fictional/home/.risa/machine.json" });
const two = (/** @type {boolean | undefined} */ firstWork) =>
  machine([
    { path: A, ...(firstWork === undefined ? {} : { work: firstWork }) },
    { path: B, work: true },
  ]);

describe("frontDoor", () => {
  it("stands with no machine config, a checkout it doesn't list, or no backlog record yet", () => {
    expect(frontDoor({ main: B, machineConfig: null })).toEqual({ standing: true, why: "no machine config" });
    expect(frontDoor({ main: "/fictional/git/charlie", machineConfig: two(true) })).toMatchObject({
      standing: true,
      why: expect.stringContaining("doesn't list /fictional/git/charlie"),
    });
    expect(frontDoor({ main: B, machineConfig: two(true), record: false })).toMatchObject({
      standing: true,
      why: expect.stringContaining("no backlog session record yet"),
    });
  });

  it("the first work repo stands; the second doesn't while the first's work is on", () => {
    expect(frontDoor({ main: A, machineConfig: two(true) })).toMatchObject({ standing: true });
    expect(frontDoor({ main: B, machineConfig: two(true) })).toEqual({
      standing: false,
      why: `the front door is ${A}`,
    });
    expect(frontDoor({ main: B, machineConfig: two(false) })).toMatchObject({ standing: true });
    // No `work`: the repo's own config decides (the tool's own repo is off by default).
    expect(frontDoor({ main: B, machineConfig: two(undefined) }).standing).toBe(false);
    expect(
      frontDoor({ main: B, machineConfig: two(undefined), configs: { [A]: { tool: { self: true } } } })
        .standing,
    ).toBe(true);
  });

  it("reads the work switch with RISA_WORK_SELF aside", () => {
    const env = { RISA_WORK_SELF: "1" };
    expect(frontDoor({ main: B, machineConfig: two(false), env }).standing).toBe(true);
  });

  it("skips a first repo homed on another machine; one homed here or unclaimed is the front door", () => {
    const facts = { main: B, machineConfig: two(true), projects: { [A]: "alpha" }, me: "mac-a" };
    expect(frontDoor({ ...facts, homes: { alpha: { machine: "mac-b" } } }).standing).toBe(true);
    expect(frontDoor({ ...facts, homes: { alpha: { machine: "mac-a" } } }).standing).toBe(false);
    expect(frontDoor({ ...facts, homes: {} }).standing).toBe(false);
    // The homes file unreadable: the front door can't be told, so this one stands.
    expect(frontDoor({ ...facts, homes: null })).toMatchObject({
      standing: true,
      why: expect.stringContaining("can't be read"),
    });
  });

  it("a first repo with no store is the front door whatever the homes say", () => {
    expect(
      frontDoor({ main: B, machineConfig: two(true), homes: { alpha: { machine: "mac-b" } }, me: "mac-a" })
        .standing,
    ).toBe(false);
  });

  it(`${ON_DEMAND_VAR}=off keeps every checkout standing`, () => {
    expect(frontDoor({ main: B, machineConfig: two(true), env: { [ON_DEMAND_VAR]: "off" } })).toEqual({
      standing: true,
      why: `${ON_DEMAND_VAR} is off`,
    });
  });
});

describe("wakeOf", () => {
  it("opens for undelivered messages, by count", () => {
    expect(wakeOf({ undelivered: 0 })).toEqual({ open: false, why: "nothing waiting" });
    expect(wakeOf({ undelivered: 1 })).toEqual({ open: true, why: "1 message waiting" });
    expect(wakeOf({ undelivered: 2 })).toEqual({ open: true, why: "2 messages waiting" });
  });
});

describe("keepAliveDecision with onDemand", () => {
  const NOW = Date.parse("2026-11-29T12:00:00Z");
  const decide = (/** @type {Record<string, any>} */ facts) =>
    keepAliveDecision({ processes: [], now: NOW, ...facts });
  const away = (/** @type {number} */ n) => ({
    standing: false,
    why: `the front door is ${A}`,
    wake: wakeOf({ undelivered: n }),
  });

  it("standing: opens as today, and a pause still holds it", () => {
    const onDemand = { standing: true, why: "the front door", wake: wakeOf({ undelivered: 0 }) };
    expect(decide({ onDemand })[0]).toEqual({
      kind: "backlog",
      action: "open",
      why: "no live backlog session",
      deaths: 0,
    });
    expect(decide({ onDemand, paused: true })[0]).toMatchObject({
      action: "none",
      why: "the dispatcher is paused",
    });
  });

  it("not standing and nothing waiting: none, the why says on demand", () => {
    expect(decide({ onDemand: away(0) })[0]).toEqual({
      kind: "backlog",
      action: "none",
      why: `on demand: nothing waiting (the front door is ${A})`,
    });
  });

  it("not standing with a message: opens, marked onDemand, past a pause but not off, work off or a stop", () => {
    const open = {
      kind: "backlog",
      action: "open",
      why: "on demand: 1 message waiting",
      deaths: 0,
      onDemand: true,
    };
    expect(decide({ onDemand: away(1) })[0]).toEqual(open);
    expect(decide({ onDemand: away(1), paused: true })[0]).toEqual(open);
    expect(decide({ onDemand: away(1), off: true })[0].action).toBe("none");
    expect(decide({ onDemand: away(1), work: { on: false, why: "off" } })[0].action).toBe("none");
    expect(decide({ onDemand: away(1), keep: { backlog: { stopped: true } } })[0].action).toBe("none");
    // A quick death counts as today.
    const died = decide({
      onDemand: away(1),
      keep: { backlog: { deaths: 1, openedAt: NOW - 5 * 60_000 } },
    })[0];
    expect(died).toMatchObject({ action: "open", deaths: 2, onDemand: true });
    expect(died.why).toBe("on demand: 1 message waiting; backlog died soon after opening (2 of 3)");
  });

  it("the inbox kind ignores it", () => {
    expect(decide({ kinds: ["inbox"], onDemand: away(0) })[0]).toEqual({
      kind: "inbox",
      action: "open",
      why: "no live inbox session",
      deaths: 0,
    });
  });
});

describe("the tick, off the front door", () => {
  useDispatchRepo();
  const keptOpens = () => openCalls().filter((c) => c[0] === "backlog");
  const mailbox = () => mailboxDir(main);
  const usageDir = () => join(loops, ".usage");
  let env = /** @type {Record<string, string>} */ ({});
  const send = () =>
    createMessage(mailbox(), {
      from: { project: "alpha", machine: "mac-a", session: "backlog" },
      to: "fixture",
      text: "a question for you",
      now: T0 * 1000,
    });
  /** A current reading of the 5-hour window (dispatch-drain.test.mjs's). */
  const reading = (/** @type {number} */ percent) => {
    mkdirSync(usageDir(), { recursive: true });
    writeFileSync(
      join(usageDir(), "reader.json"),
      JSON.stringify({
        session: "reader",
        windows: {
          fiveHour: {
            percent,
            at: new Date(T0 * 1000).toISOString(),
            resetsAt: new Date((T0 + 3600) * 1000).toISOString(),
          },
        },
      }),
    );
  };

  beforeEach(() => {
    rmSync(mailbox(), { recursive: true, force: true });
    rmSync(usageDir(), { recursive: true, force: true });
    const file = join(root, "machine.json");
    writeFileSync(
      file,
      JSON.stringify({
        repos: [
          { path: join(root, "alpha"), work: true },
          { path: main, work: true },
        ],
      }),
    );
    env = { RISA_KEEP_SESSIONS: "on", RISA_MACHINE_CONFIG: file };
    // A record from an earlier session: a local send can route here.
    deadRecord("backlog", { kind: "backlog" });
  });

  it("with an empty mailbox opens nothing, and says on demand", () => {
    expect(ok(["--dry-run"], env)).toContain(
      `keep-alive backlog: on demand: nothing waiting (the front door is ${join(root, "alpha")})`,
    );
    ok(["--once"], env);
    expect(keptOpens()).toEqual([]);
  });

  it("a delivered message wakes nothing", () => {
    const m = send();
    markDelivered(mailbox(), [m.id], T0 * 1000);
    ok(["--once"], env);
    expect(keptOpens()).toEqual([]);
  });

  it("with an undelivered message opens it, its entry marked onDemand", () => {
    send();
    expect(ok(["--once"], env)).toContain("keep-alive backlog: open (on demand: 1 message waiting)");
    expect(keptOpens()).toEqual([["backlog", "--background"]]);
    expect(dstate().keepAlive.backlog).toEqual({ deaths: 0, openedAt: T0 * 1000, onDemand: true });
  });

  it("opens it while paused and while draining, not while limited", () => {
    send();
    ok(["--pause", "t"]);
    ok(["--once"], env);
    expect(keptOpens()).toHaveLength(1);
    expect(dstate().keepAlive.backlog.onDemand).toBe(true);

    ok(["--resume"]);
    rmSync(join(loops, ".dispatch.json"));
    deadRecord("backlog", { kind: "backlog" });
    reading(98.5);
    ok(["--once"], { ...env, RISA_USAGE_WATCH: "" });
    expect(dstate().drain).toMatchObject({ state: "draining" });
    expect(keptOpens()).toHaveLength(2);

    rmSync(join(loops, ".dispatch.json"));
    deadRecord("backlog", { kind: "backlog" });
    reading(99.7);
    ok(["--once"], { ...env, RISA_USAGE_WATCH: "" });
    expect(keptOpens()).toHaveLength(2);
  });

  it("stands as today with the variable off, and with no backlog record yet", () => {
    ok(["--once"], { ...env, [ON_DEMAND_VAR]: "off" });
    expect(keptOpens()).toHaveLength(1);
    expect(dstate().keepAlive.backlog.onDemand).toBeUndefined();
    rmSync(join(loops, ".dispatch.json"));
    rmSync(sessions, { recursive: true, force: true });
    ok(["--once"], env);
    expect(keptOpens()).toHaveLength(2);
    expect(JSON.parse(readFileSync(join(sessions, "backlog.json"), "utf8"))).toMatchObject({ managed: true });
  });
});
