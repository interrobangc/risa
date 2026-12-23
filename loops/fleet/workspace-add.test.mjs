// `risa workspace add` and the fleet folder's CLAUDE.md (fleet-workspace slice 5): a temp
// home, and fictional local git repos as the URLs, with and without Claude hooks.
import { SESSION_STATE } from "../sessions/facts-paths.ts";
import { renameTranscripts } from "../landing/run-log.ts";
import { runLogIn } from "../shared/run-log-path.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { FLEET_DOC_MARKER, main } from "./workspace.ts";

/** The run log's rename, as landing's front hands it in. */
const renameInRunLog = (loops, moved) => renameTranscripts(runLogIn({}, loops), moved);

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** A git repo at DIR with one commit; NAME: its config's name (null: no config); HOOKS: its settings' hooks. */
function source(
  /** @type {string} */ dir,
  /** @type {{ name?: string | null, hooks?: unknown }} */ { name = null, hooks } = {},
) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), "fictional\n");
  if (name !== null) {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(dir, "risa.json"), `${JSON.stringify({ ...config, name }, null, 2)}\n`);
  }
  if (hooks !== undefined) {
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ hooks, model: "x" }));
  }
  const git = (/** @type {string[]} */ ...args) =>
    expect(
      runGroup("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
        limit: 30,
      }).status,
    ).toBe(0);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return dir;
}

/** A temp home with no machine config yet unless MACHINE is given. */
function home(/** @type {object | undefined} */ machine) {
  const h = realpathSync(testTempDir("workspace-add-"));
  const machineFile = join(h, ".risa", "machine.json");
  if (machine) {
    mkdirSync(join(h, ".risa"));
    writeFileSync(machineFile, `${JSON.stringify(machine, null, 2)}\n`);
  }
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_") && !k.startsWith("CLAUDE")),
    ),
    HOME: h,
    RISA_MACHINE_CONFIG: machineFile,
  };
  const root = join(h, "git", "risa-fleet");
  /** @type {string[]} */
  const lines = [];
  const add = (
    /** @type {string[]} */ args,
    /** @type {{ ask?: ((p: string) => string) | null, env?: Record<string, string | undefined> }} */ o = {},
  ) =>
    main(["add", ...args], {
      env: o.env ?? env,
      out: (s) => lines.push(s),
      err: (s) => lines.push(s),
      ask: o.ask === undefined ? null : o.ask,
      readers: { busy: () => null, stayDown: () => false, dispatcher: () => null },
      sessionState: SESSION_STATE,
      renameInRunLog,
    });
  const machineJson = () => JSON.parse(readFileSync(machineFile, "utf8"));
  const doc = () => readFileSync(join(root, "CLAUDE.md"), "utf8");
  return { h, env, root, machineFile, lines, add, machineJson, doc };
}

const HOOKS = { SessionStart: [{ hooks: [{ type: "command", command: "echo fictional-hook" }] }] };

