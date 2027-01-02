// `risa machine check`: what it makes of a machine (machine-check.ts `judge`) and how it reads one, on stand-in
// programs (machine-facts.ts `gather`). Every project, folder and login is made up.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { lingers } from "../config/host.ts";
import { stub } from "../test-support/autostart-fixture.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { judge } from "./machine-check.ts";
import { gather, run, sharedFolder } from "./machine-facts.ts";

const ran = (/** @type {any} */ over = {}) => ({ code: 0, out: "27.1", err: "", late: false, ...over });
const reason = (/** @type {string} */ id, soft = false) => ({
  id,
  why: `its ${id}`,
  soft,
  fix: `mend ${id}`,
});
const project = (/** @type {any} */ over = {}) => ({
  project: "harbor",
  main: "/git/harbor",
  reasons: [],
  release: "0.4.2",
  restart: ran(),
  ...over,
});
const MAC = { lingers: null, platform: "darwin" };
/** A Linux machine with all it needs, OVER in its place. */
const facts = (/** @type {any} */ over = {}) => ({
  platform: "linux",
  tools: [
    { name: "git", file: "/usr/bin/git", needed: true },
    { name: "codex", file: null, needed: false },
  ],
  node: "/opt/node/bin/node",
  label: "Claude",
  version: {},
  docker: ran(),
  machineCheck: ran({ out: "" }),
  config: { at: "/home/quill/.risa/machine.json", state: "ok" },
  logins: [{ name: "main", loggedIn: true, line: "claude auth login" }],
  github: { in: true },
  hub: { state: "ok" },
  offers: [],
  projects: [project()],
  elsewhere: [],
  lingers: true,
  spotlight: null,
  trial: null,
  ...over,
});
const judged = (/** @type {any} */ over) => judge(/** @type {any} */ (facts(over)));
const states = (/** @type {any} */ over) =>
  judged(over)
    .findings.filter((f) => f.state === "missing" || f.state === "unknown")
    .map((f) => f.state);

describe("the verdict", () => {
  it("is ready with all there", () => {
    expect(judged({})).toMatchObject({ ready: true, verdict: "ready" });
  });

  it.each([
    ["a program", { tools: [{ name: "pnpm", file: null, needed: true }] }],
    ["Node 24", { node: null }],
    ["a Claude Code new enough", { version: { problem: "too old" } }],
    ["Docker running", { docker: ran({ code: 1, out: "", err: "Cannot connect" }) }],
    [
      "a machine config",
      { config: { at: "/m.json", state: "none" }, projects: null, hub: null, logins: null },
    ],
    ["a model that runs", { machineCheck: ran({ code: 2, err: "machine config: no such model" }) }],
    ["a login", { logins: [{ name: "main", loggedIn: false, line: "claude auth login" }] }],
    ["GitHub's login", { github: { in: false } }],
    ["a hub", { hub: { state: "none" } }],
    ["a hub that answers", { hub: { state: "failed", why: "refused" } }],
    ["a project", { projects: [] }],
    ["a project's checkout", { projects: [project({ reasons: [reason("dirty")] })] }],
    ["a start after a restart", { projects: [project({ restart: ran({ code: 1, out: "not installed" }) })] }],
    ["lingering", { lingers: false }],
    ["a session that works", { trial: { ok: false, said: "no answer" } }],
  ])("isn't ready without %s, and says what mends it", (_what, over) => {
    const { ready, findings } = judged(over);
    expect(ready).toBe(false);
    const missing = findings.filter((f) => f.state === "missing");
    expect(missing).toHaveLength(1);
    expect(missing[0]?.fix).toBeTruthy();
  });

  it.each([
    ["a Docker that hangs", { docker: ran({ code: null, out: "", late: true }) }],
    ["a login that can't be read", { logins: [{ name: "main", loggedIn: null, line: "claude auth login" }] }],
    ["a GitHub that can't be asked", { github: { in: null } }],
    ["a restart that can't be asked", { projects: [project({ restart: ran({ code: null, late: true }) })] }],
    ["a session not tried though asked", { trial: { skipped: "no account is logged in" } }],
  ])("isn't ready on %s, in words of its own", (_what, over) => {
    expect(judged(over).ready).toBe(false);
    expect(states(over)).toEqual(["unknown"]);
  });

  it("stays ready with work off, a trunk behind, and a project of the fleet not here, each named", () => {
    const over = {
      projects: [project({ reasons: [reason("switch", true), reason("behind", true)] })],
      elsewhere: ["lantern"],
    };
    const { ready, findings } = judged(over);
    expect(ready).toBe(true);
    const notes = findings.filter((f) => f.state === "note").map((f) => f.words);
    for (const word of ["its switch", "its behind", "lantern"]) expect(notes.join("\n")).toContain(word);
  });

  it("stays ready when the fleet's other projects can't be told", () => {
    expect(judged({ elsewhere: { untold: "the hub didn't answer" } }).ready).toBe(true);
  });
});

