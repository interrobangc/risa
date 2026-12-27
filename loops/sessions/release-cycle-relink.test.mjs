// A new release and the managed sessions on an older one (loops/sessions/release-cycle.ts): over temp
// main checkouts, their session records and a releases folder of fake releases that log what they run.
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { keepAliveDecision } from "../dispatch/keep-alive.ts";
import { JournalDown } from "../landing/journal-store.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { cycleLandings, cycleTarget } from "../dispatch/cycle-facts.ts";
import * as chat from "./chat-run.ts";
import { cycleAfterRelink, cycledEntry, cycleSessions } from "./release-cycle.ts";
import { readRecord, writeRecord } from "./record.ts";

/** The environment with none of the running test's RISA_* variables. */
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));

describe("a new release cycles a managed tender and coordinator on an older prompt (RISA-1559)", () => {
  /**
   * A fixture: a releases folder (RISA_RELEASES_DIR) whose fake releases render their
   * prompts from PROMPTS and log their end and open calls to a file, and a main checkout
   * (MAIN, risa.json the sample's, PIN its risaVersion) with its session records.
   */
  const fixture = () => {
    const dir = realpathSync(testTempDir("release-cycle-"));
    const log = join(dir, "calls.log");
    writeFileSync(log, "");
    const env = { ...clean(), HOME: dir, RISA_RELEASES_DIR: join(dir, "releases"), CYCLE_LOG: log };
    /** Release VERSION, rendering PROMPTS (role → text); its folder. */
    const release = (/** @type {string} */ version, /** @type {Record<string, string>} */ prompts) => {
      const folder = join(env.RISA_RELEASES_DIR, `v${version}`);
      mkdirSync(join(folder, "loops"), { recursive: true });
      writeFileSync(join(folder, "package.json"), JSON.stringify({ version }));
      const script = (/** @type {string} */ name, /** @type {string} */ body) => {
        writeFileSync(join(folder, "loops", name), `#!/usr/bin/env bash\n${body}\n`);
        chmodSync(join(folder, "loops", name), 0o755);
      };
      script(
        "prompt.sh",
        `case $1 in ${Object.entries(prompts)
          .map(([role, text]) => `${role}) echo ${JSON.stringify(text)} ;;`)
          .join(" ")} *) exit 1 ;; esac`,
      );
      script("end-session.sh", `echo "v${version} end $*" >> "$CYCLE_LOG"; echo "Ending $1."`);
      script(
        "open-session.sh",
        `echo "v${version} open $*" >> "$CYCLE_LOG"; [ -z "$CYCLE_OPEN_FAIL" ] || exit 1; echo "Opened $1."`,
      );
      return folder;
    };
    /** A main checkout under DIR named NAME, pinning PIN when given; its path. */
    const repo = (/** @type {string} */ name, pin = "") => {
      const main = join(dir, name);
      mkdirSync(main, { recursive: true });
      const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
      writeFileSync(
        join(main, "risa.json"),
        JSON.stringify({ ...sample, name, ...(pin ? { risaVersion: pin } : {}) }),
      );
      return main;
    };
    /** MAIN's record for KIND (a live one, per the injected liveness). */
    const record = (
      /** @type {string} */ main,
      /** @type {string} */ kind,
      /** @type {Record<string, unknown>} */ fields,
    ) =>
      writeRecord(join(main, ".loops", ".sessions"), kind, {
        kind,
        pid: 4242,
        started: new Date().toISOString(),
        ...fields,
      });
    const calls = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    return { env, release, repo, record, calls };
  };
  const live = () => true;
  /** MAIN's landings: none under way, or one when BUSY. */
  const landings = (/** @type {string} */ main, busy = false) => ({
    landingDir: join(main, ".loops", ".landing"),
    landingBusy: () => busy,
  });

  it("cycles a managed tender whose prompt the new release changed, and leaves one whose prompt is the same", () => {
    const f = fixture();
    f.release("1.0.0", { tender: "tend the lanes", coordinator: "coordinate" });
    const next = f.release("1.1.0", { tender: "tend the lanes and file reports", coordinator: "coordinate" });
    const main = f.repo("alpha");
    f.record(main, "tender", { managed: true, release: "1.0.0" });
    /** @type {string[]} */
    const lines = [];
    const acts = cycleSessions({
      main,
      root: next,
      env: f.env,
      live,
      ...landings(main),
      out: (l) => void lines.push(l),
    });
    expect(acts.map((a) => [a.kind, a.action])).toEqual([["tender", "cycle"]]);
    expect(f.calls()).toEqual(["v1.1.0 end tender", "v1.1.0 open tender"]);
    expect(lines).toEqual([
      "release-cycle tender: cycled (v1.0.0 → v1.1.0, its prompt changed): Opened tender.",
    ]);

    const g = fixture();
    g.release("1.0.0", { tender: "tend the lanes" });
    const same = g.release("1.0.1", { tender: "tend the lanes" });
    const beta = g.repo("beta");
    g.record(beta, "tender", { managed: true, release: "1.0.0" });
    const kept = cycleSessions({ main: beta, root: same, env: g.env, live, ...landings(beta) });
    expect(kept.map((a) => [a.kind, a.action])).toEqual([["tender", "kept"]]);
    expect(g.calls()).toEqual([]);
    // Moved up, so the next tick renders nothing again.
    expect(readRecord(join(beta, ".loops", ".sessions"), "tender")?.release).toBe("1.0.1");
    expect(cycleSessions({ main: beta, root: same, env: g.env, live, ...landings(beta) })).toEqual([]);
  });

  it("cycles a managed coordinator whose prompt changed, but leaves one with a landing under way, saying why", () => {
    const f = fixture();
    f.release("1.0.0", { tender: "tend", coordinator: "coordinate" });
    const next = f.release("1.1.0", { tender: "tend", coordinator: "coordinate the fleet" });
    const main = f.repo("alpha");
    f.record(main, "coordinator", { managed: true, release: "1.0.0" });
    /** @type {string[]} */
    const lines = [];
    const out = (/** @type {string} */ l) => void lines.push(l);
    const left = cycleSessions({ main, root: next, env: f.env, live, ...landings(main, true), out });
    expect(left.map((a) => [a.kind, a.action])).toEqual([["coordinator", "left"]]);
    expect(lines).toEqual([
      "release-cycle coordinator: left on v1.0.0 (its prompt changed in v1.1.0, but a landing is under way; cycled once it ends)",
    ]);
    expect(f.calls()).toEqual([]);
    expect(readRecord(join(main, ".loops", ".sessions"), "coordinator")?.release).toBe("1.0.0");

    const cycled = cycleSessions({ main, root: next, env: f.env, live, ...landings(main) });
    expect(cycled.map((a) => [a.kind, a.action])).toEqual([["coordinator", "cycle"]]);
    expect(f.calls()).toEqual(["v1.1.0 end coordinator", "v1.1.0 open coordinator"]);
  });

  it("leaves a tender whose turn holds a phone message, and cycles it once the turn is over", () => {
    const f = fixture();
    f.release("1.0.0", { tender: "tend" });
    const next = f.release("1.1.0", { tender: "tend the lanes" });
    const main = f.repo("alpha");
    f.record(main, "tender", { managed: true, release: "1.0.0", pid: process.pid });
    const run = { sessions: join(main, ".loops", ".sessions"), name: "tender", launch: String(process.pid) };
    chat.reserveRun(run);
    chat.bindRun(run, { conversation: "talk-1", socket: "/s/1.sock" }, {}, {});
    chat.openTurn(run, "t1");
    chat.beginTake(run, "k");
    chat.settleTake(run, "k", ["m1"]);
    chat.gaveTake(run, "k");
    const cycle = () => cycleSessions({ main, root: next, env: f.env, live, ...landings(main) });
    expect(cycle().map((a) => a.action)).toEqual(["left"]);
    expect(f.calls()).toEqual([]);
    chat.endTurn(run);
    expect(cycle().map((a) => a.action)).toEqual(["cycle"]);
  });

  // RISA-4186: a journal that can't be read is never "no landing": the coordinator is left,
  // the line said once.
  it("leaves the coordinator when the landing journal can't be read, saying so once", () => {
    const f = fixture();
    f.release("1.0.0", { coordinator: "coordinate" });
    const next = f.release("1.1.0", { coordinator: "coordinate anew" });
    const main = f.repo("alpha");
    f.record(main, "coordinator", { managed: true, release: "1.0.0" });
    const journal = {
      list: () => {
        throw new JournalDown("the hub can't be asked");
      },
    };
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const acts = cycleSessions({
        main,
        root: next,
        env: f.env,
        live,
        ...cycleLandings({ main, env: f.env, journal }),
      });
      expect(acts.map((a) => [a.kind, a.action])).toEqual([["coordinator", "left"]]);
      expect(f.calls()).toEqual([]);
      expect(said).toHaveBeenCalledTimes(1);
    } finally {
      said.mockRestore();
    }
  });

  it("never cycles a session opened by hand, a dead one or one with no recorded release", () => {
    const f = fixture();
    f.release("1.0.0", { tender: "tend", coordinator: "coordinate" });
    const next = f.release("2.0.0", { tender: "tend anew", coordinator: "coordinate anew" });
    const main = f.repo("alpha");
    f.record(main, "tender", { release: "1.0.0" });
    f.record(main, "coordinator", { managed: false, release: "1.0.0" });
    expect(cycleSessions({ main, root: next, env: f.env, live, ...landings(main) })).toEqual([]);
    f.record(main, "tender", { managed: true, release: undefined });
    f.record(main, "coordinator", { managed: true, release: "1.0.0" });
    expect(cycleSessions({ main, root: next, env: f.env, live: () => false, ...landings(main) })).toEqual([]);
    expect(
      cycleSessions({ main, root: next, env: f.env, live, ...landings(main) }).map((a) => a.kind),
    ).toEqual(["coordinator"]);
    expect(f.calls()).toEqual(["v2.0.0 end coordinator", "v2.0.0 open coordinator"]);
  });

  it("after a relink, names each machine repo's session its dispatcher will cycle, ending and opening nothing itself", () => {
    // The install path ends nothing: pause and usage state are the dispatcher's tick's
    // to respect, so a paused or draining repo's session is never cycled from here.
    const f = fixture();
    f.release("1.0.0", { tender: "tend" });
    const next = f.release("1.1.0", { tender: "tend better" });
    const alpha = f.repo("alpha");
    const pinned = f.repo("pinned", "1.0.0");
    for (const main of [alpha, pinned]) f.record(main, "tender", { managed: true, release: "1.0.0" });
    const machine = join(f.env.HOME, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: alpha }, { path: pinned }] }));
    /** @type {string[]} */
    const lines = [];
    const acts = cycleAfterRelink(
      next,
      [alpha, pinned],
      { ...f.env, RISA_MACHINE_CONFIG: machine },
      (l) => void lines.push(l),
      {
        live,
      },
    );
    expect(acts.map((a) => [a.kind, a.action])).toEqual([["tender", "left"]]);
    expect(f.calls()).toEqual([]);
    expect(lines).toEqual([
      `release-cycle tender (${alpha}): on v1.0.0; its dispatcher cycles it onto v1.1.0 on its next tick if its prompt changed (not while paused, draining or limited)`,
    ]);
    expect(readRecord(join(alpha, ".loops", ".sessions"), "tender")?.release).toBe("1.0.0");
  });

  it("cycles nothing in a repo whose work switch is off, from the tick or after a relink", () => {
    const f = fixture();
    f.release("1.0.0", { tender: "tend" });
    const next = f.release("1.1.0", { tender: "tend better" });
    const main = f.repo("alpha");
    f.record(main, "tender", { managed: true, release: "1.0.0" });
    const machine = join(f.env.HOME, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: false }] }));
    const env = { ...f.env, RISA_MACHINE_CONFIG: machine };
    /** @type {string[]} */
    const lines = [];
    const out = (/** @type {string} */ l) => void lines.push(l);
    expect(cycleSessions({ main, root: next, env, live, ...landings(main), out })).toEqual([]);
    expect(cycleAfterRelink(next, [main], env, out, { live })).toEqual([]);
    expect(lines).toEqual([]);
    expect(f.calls()).toEqual([]);
    // The dispatcher's own switch, passed in, decides the same.
    expect(
      cycleSessions({
        main,
        root: next,
        env: f.env,
        live,
        ...landings(main),
        work: { on: false, why: "off" },
      }),
    ).toEqual([]);
    expect(f.calls()).toEqual([]);
  });

  it("targets the release the link runs for an unpinned repo, the fallback for a pinned one or no link", () => {
    // A release changing only shell prompts never re-execs the dispatcher, so its own
    // folder (the fallback) would stay the old release.
    const f = fixture();
    const old = f.release("1.0.0", { tender: "tend" });
    const next = f.release("1.1.0", { tender: "tend better" });
    mkdirSync(join(next, "bin"), { recursive: true });
    writeFileSync(join(next, "bin", "risa"), "#!/usr/bin/env bash\n");
    const alpha = f.repo("alpha");
    const pinned = f.repo("pinned", "1.0.0");
    const link = join(f.env.HOME, "link-risa");
    const env = { ...f.env, RISA_BIN_LINK: link };
    expect(cycleTarget({ main: alpha, fallback: old, env })).toBe(old);
    symlinkSync(join(next, "bin", "risa"), link);
    expect(cycleTarget({ main: alpha, fallback: old, env })).toBe(realpathSync(next));
    expect(cycleTarget({ main: pinned, fallback: old, env })).toBe(old);
    expect(cycleTarget({ main: alpha, fallback: old, env: { ...f.env, RISA_BIN_LINK: "" } })).toBe(old);
  });

  it("gives a cycled kind the start grace, so an immediate tick opens no second one; a failed reopen puts it back", () => {
    const f = fixture();
    f.release("1.0.0", { tender: "tend" });
    const next = f.release("1.1.0", { tender: "tend better" });
    const main = f.repo("alpha");
    const now = Date.parse("2026-11-01T12:00:00Z");
    const earlier = { deaths: 0, openedAt: now - 3_600_000 };
    /** @type {Record<string, any>} */
    let keep = { tender: earlier };
    const opening = (/** @type {string} */ kind) => {
      const before = keep[kind];
      keep = cycledEntry(keep, kind, now);
      return () => void (keep = { ...keep, [kind]: before });
    };
    f.record(main, "tender", { managed: true, release: "1.0.0" });
    const acts = cycleSessions({ main, root: next, env: f.env, live, ...landings(main), opening });
    expect(acts.map((a) => [a.kind, a.action])).toEqual([["tender", "cycle"]]);
    expect(keep.tender).toEqual({ deaths: 0, openedAt: now });
    // The next tick, before the new tab wrote a live record: nothing more opens.
    const tick = keepAliveDecision({
      kinds: ["tender"],
      sessions: [],
      keep,
      now: now + 5_000,
    });
    expect(tick.map((d) => [d.action, d.why])).toEqual([["none", "just opened"]]);

    f.record(main, "tender", { managed: true, release: "1.0.0" });
    keep = { tender: earlier };
    const failed = cycleSessions({
      main,
      root: next,
      env: { ...f.env, CYCLE_OPEN_FAIL: "1" },
      live,
      ...landings(main),
      opening,
    });
    expect(failed.map((a) => [a.kind, a.action])).toEqual([["tender", "failed"]]);
    expect(keep.tender).toEqual(earlier);
    // Its grace long gone, the keep-alive reopens the ended session.
    const after = keepAliveDecision({
      kinds: ["tender"],
      sessions: [],
      keep,
      now: now + 5_000,
    });
    expect(after.map((d) => d.action)).toEqual(["open"]);
  });
});