describe("risa workspace add", () => {
  it("clones into the fleet folder, registers it keeping other keys, and lists each project in the CLAUDE.md", () => {
    const f = home({ repos: [], lanes: 3 });
    const acme = source(join(f.h, "src", "acme.git"), { name: null });
    expect(f.add([acme, "--yes"])).toBe(0);
    const dest = join(f.root, "acme");
    expect(existsSync(join(dest, "README.md"))).toBe(true);
    expect(f.machineJson()).toEqual({ repos: [{ path: dest, work: true }], lanes: 3 });
    expect(f.doc().split("\n")[0]).toBe(FLEET_DOC_MARKER);
    expect(f.doc()).toContain("acme/");
    expect(f.lines.some((l) => l.includes("risa init"))).toBe(true);

    const other = source(join(f.h, "src", "acme-console"), { name: "acme-console" });
    expect(f.add([other, "--yes"])).toBe(0);
    expect(f.doc()).toContain("acme/");
    expect(f.doc()).toContain("acme-console/");
    expect(f.machineJson().repos).toHaveLength(2);
    expect(readdirSync(join(f.h, ".risa", "incoming"))).toEqual([]);
  });

  it("shows the hooks before anything is in the fleet folder, from a holding folder outside it", () => {
    for (const hooks of [HOOKS, undefined]) {
      const f = home({ repos: [] });
      const url = source(join(f.h, "src", "acme"), { name: "acme", hooks });
      /** @type {string[]} */
      let seen = [];
      expect(
        f.add([url], {
          ask: () => {
            seen = [...f.lines];
            expect(existsSync(f.root) ? readdirSync(f.root) : []).toEqual([]);
            const [own] = readdirSync(join(f.h, ".risa", "incoming"));
            expect(existsSync(join(f.h, ".risa", "incoming", String(own), "acme", "README.md"))).toBe(true);
            return "y";
          },
        }),
      ).toBe(0);
      const text = seen.join("\n");
      if (hooks) {
        expect(text).toContain("echo fictional-hook");
        expect(text).not.toMatch(/no Claude hooks/);
      } else expect(text).toContain("no Claude hooks");
      expect(existsSync(join(f.root, "acme", "README.md"))).toBe(true);
    }
  });

  it("leaves no clone and the machine config unchanged on a no, with no terminal, and on --yes in a Claude session", () => {
    const f = home({ repos: [], lanes: 3 });
    const url = source(join(f.h, "src", "acme"), { name: "acme", hooks: HOOKS });
    const before = readFileSync(f.machineFile, "utf8");
    const runs = [
      () => f.add([url], { ask: () => "n" }),
      () => f.add([url], { ask: null }),
      () => f.add([url, "--yes"], { env: { ...f.env, CLAUDECODE: "1" } }),
    ];
    for (const run of runs) {
      expect(run()).toBe(1);
      expect(existsSync(join(f.root, "acme"))).toBe(false);
      expect(readdirSync(join(f.h, ".risa", "incoming"))).toEqual([]);
      expect(readFileSync(f.machineFile, "utf8")).toBe(before);
    }
  });

  it("names the folder by the configured name over the URL's, and by --name over both", () => {
    const f = home({ repos: [] });
    const url = source(join(f.h, "src", "acme.com"), { name: "acme" });
    expect(f.add([url, "--yes"])).toBe(0);
    expect(existsSync(join(f.root, "acme", "risa.json"))).toBe(true);
    expect(f.add([url, "--name", "acme-two", "--yes"])).toBe(0);
    expect(existsSync(join(f.root, "acme-two", "risa.json"))).toBe(true);
    expect(f.machineJson().repos.map((/** @type {any} */ r) => r.path)).toEqual([
      join(f.root, "acme"),
      join(f.root, "acme-two"),
    ]);
  });

  it("refuses a taken folder name and removes the clone; never takes up a leftover holding folder", () => {
    const f = home({ repos: [] });
    const url = source(join(f.h, "src", "acme"), { name: "acme" });
    mkdirSync(join(f.root, "acme"), { recursive: true });
    expect(f.add([url, "--yes"])).toBe(1);
    expect(readdirSync(join(f.root, "acme"))).toEqual([]);
    expect(readdirSync(join(f.h, ".risa", "incoming"))).toEqual([]);
    expect(f.machineJson()).toEqual({ repos: [] });

    const leftover = join(f.h, ".risa", "incoming", "acme");
    mkdirSync(leftover, { recursive: true });
    writeFileSync(join(leftover, "stale"), "x");
    expect(f.add([url, "--name", "acme-b", "--yes"])).toBe(0);
    expect(existsSync(join(f.root, "acme-b", "stale"))).toBe(false);
    expect(existsSync(join(f.root, "acme-b", "README.md"))).toBe(true);
    expect(existsSync(join(leftover, "stale"))).toBe(true);
  });

  it("gives two adds whose URLs end alike their own holding folders: one's removal leaves the other's clone (RISA-2006)", () => {
    const f = home({ repos: [] });
    const first = source(join(f.h, "src", "one", "acme"), { hooks: HOOKS });
    const second = source(join(f.h, "src", "two", "acme"));
    expect(
      f.add([first, "--name", "acme-one"], {
        ask: () => {
          expect(f.add([second, "--name", "acme-two"], { ask: () => "n" })).toBe(1);
          return "y";
        },
      }),
    ).toBe(0);
    expect(existsSync(join(f.root, "acme-one", ".claude", "settings.json"))).toBe(true);
    expect(existsSync(join(f.root, "acme-two"))).toBe(false);
    expect(readdirSync(join(f.h, ".risa", "incoming"))).toEqual([]);
  });

  it("fails a clone that fails with git's message, leaving nothing", () => {
    const f = home({ repos: [] });
    expect(f.add([join(f.h, "src", "no-such"), "--yes"])).toBe(1);
    expect(f.lines.join("\n")).toMatch(/no-such/);
    expect(readdirSync(join(f.h, ".risa", "incoming"))).toEqual([]);
    expect(existsSync(f.root)).toBe(false);
  });

  it("leaves a CLAUDE.md without the marker byte-equal and says so; rewrites one with it", () => {
    const f = home({ repos: [] });
    mkdirSync(f.root, { recursive: true });
    const mine = "# my own notes\n";
    writeFileSync(join(f.root, "CLAUDE.md"), mine);
    expect(f.add([source(join(f.h, "src", "acme")), "--yes"])).toBe(0);
    expect(f.doc()).toBe(mine);
    expect(f.lines.some((l) => l.includes("CLAUDE.md") && l.includes("not Risa's"))).toBe(true);

    writeFileSync(join(f.root, "CLAUDE.md"), `${FLEET_DOC_MARKER}\nstale-text\n`);
    expect(f.add([source(join(f.h, "src", "acme-console")), "--yes"])).toBe(0);
    expect(f.doc()).not.toContain("stale-text");
    expect(f.doc()).toContain("acme/");
    expect(f.doc()).toContain("acme-console/");
  });

  it("makes a missing machine config holding the one entry, which machine.ts check accepts", () => {
    const f = home();
    expect(f.add([source(join(f.h, "src", "acme")), "--yes"])).toBe(0);
    expect(f.machineJson()).toEqual({ repos: [{ path: join(f.root, "acme"), work: true }] });
    const check = runGroup("node", [join(ROOT, "loops", "machine.mjs"), "check"], {
      env: /** @type {NodeJS.ProcessEnv} */ (f.env),
      encoding: "utf8",
      limit: 30,
    });
    expect(check.status, String(check.stderr)).toBe(0);
  });
});
