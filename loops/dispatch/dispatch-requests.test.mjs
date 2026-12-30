// The dispatcher's session-request tick: dispatch.mjs on dispatch-fixture.mjs's
// throwaway repo, each request's line launched in the background as the tick runs it.
import { takeRequest } from "./step-requests.ts";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequest } from "../sessions/request-store.ts";
import { requestLine } from "../sessions/request-text.ts";
import { releaseScript } from "../sessions/release-script.ts";
import { loadConfig } from "../config/config.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { launchBin, sessionLine, sh } from "../dispatch.mjs";
import {
  root,
  main,
  loops,
  sessions,
  state,
  scripts,
  claudeCalls,
  openCalls,
  ok,
  T0,
  deadRecord,
  useDispatchRepo,
  CLAUDE,
} from "./dispatch-fixture.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";
import { requestStep } from "../test-support/dispatch-calls.ts";
import { pathsOf } from "./state.ts";

useDispatchRepo();

// RISA-1125: a dispatcher from release v0.2.4 in a project pinned to v0.2.5 (a pin its
// own pickup moved, or a release whose code hashes the same) launches v0.2.5's scripts.
// Both releases are older, flat ones (session.sh beside prompt.sh in loops/, RISA-3219);
// a checkout holds the wrapper under sessions/.
describe("the launch's scripts", () => {
  const at = realpathSync(tempDir("dispatch-launch-"));
  const home = join(at, "home");
  /** A tool folder at DIR holding bin/risa and, under loops/, prompt.sh and the wrapper at WRAPPER. */
  const tool = (/** @type {string} */ dir, wrapper = "session.sh") => {
    mkdirSync(join(dir, "bin"), { recursive: true });
    mkdirSync(join(dir, "loops", "sessions"), { recursive: true });
    writeFileSync(join(dir, "bin", "risa"), "#!/usr/bin/env bash\n");
    for (const f of [wrapper, "prompt.sh"]) writeFileSync(join(dir, "loops", f), "#!/usr/bin/env bash\n");
    return dir;
  };
  const release = (/** @type {string} */ v) => tool(join(home, ".risa", "releases", v));
  const old = release("v0.2.4");
  const pinned = release("v0.2.5");
  /** A fake project's main checkout pinning PIN, and the env a dispatcher there has (lib.sh's found mark). */
  const project = (/** @type {string} */ pin) => {
    const dir = join(at, `project-${pin}`);
    mkdirSync(join(dir, ".git"), { recursive: true });
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(dir, "risa.json"), `${JSON.stringify({ ...raw, risaVersion: pin })}\n`);
    const file = join(dir, "risa.json");
    return { dir, env: { HOME: home, RISA_CONFIG: file, RISA_CONFIG_FOUND: file } };
  };
  const launch = (/** @type {string} */ pin, own = old) => {
    const { dir, env } = project(pin);
    const bin = launchBin({ main: dir, env, own });
    return {
      start: sessionLine({ kind: "prd", topic: "fixes-bug", dir, wrapper: releaseScript(bin, "session.sh") }),
      request: requestLine({
        request: /** @type {any} */ ({ session: "backlog-x", model: "opus", remote: "backlog - x" }),
        main: dir,
        wrapper: releaseScript(bin, "session.sh"),
        sh,
      }),
    };
  };

  it("names the pinned release's flat session.sh and prompt.sh when the pin is newer than the dispatcher's release", () => {
    const { start, request } = launch("0.2.5");
    expect(start).toContain(` && ${join(pinned, "loops", "session.sh")} prd-fixes-bug --auto --managed -- `);
    expect(start).toContain(`$(${join(pinned, "loops", "prompt.sh")} orchestrator fixes-bug --auto)`);
    expect(request).toContain(`${join(pinned, "loops", "session.sh")} backlog-x `);
    expect(request).toContain(join(pinned, "loops", "prompt.sh"));
    for (const line of [start, request]) expect(line).not.toContain(old);
  });

  it("with the pin unchanged it is as before: the dispatcher's own release", () => {
    const { start } = launch("0.2.4");
    expect(start).toContain(` && ${join(old, "loops", "session.sh")} prd-fixes-bug `);
    expect(start).toContain(`$(${join(old, "loops", "prompt.sh")} orchestrator`);
    expect(start).not.toContain(pinned);
  });

  it("keeps its own when the pinned release isn't installed, or it runs from a checkout", () => {
    expect(launch("0.2.9").start).toContain(join(old, "loops", "session.sh"));
    const checkout = tool(join(at, "checkout"), join("sessions", "session.sh"));
    const { start } = launch("0.2.5", checkout);
    expect(start).toContain(join(checkout, "loops", "sessions", "session.sh"));
    expect(start).toContain(`$(${join(checkout, "loops", "prompt.sh")} orchestrator`);
  });

  afterAll(() => removeTemp(at));
});

