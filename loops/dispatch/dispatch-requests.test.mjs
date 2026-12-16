// The dispatcher's session-request tick: dispatch.mjs on dispatch-fixture.mjs's
// throwaway repo.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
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
import { createRequest, requestLine } from "../sessions/session-requests.ts";
import { releaseScript } from "../sessions/release-script.ts";
import { loadConfig } from "../config/config.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { launchBin, sessionLine, sh } from "../dispatch.mjs";
import {
  HERE,
  root,
  main,
  loops,
  sessions,
  state,
  env,
  scripts,
  openCalls,
  ok,
  T0,
  deadRecord,
  useDispatchRepo,
  CLAUDE,
} from "./dispatch-fixture.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";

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
  const opensOf = (name) => openCalls().filter((c) => c[3] === `backlog-${name}`);

  it("opens backlog-<name> through session.sh, with the brief on top, and posts the opened notice", () => {
    const brief = join(root, "a-brief.md");
    writeFileSync(brief, "Fictional task: sort the reminders.\n");
    const r = file("reminders", { brief, model: "sonnet", from: "backlog" });
    expect(ok()).toContain(`session request ${r.id}: opened backlog-reminders`);
    const [open] = opensOf("reminders");
    expect(open).toEqual([
      "--command",
      `cd ${main} && prompt="$(${scripts("prompt.sh")} backlog --brief ${r.brief} || ${scripts("prompt.sh")} backlog)" && exec ${scripts("sessions/session.sh")} backlog-reminders --kind backlog --managed --headless -- --model sonnet --remote-control 'backlog - reminders' "$prompt"`,
      "--title",
      "backlog-reminders",
      "--session",
      "backlog-reminders",
      "--background",
    ]);
    expect(stored(r.id).state).toBe("opened");
    expect(notices()).toEqual([`request ${r.id} (for backlog): opened \`backlog - reminders\``]);
    ok();
    expect(opensOf("reminders")).toHaveLength(1);
  });

  it("the opened line really starts a recorded session with the brief at the top", () => {
    copyLoops(main, {
      roots: ["loops/config/config.ts"],
      extra: ["sessions/session.sh", "prompt.sh", "shared/lib.sh"],
    });
    cpSync(join(HERE, "..", "prompts"), scripts("prompts"), { recursive: true });
    const seen = join(root, "claude-args");
    const stub = join(root, "bin", "claude-args");
    writeFileSync(stub, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${seen}\n`);
    chmodSync(stub, 0o755);
    const brief = join(root, "b-brief.md");
    writeFileSync(brief, "Fictional task: tidy the labels.\n");
    file("labels", { brief });
    ok();
    const [open] = opensOf("labels");
    // Run in the foreground: the stub is no background daemon (headless.ts's launch is its own tests').
    expect(open[1]).toContain(" --headless -- ");
    const r = spawnSync("bash", ["-c", open[1].replace(" --headless -- ", " -- ")], {
      env: { ...env, RISA_CLAUDE_BIN: stub },
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    const args = readFileSync(seen, "utf8");
    expect(args).toContain(`--remote-control\nbacklog - labels (${loadConfig().config.name})\n`);
    expect(args).toMatch(/## Brief from the session before[\s\S]*Fictional task: tidy the labels/);
    expect(args.indexOf("Fictional task")).toBeLessThan(args.indexOf("You are the new backlog"));
    expect(JSON.parse(readFileSync(join(sessions, "backlog-labels.json"), "utf8"))).toMatchObject({
      kind: "backlog",
      managed: true,
      model: "opus",
      remote: "backlog - labels",
    });
  });

  it("refuses a live name with a notice, and never takes it again", () => {
    writeFileSync(join(root, "processes"), `${CLAUDE} --remote-control backlog - busy You are\n`);
    const r = file("busy");
    expect(ok()).toContain("refused (`backlog - busy` is already live)");
    expect(opensOf("busy")).toEqual([]);
    expect(stored(r.id)).toMatchObject({ state: "refused", why: "`backlog - busy` is already live" });
    expect(notices()[0]).toContain("not opened");
    ok();
    expect(notices()).toHaveLength(1);
  });

  // RISA-2547: a pause held every request; a request is a session asked for by name, not topic work.
  it("a paused dispatcher still opens a pending request; --dry-run says what it would do and writes nothing", () => {
    const opened = file("now");
    ok(["--pause", "t"]);
    ok();
    expect(stored(opened.id).state).toBe("opened");
    expect(opensOf("now")).toHaveLength(1);
    ok(["--resume"]);
    const r = file("later");
    const told = notices();
    expect(ok(["--dry-run"])).toContain(`session request ${r.id}: would open backlog-later`);
    expect(stored(r.id).state).toBe("pending");
    expect(opensOf("later")).toEqual([]);
    expect(notices()).toEqual(told);
  });

  it("takes one a tick, oldest first, and counts the first as up on the next", () => {
    const a = file("same");
    const b = file("same");
    ok();
    expect(stored(a.id).state).toBe("opened");
    expect(stored(b.id).state).toBe("pending");
    ok();
    expect(stored(b.id)).toMatchObject({ state: "refused", why: "`backlog - same` is already live" });
    expect(opensOf("same")).toHaveLength(1);
  });

  it("the keep-alive never reopens a named session", () => {
    deadRecord("backlog-gone", { kind: "backlog", remote: "backlog - gone" });
    writeFileSync(join(root, "processes"), `${CLAUDE} --remote-control backlog You are\n`);
    // The tender (queue-tender) is its own kept kind: off here, so every open counts.
    ok(["--once"], { RISA_KEEP_SESSIONS: "on", RISA_TENDER: "off" });
    expect(openCalls()).toEqual([]);
  });

  it("a kept session opened on this tick counts toward the limit", () => {
    file("one");
    expect(ok(["--once"], { RISA_KEEP_SESSIONS: "on", RISA_MAX_BACKLOG_SESSIONS: "1" })).toContain(
      "1 backlog sessions are live, the limit is 1",
    );
    expect(opensOf("one")).toEqual([]);
  });
});

// The real opener (open-session.sh) on a fake tab host: an osascript that runs nothing,
// or starts a sleeping stand-in session under FAKE_STARTS's name, as session.sh would.
describe("the session-request tick through the real opener", () => {
  const requests = () => join(loops, ".requests");
  const stored = (id) => JSON.parse(readFileSync(join(requests(), `${id}.json`), "utf8"));
  const osascript = () => join(root, "bin", "osascript");
  let stub = "";
  let quiet = "";
  const FAKE_TAB = `#!/usr/bin/env bash
cat >/dev/null
[[ -z \${FAKE_REQ:-} ]] || cp "$FAKE_REQ" "$STUB_STATE/at-open.json"
if [[ -n \${FAKE_STARTS:-} ]]; then
  sleep 30 </dev/null >/dev/null 2>&1 &
  echo $! >> "$STUB_STATE/started-pids"
  mkdir -p "$FAKE_SESSIONS"
  printf '{"pid":%s,"kind":"backlog","started":"%s"}' $! "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "${"$"}{FAKE_SESSIONS}/$FAKE_STARTS.json"
fi
`;
  const tick = (extra) =>
    ok(["--once"], { RISA_OPEN_START_WAIT: "1", RISA_OPEN_SETTLE: "0", FAKE_SESSIONS: sessions, ...extra });

  beforeAll(() => {
    stub = readFileSync(scripts("sessions/open-session.sh"), "utf8");
    quiet = readFileSync(osascript(), "utf8");
    copyLoops(main, {
      roots: ["loops/sessions/open-session.ts", "loops/config/host.ts", "loops/sessions/sessions.ts"],
      extra: ["sessions/open-session.sh", "shared/lib.sh"],
    });
    writeFileSync(osascript(), FAKE_TAB);
    execFileSync(osascript(), { input: "" });
  });
  afterAll(() => {
    const pids = join(state, "started-pids");
    if (existsSync(pids))
      for (const pid of readFileSync(pids, "utf8").split("\n").filter(Boolean)) {
        try {
          process.kill(Number(pid));
        } catch {
          /* ended */
        }
      }
    writeFileSync(scripts("sessions/open-session.sh"), stub);
    writeFileSync(osascript(), quiet);
    rmSync(join(sessions, "backlog-real-up.json"), { force: true });
  });

  it("a tab that runs nothing is refused with the opener's reason and a notice", () => {
    const r = createRequest(requests(), { name: "real-none", now: T0 * 1000 });
    expect(tick({})).toContain(`session request ${r.id}: refused (`);
    const settled = stored(r.id);
    expect(settled.state).toBe("refused");
    expect(settled.why).toMatch(/no session started/);
    expect(readdirSync(join(loops, ".notices")).length).toBeGreaterThan(0);
  });

  it("a tab that starts its session is opened, openingAt stamped before the opener ran", () => {
    const r = createRequest(requests(), { name: "real-up", now: T0 * 1000 });
    const out = tick({ FAKE_STARTS: "backlog-real-up", FAKE_REQ: join(requests(), `${r.id}.json`) });
    expect(out).toContain(`session request ${r.id}: opened backlog-real-up`);
    expect(stored(r.id).state).toBe("opened");
    const atOpen = JSON.parse(readFileSync(join(state, "at-open.json"), "utf8"));
    expect(atOpen).toMatchObject({ state: "pending", openingAt: new Date(T0 * 1000).toISOString() });
  });
});