describe("Spotlight", () => {
  const spot = (/** @type {number | null} */ hits, tells = true) => ({
    ...MAC,
    spotlight: { tells, folders: [{ folder: "/Users/quill/git/harbor", add: "/Users/quill/git", hits }] },
  });
  it("is missing a folder it still indexes, with the folder to add by hand", () => {
    const { ready, findings } = judged(spot(12));
    expect(ready).toBe(false);
    expect(findings.find((f) => f.state === "missing")?.fix).toMatch(/Search Privacy.*\/Users\/quill\/git$/);
  });

  it("is fine with none found while it finds others, and only a note where it finds nothing at all", () => {
    expect(states(spot(0))).toEqual([]);
    const over = judged(spot(0, false));
    expect(over.ready).toBe(true);
    expect(over.findings.some((f) => f.about === "Spotlight" && f.state === "note")).toBe(true);
    expect(states(spot(null))).toEqual(["unknown"]);
  });

  it("names the folder the checkouts share, never the home", () => {
    const home = "/Users/quill";
    const both = [`${home}/git/harbor`, `${home}/git/fleet/lantern`];
    expect(both.map((m) => sharedFolder(m, both, home))).toEqual([`${home}/git`, `${home}/git`]);
    expect(sharedFolder(`${home}/harbor`, [`${home}/harbor`], home)).toBe(`${home}/harbor`);
  });
});

it("lingering is read by logind's mark of the user", () => {
  const dir = testTempDir("linger-");
  writeFileSync(join(dir, "quill"), "");
  expect([lingers("quill", dir), lingers("wren", dir)]).toEqual([true, false]);
});