// The request's line runs as the tick launches it: the real session.sh, prompt.sh and lib.sh,
// down to the fixture's stub claude (bg-claude-stub.ts), whose `--bg` calls are the launches.
describe("the session-request tick", () => {
  const requests = () => join(loops, ".requests");
  const file = (name, opts = {}) => createRequest(requests(), { name, now: T0 * 1000, ...opts });
  const stored = (id) => JSON.parse(readFileSync(join(requests(), `${id}.json`), "utf8"));
  const notices = () =>
    existsSync(join(loops, ".notices"))
      ? readdirSync(join(loops, ".notices"))
          .filter((f) => f.endsWith(".json"))
          .map((f) => JSON.parse(readFileSync(join(loops, ".notices", f), "utf8")).text)
      : [];
  /** The background launches of backlog-NAME: the stub claude's `--bg` calls under its Remote Control name. */
  const launchesOf = (name) =>
    claudeCalls()
      .filter((c) => c.args[0] === "--bg")
      .map((c) => c.args)
      .filter((a) => a[a.indexOf("--remote-control") + 1]?.startsWith(`backlog - ${name} (`));
  const record = (name) => JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));
  const projectName = () => loadConfig().config.name;
  let stub = "";

  beforeAll(() => {
    stub = readFileSync(scripts("sessions/session.sh"), "utf8");
    copyLoops(main, {
      roots: ["loops/config/config.ts", "loops/sessions/headless.ts", "loops/sessions/sessions.ts"],
      extra: [
        "sessions/session.sh",
        "prompt.sh",
        "shared/lib.sh",
        "context-settings.json",
        "inbox-settings.json",
      ],
    });
  });
  afterAll(() => writeFileSync(scripts("sessions/session.sh"), stub));

  it("launches backlog-<name> in the background through session.sh, with the brief on top, and posts the opened notice", () => {
    const brief = join(root, "a-brief.md");
    writeFileSync(brief, "Fictional task: sort the reminders.\n");
    const r = file("reminders", { brief, model: "sonnet", from: "backlog" });
    expect(ok()).toContain(`session request ${r.id}: opened backlog-reminders`);
    const launched = launchesOf("reminders");
    expect(launched).toHaveLength(1);
    const [args] = launched;
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
    expect(args[args.indexOf("--remote-control") + 1]).toBe(`backlog - reminders (${projectName()})`);
    // The prompt is the last word.
    const prompt = args.at(-1);
    expect(prompt).toMatch(/## Brief from the session before[\s\S]*Fictional task: sort the reminders/);
    expect(prompt.indexOf("Fictional task")).toBeLessThan(
      prompt.indexOf("You are the extra backlog session"),
    );
    expect(record("backlog-reminders")).toMatchObject({
      kind: "backlog",
      managed: true,
      headless: "true",
      model: "sonnet",
      remote: "backlog - reminders",
    });
    expect(openCalls()).toEqual([]);
    expect(stored(r.id).state).toBe("opened");
    expect(notices()).toEqual([`request ${r.id} (for backlog): opened \`backlog - reminders\``]);
    ok();
    expect(launchesOf("reminders")).toHaveLength(1);
  });

  // RISA-5439: one stored by an older release stopped the queue: it was neither opened nor settled.
  it("a request on a model no program runs is refused, and the next one opens on the next tick", () => {
    const bad = file("odd");
    const at = join(requests(), `${bad.id}.json`);
    writeFileSync(at, JSON.stringify({ ...stored(bad.id), model: "warble-3" }));
    const good = file("after-odd");
    expect(ok()).toContain(`session request ${bad.id}: refused (`);
    expect(stored(bad.id)).toMatchObject({ state: "refused", why: expect.stringContaining("warble-3") });
    expect(launchesOf("odd")).toEqual([]);
    ok();
    expect(stored(good.id).state).toBe("opened");
  });

  // RISA-4453: a request for a session already up was refused, and its wait exited 1.
  it("serves a live name by its session, opening nothing, and never takes it again", () => {
    writeFileSync(join(root, "processes"), `${CLAUDE} --remote-control backlog - busy You are\n`);
    const r = file("busy");
    ok();
    expect(launchesOf("busy")).toEqual([]);
    expect(stored(r.id)).toMatchObject({ state: "opened" });
    expect(stored(r.id).confirmedAt).toBeTruthy();
    ok();
    expect(notices()).toHaveLength(1);
  });

  // RISA-2547: a pause held every request; a request is a session asked for by name, not topic work.
  it("a paused dispatcher still opens a pending request; --dry-run says what it would do and writes nothing", () => {
    const r = file("later");
    expect(ok(["--dry-run"])).toContain(`session request ${r.id}: would open backlog-later`);
    expect(stored(r.id).state).toBe("pending");
    expect(launchesOf("later")).toEqual([]);
    expect(notices()).toEqual([]);
    // As --pause leaves the state (the command's own test is pause-command.test.mjs).
    const paused = { at: new Date(T0 * 1000).toISOString(), why: "t" };
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ paused }));
    expect(ok()).toContain("paused");
    expect(stored(r.id).state).toBe("opened");
    expect(launchesOf("later")).toHaveLength(1);
  });

  it("takes one a tick, oldest first, and the first's session, up on the next, serves the second", () => {
    const a = file("same");
    const b = file("same");
    ok();
    expect(stored(a.id).state).toBe("opened");
    expect(stored(b.id).state).toBe("pending");
    ok();
    expect(stored(b.id).state).toBe("opened");
    expect(stored(b.id).confirmedAt).toBeTruthy();
    expect(launchesOf("same")).toHaveLength(1);
  });

  it("a kept session opened on this tick counts toward the limit, and the keep-alive never reopens a named session", () => {
    deadRecord("backlog-gone", { kind: "backlog", remote: "backlog - gone" });
    file("one");
    // The tender (queue-tender) is its own kept kind: off here, so every open counts. The kept
    // backlog kind has no live record, so it opens under its own name; the named one never does.
    const kept = { RISA_KEEP_SESSIONS: "on", RISA_TENDER: "off", RISA_MAX_BACKLOG_SESSIONS: "1" };
    expect(ok(["--once"], kept)).toContain("1 backlog sessions are live, the limit is 1");
    expect(openCalls()).toEqual([["backlog"]]);
    for (const name of ["one", "gone"]) expect(launchesOf(name)).toEqual([]);
  });

  it("a launch that doesn't start is refused with its reason and a notice, and no record", () => {
    const r = file("real-none");
    expect(ok(["--once"], { STUB_BG_FAIL: "backlog - real-none" })).toContain(
      `session request ${r.id}: refused (`,
    );
    const settled = stored(r.id);
    expect(settled.state).toBe("refused");
    expect(settled.why).toContain("stub: --bg refused for backlog - real-none");
    expect(existsSync(join(sessions, "backlog-real-none.json"))).toBe(false);
    expect(notices().some((t) => t.includes(r.id) && t.includes("not opened"))).toBe(true);
  });

  it("a request with no model is launched on opus, recorded as a background session, openingAt stamped before the launch ran", () => {
    const r = createRequest(requests(), { name: "real-up", now: T0 * 1000 });
    // session.sh's stand-in keeps the request as the launch found it, then runs the real one.
    const real = scripts("sessions/session-real.sh");
    copyFileSync(scripts("sessions/session.sh"), real);
    const seen = readFileSync(scripts("sessions/session.sh"), "utf8");
    writeFileSync(
      scripts("sessions/session.sh"),
      `#!/usr/bin/env bash\ncp ${sh(join(requests(), `${r.id}.json`))} "$STUB_STATE/at-open.json"\nexec bash ${sh(real)} "$@"\n`,
    );
    try {
      expect(ok()).toContain(`session request ${r.id}: opened backlog-real-up`);
    } finally {
      writeFileSync(scripts("sessions/session.sh"), seen);
      rmSync(real, { force: true });
    }
    expect(stored(r.id).state).toBe("opened");
    const launched = launchesOf("real-up");
    expect(launched).toHaveLength(1);
    expect(launched[0][launched[0].indexOf("--model") + 1]).toBe("opus");
    expect(record("backlog-real-up")).toMatchObject({
      kind: "backlog",
      managed: true,
      headless: "true",
      model: "opus",
      remote: "backlog - real-up",
    });
    const atOpen = JSON.parse(readFileSync(join(state, "at-open.json"), "utf8"));
    expect(atOpen).toMatchObject({ state: "pending", openingAt: new Date(T0 * 1000).toISOString() });
  });
});