describe("what is read", () => {
  /** @type {string} */ let home;
  /** @type {string} */ let bin;
  /** @type {any} */ let env;
  /** @type {string[]} */ let asked;
  const LOGIN = 'echo "{\\"loggedIn\\": $([ "$CLAUDE_CONFIG_DIR" = "$OUT" ] && echo false || echo true)}"';
  const machine = (/** @type {any} */ config) =>
    writeFileSync(join(home, "machine.json"), JSON.stringify({ repos: [], ...config }));
  /** What the check finds, the projects' REASONS given, every child but the stubs' noted and answered. */
  const read = async (/** @type {any} */ ports = {}, trial = false) => {
    /** @type {typeof run} */
    const noted = async (cmd, args, opts) => {
      asked.push([cmd, ...args].join(" "));
      return cmd === "docker" || cmd === "mdfind" ? run(cmd, args, opts) : ran({ out: "" });
    };
    const found = await gather(
      { env, trial },
      {
        platform: "linux",
        run: noted,
        gh: () => ({ code: 0, out: "", err: "" }),
        hub: async () => ({}),
        reasons: () => [],
        lingers: () => true,
        fleet: () => [],
        ...ports,
      },
    );
    return { found, ...judge(found) };
  };

  beforeEach(() => {
    home = testTempDir("machine-check-");
    bin = join(home, "bin");
    asked = [];
    for (const name of ["git", "gh", "pnpm"]) stub(bin, name, "exit 0");
    stub(bin, "docker", "echo 27.1");
    stub(bin, "claude", `case $1 in --version) echo "9.0.0 (Claude Code)";; auth) ${LOGIN};; esac`);
    env = childEnv({
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      OUT: join(home, "out"),
      RISA_MACHINE_CONFIG: join(home, "machine.json"),
      RISA_HUB_URL: "postgres://fleet:s3cret@hub.test/fleet",
      RISA_CLAUDE_BIN: undefined,
      RISA_CLAUDE_CONFIG: undefined,
    });
    machine({});
  });

  it("waits for a Docker that hangs no longer than its limit", async () => {
    stub(bin, "docker", "exec sleep 60");
    const short = (/** @type {any[]} */ ...[cmd, args, opts]) => run(cmd, args, { ...opts, limitMs: 200 });
    const { found } = await read({ run: short });
    expect(found.docker?.late).toBe(true);
  });

  it("finds a logged-out account, one only a repo entry pins too, each folder once, and GitHub's", async () => {
    const out = join(home, "out");
    machine({
      accounts: [
        { name: "main", dir: "~/.claude" },
        { name: "spare", dir: join(home, "spare") },
      ],
      repos: [
        { path: "/git/harbor", claudeConfigDir: { planner: out, builder: join(home, "spare") } },
        { path: "/git/lantern", claudeConfigDir: out },
      ],
    });
    const { found } = await read({ gh: () => ({ code: 1, out: "", err: "not logged in" }) });
    expect(found.logins?.map((l) => l.loggedIn)).toEqual([true, true, false]);
    expect(found.logins?.at(-1)?.line).toContain(out);
    expect(found.github).toEqual({ in: false });
  });

  it("makes one finding of no machine config, or of a broken one, and reads nothing that hangs on it", async () => {
    env.RISA_MACHINE_CONFIG = join(home, "none.json");
    const none = await read();
    expect(none.findings.filter((f) => f.state === "missing" || f.state === "unknown")).toHaveLength(1);
    expect([none.found.hub, none.found.projects, none.found.logins]).toEqual([null, null, null]);
    writeFileSync(env.RISA_MACHINE_CONFIG, "{");
    expect((await read()).found.config.state).toBe("broken");
  });

  it("never shows the hub's password", async () => {
    const hub = async () => {
      throw new Error(`no answer from ${env.RISA_HUB_URL}`);
    };
    const { found, ready } = await read({ hub });
    expect(ready).toBe(false);
    expect(found.hub).toMatchObject({ state: "failed", why: expect.stringContaining("hub.test") });
    expect(JSON.stringify(found)).not.toContain("s3cret");
  });

  describe("of the projects", () => {
    const main = () => join(home, "harbor");
    const reasons =
      (/** @type {any[]} */ ...given) =>
      () => [{ project: "harbor", main: main(), reasons: given }];
    const statusAsked = () => asked.filter((a) => a.endsWith("autostart status"));
    beforeEach(() => {
      mkdirSync(main());
      const config = {
        ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")),
        name: "harbor",
        risaVersion: "0.4.2",
      };
      writeFileSync(join(main(), "risa.json"), JSON.stringify(config));
      machine({ repos: [{ path: main(), work: false }] });
    });

    it("asks for the login of the folder a project's own config names, only where sessions would open on it", async () => {
      const file = join(main(), "risa.json");
      const config = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ ...config, claude: { configDir: "~/out" } }));
      const loginsOf = async () => (await read()).found.logins?.map((l) => l.loggedIn);
      expect(await loginsOf()).toEqual([true, false]);
      machine({ repos: [{ path: main(), claudeConfigDir: join(home, "spare") }] });
      expect(await loginsOf()).toEqual([true, true]);
      const accounts = ["main", "spare"].map((name) => ({ name, dir: join(home, name) }));
      machine({ accounts, repos: [{ path: main() }] });
      expect(await loginsOf()).toEqual([true, true]);
    });

    it("asks no release that isn't there whether the project starts again", async () => {
      const { found, findings } = await read({ reasons: reasons(reason("release")) });
      expect(statusAsked()).toEqual([]);
      expect(found.projects).toMatchObject([{ release: "0.4.2", restart: null }]);
      const states = findings.filter((f) => f.words.startsWith("harbor: ")).map((f) => f.state);
      expect(states).toEqual(["missing", "unknown"]);
    });

    it("asks it with work off too, with nothing of the caller's own project", async () => {
      env.RISA_CONFIG = "/elsewhere/risa.json";
      /** @type {any} */ let given;
      /** @type {typeof run} */
      const noting = async (cmd, args, opts) => {
        if (args[0] === "autostart") given = opts;
        return ran();
      };
      const { ready } = await read({ run: noting, reasons: reasons(reason("switch", true)) });
      expect(ready).toBe(true);
      expect(given).toMatchObject({ cwd: main() });
      expect(given.env).not.toHaveProperty("RISA_CONFIG");
    });

    it("names the fleet's projects that aren't here, and says when it can't tell", async () => {
      const fleet = () => ["lantern", "harbor", "lantern"];
      expect((await read({ reasons: reasons(), fleet })).found.elsewhere).toEqual(["lantern"]);
      expect((await read({ fleet })).found.elsewhere).toHaveProperty("untold");
    });

    it("opens a real session only with Claude there and logged in, else says why not", async () => {
      /** @type {string[]} */ const tried = [];
      const trial = async (/** @type {string} */ at) => (tried.push(at), /** @type {const} */ ({ ok: true }));
      const ports = { reasons: reasons(reason("switch", true)), trial };
      expect((await read(ports, true)).ready).toBe(true);
      expect(tried).toEqual([main()]);
      env.OUT = "";
      const out = await read(ports, true);
      expect([out.ready, out.found.trial]).toEqual([
        false,
        { skipped: expect.stringContaining("logged in") },
      ]);
      stub(bin, "claude", "exit 127");
      expect((await read(ports, true)).found.trial).toHaveProperty("skipped");
      expect(tried).toHaveLength(1);
    });

    it("asks Spotlight of a Mac alone, and trusts nothing found only beside a folder with something", async () => {
      const spot = async (/** @type {string} */ body) => {
        stub(bin, "mdfind", body);
        return read({ platform: "darwin", reasons: reasons() });
      };
      const some = await spot("case $3 in /Applications) echo 64;; *harbor) echo 9;; *) echo 0;; esac");
      expect(some.found.spotlight).toMatchObject({ tells: true, folders: [{ folder: main(), hits: 9 }] });
      expect(some.ready).toBe(false);
      const none = await spot("echo 0");
      expect([none.found.spotlight?.tells, none.ready]).toEqual([false, true]);
      asked = [];
      await read({ reasons: reasons() });
      expect(asked.some((a) => a.startsWith("mdfind"))).toBe(false);
    });
  });
});