// RISA-4513: a rotation earlier in the tick left its gathered record live, and the tick
// served a request with a session that had ended.
describe("a served request's recheck", () => {
  const at = realpathSync(tempDir("dispatch-recheck-"));
  afterAll(() => removeTemp(at));
  const now = T0 * 1000;

  /** A request for backlog-NAME, whose gathered record reads live beside another live backlog session, served or not by RECHECK. The gathered process list holds its line; a fresh one doesn't (RISA-4537). */
  const tick = (/** @type {string} */ name, /** @type {string} */ recheck) => {
    const p = pathsOf(join(at, name));
    mkdirSync(p.sessions, { recursive: true });
    const live = [`backlog-${name}`, "backlog-other"];
    for (const s of live)
      writeFileSync(
        join(p.sessions, `${s}.json`),
        JSON.stringify({ kind: "backlog", interactive: false, pid: 1 }),
      );
    const gathered = new Map([[1, { args: `claude --remote-control backlog - ${name} You are` }]]);
    let table = gathered;
    const r = createRequest(p.requests, { name, now });
    const read = [];
    const g = {
      facts: { now, work: null },
      records: live.map((s) => ({
        name: s,
        record: { kind: "backlog", interactive: false, pid: 1 },
        live: true,
        rotatingAt: null,
      })),
      processes: Object.assign(() => table, { stale: () => void (table = new Map()) }),
    };
    requestStep(/** @type {any} */ (p), /** @type {any} */ (g), {
      dryRun: false,
      env: { RISA_MAX_BACKLOG_SESSIONS: "1" },
      out: () => {},
      starting: [],
      tell: () => {},
      recheck: (record) => {
        read.push(record);
        return /** @type {any} */ (recheck);
      },
    });
    return { stored: JSON.parse(readFileSync(join(p.requests, `${r.id}.json`), "utf8")), read };
  };

  it("a lead's own launch that came to nothing doesn't hold its name against its retry", () => {
    const p = pathsOf(join(at, "again"));
    mkdirSync(p.sessions, { recursive: true });
    const openedAt = now - 60_000;
    writeFileSync(p.state, JSON.stringify({ keepAlive: { "lead-tides": { deaths: 0, openedAt } } }));
    const facts = /** @type {any} */ ({
      p,
      g: { facts: { now, work: null }, records: [], processes: () => new Map() },
      env: { RISA_PROCESS_FILE: "" },
    });
    const r = createRequest(p.requests, { name: "tides", role: "lead", model: "opus", now });
    const file = join(p.requests, `${r.id}.json`);
    const would = () => {
      /** @type {string[]} */ const said = [];
      takeRequest(facts, true, [], /** @type {any} */ ({}), (l) => said.push(l));
      return said.join();
    };
    expect(would()).toContain("would refuse");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), retried: 1 }));
    expect(would()).toContain("would open");
  });

  it("serves a request whose session's record still reads live", () => {
    const { stored, read } = tick("still", "live");
    expect(stored.state).toBe("opened");
    expect(stored.confirmedAt).toBeTruthy();
    expect(read).toEqual([{ kind: "backlog", interactive: false, pid: 1 }]);
  });

  it("leaves one whose session has ended since the tick's gather to the open path", () => {
    const { stored } = tick("ended", "dead");
    // The open path counts only backlog-other against the limit of 1: refused, never served.
    expect(stored.state).toBe("refused");
    expect(stored.confirmedAt).toBeFalsy();
  });
});
