// What `risa <argument>…` runs (RISA-1939): decide's branches, the backlog run in the launch's
// own process on the config chosen there, and the entry's NUL-ended output.
import { cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { findRoute, recordOf } from "./route.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { decide, foreignDirs } from "./launch.ts";

const ROOT = "/tool";

/** @param {Partial<import("./launch.ts").Inputs> & { args: string[] }} o */
const plan = (o) => decide({ root: ROOT, pin: { kind: "none" }, route: undefined, nodeMajor: 24, ...o });

/** A route of KIND with FIELDS. @param {"front" | "pass"} kind @param {object} [fields] */
const route = (kind, fields = {}) => ({
  ...findRoute("status"),
  kind,
  file: "loops/x.mjs",
  passWord: false,
  config: false,
  ...fields,
});

describe("decide", () => {
  const pinned = { kind: /** @type {const} */ ("run"), root: "/pinned" };

  it("runs the pinned release's command with the arguments, ahead of every other branch", () => {
    expect(plan({ args: ["--root"], pin: { ...pinned, executable: true } })).toEqual([
      "/pinned/bin/risa",
      "--root",
    ]);
  });

  it("fails open to this release when the pinned command isn't executable", () => {
    expect(plan({ args: ["nope"], pin: { ...pinned, executable: false } })).toEqual([
      "node",
      "/tool/loops/commands/cli.ts",
      "nope",
    ]);
  });

  it("prints the root for --root", () => {
    expect(plan({ args: ["--root"] })).toEqual(["printf", "%s\n", ROOT]);
  });

  it("starts the database tool for db migrate with --db, `db` dropped, and not without", () => {
    const db = route("pass");
    expect(plan({ args: ["db", "migrate", "--db", "url"], route: db })).toEqual([
      "node",
      "/tool/loops/store/db-cli.ts",
      "migrate",
      "--db",
      "url",
    ]);
    expect(plan({ args: ["db", "migrate", "--db=url"], route: db })[1]).toBe("/tool/loops/commands/cli.ts");
  });

  it("hands an unknown word to the front door, as typed", () => {
    expect(plan({ args: ["nope", "a b", ""] })).toEqual([
      "node",
      "/tool/loops/commands/cli.ts",
      "nope",
      "a b",
      "",
    ]);
  });

  it("starts a front route's file, the word dropped unless its record passes it", () => {
    const args = ["word", "-x"];
    expect(plan({ args, route: route("front") })).toEqual(["node", "/tool/loops/x.mjs", "-x"]);
    expect(plan({ args, route: route("front", { passWord: true }) })).toEqual([
      "node",
      "/tool/loops/x.mjs",
      "word",
      "-x",
    ]);
    expect(plan({ args, route: route("front", { passWord: true, words: ["--w"] }) })).toEqual([
      "node",
      "/tool/loops/x.mjs",
      "word",
      "--w",
      "-x",
    ]);
  });

  it("starts any other route at the front door on Node 24, no plan on 22", () => {
    const r = route("pass");
    const tail = ["--route", recordOf(r), "word"];
    expect(plan({ args: ["word"], route: r })).toEqual(["node", "/tool/loops/commands/cli.ts", ...tail]);
    expect(plan({ args: ["word"], route: r, nodeMajor: 22 })).toBeNull();
    expect(plan({ args: ["nope"], nodeMajor: 22 })).toBeNull();
  });
});

describe("the backlog's config", () => {
  const bin = fileURLToPath(new URL("../../bin/risa", import.meta.url));

  /** `risa ARGS` in a listed repo holding one item, on an nvm-like Node 24; STARTS: each node process's script. */
  const risa = (/** @type {string[]} */ args, { machineText = "", config = true } = {}) => {
    const main = realpathSync(testTempDir("risa-launch-repo-"));
    const tmp = testTempDir("risa-launch-node-");
    if (config) cpSync(SAMPLE_CONFIG, join(main, "risa.json"));
    mkdirSync(join(main, "work"));
    writeFileSync(
      join(main, "work/backlog.md"),
      "# Backlog\n\n## Items\n\n### SAM-1 · bug · First\n\n- status: triaged\n",
    );
    runGroup("git", ["init", "-q", main]);
    const machine = join(tmp, "machine.json");
    writeFileSync(machine, machineText || JSON.stringify({ repos: [{ path: main }] }));
    const nodeDir = join(tmp, "versions/node/v24.1.0/bin");
    mkdirSync(nodeDir, { recursive: true });
    symlinkSync(process.execPath, join(nodeDir, "node"));
    // Preloaded by every node process, however it is started; a worker thread isn't one.
    const starts = join(tmp, "starts");
    writeFileSync(starts, "");
    writeFileSync(
      join(tmp, "count.cjs"),
      `if (require("node:worker_threads").isMainThread)
  require("node:fs").appendFileSync(${JSON.stringify(starts)}, process.argv[1] + "\\n");\n`,
    );
    const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, ...env } = process.env;
    const r = runGroup(bin, args, {
      cwd: main,
      env: {
        ...env,
        PATH: `${nodeDir}:${process.env.PATH}`,
        NODE_OPTIONS: `--require ${join(tmp, "count.cjs")}`,
        RISA_MACHINE_CONFIG: machine,
      },
      encoding: "utf8",
      limit: 60,
    });
    return {
      code: r.status,
      out: String(r.stdout),
      err: String(r.stderr),
      starts: readFileSync(starts, "utf8").trim().split("\n"),
    };
  };

  it("risa backlog list starts one node process (RISA-4555)", () => {
    const r = risa(["backlog", "list", "--json"]);
    expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" });
    expect(JSON.parse(r.out).map((/** @type {{ id: string }} */ i) => i.id)).toEqual(["SAM-1"]);
    expect(r.starts).toEqual([expect.stringMatching(/launch\.ts$/)]);
  });

  it("one that doesn't load exits 2 and runs nothing", () => {
    expect(risa(["backlog", "list"], { machineText: "{" })).toMatchObject({ code: 2, out: "" });
    const none = risa(["backlog", "list"], { config: false });
    expect(none).toMatchObject({ code: 2, out: "", err: expect.stringContaining("no project config in") });
  });

  it("a printed plan sets the config chosen and drops the found mark", () => {
    const args = ["word", "a b", ""];
    const r = route("front", { config: true });
    expect(plan({ args, route: r, config: "/p/risa.json" })).toEqual([
      "env",
      "-u",
      "RISA_CONFIG_FOUND",
      "RISA_CONFIG=/p/risa.json",
      "node",
      "/tool/loops/x.mjs",
      "a b",
      "",
    ]);
    expect(plan({ args, route: r })).toEqual(["node", "/tool/loops/x.mjs", "a b", ""]);
  });
});

describe("the entry", () => {
  const entry = fileURLToPath(new URL("./launch.ts", import.meta.url));
  const tool = fileURLToPath(new URL("../..", import.meta.url));

  /** @param {string[]} args */
  const run = (args) => {
    const r = runGroup("node", [entry, ...args], { encoding: "utf8", limit: 30 });
    return { code: r.status, out: String(r.stdout), err: String(r.stderr) };
  };

  it("prints an unknown word's plan, each item ended by a NUL, and says nothing", () => {
    expect(run(["nope", "two\nlines"])).toEqual({
      code: 0,
      out: ["node", join(tool, "loops/commands/cli.ts"), "nope", "two\nlines", ""].join("\0"),
      err: "",
    });
  });

  it("takes a leading --no-pin: no pin followed, the flag out of the plan", () => {
    const home = testTempDir("risa-launch-home-");
    const release = join(home, ".risa", "releases", "v0.2.0");
    copyLoops(release, { roots: ["loops/commands/launch.ts", "loops/fleet/pin.ts"], shell: false });
    const project = testTempDir("risa-launch-project-");
    mkdirSync(join(project, ".git"));
    const raw = { ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), risaVersion: "0.1.0" };
    writeFileSync(join(project, "risa.json"), `${JSON.stringify(raw)}\n`);
    const go = (/** @type {string[]} */ args) => {
      const env = { ...process.env, HOME: home };
      for (const k of Object.keys(env)) if (k.startsWith("RISA_")) delete env[k];
      const r = runGroup("node", [join(release, "loops/commands/launch.ts"), ...args], {
        cwd: project,
        env,
        encoding: "utf8",
        limit: 30,
      });
      return { code: r.status, out: String(r.stdout) };
    };
    expect(go(["nope"]).code).toBe(2);
    // A key this release doesn't know leaves the pin followed.
    writeFileSync(join(project, "risa.json"), `${JSON.stringify({ ...raw, ovenColour: "blue" })}\n`);
    expect(go(["nope"]).code).toBe(2);
    expect(go(["--no-pin", "nope"])).toEqual({
      code: 0,
      out: ["node", join(release, "loops/commands/cli.ts"), "nope", ""].join("\0"),
    });
  });

  it("with --exec runs the plan itself: the front door in its process, any other exec'd (RISA-4449)", () => {
    const refused = run(["--exec", "nope"]);
    expect({ code: refused.code, out: refused.out }).toEqual({ code: 1, out: "" });
    expect(refused.err).toContain("unknown command 'nope'");
    expect(run(["--exec", "--root"])).toEqual({ code: 0, out: `${tool.replace(/\/$/, "")}\n`, err: "" });
  });

  it("with --exec hands the plan SIGPIPE at its default, not Node's ignored one", () => {
    // The reader is gone before the plan (printf) writes: it dies of SIGPIPE (141).
    const r = runGroup(
      "bash",
      ["-c", 'node "$1" --exec --root | (exit 0); echo "${PIPESTATUS[0]}"', "x", entry],
      {
        encoding: "utf8",
        limit: 30,
      },
    );
    expect(String(r.stdout).trim()).toBe("141");
  });

  it("looks up help for no arguments and passes none on", () => {
    const help = /** @type {import("./routes.ts").Route} */ (findRoute("help"));
    expect(run([]).out.split("\0").slice(2)).toEqual(["--route", recordOf(help), ""]);
  });
});

// A launching shell's folders from another project (RISA-4213): a caretook orchestrator
// started with tribble's RISA_LANDING_DIR read tribble's landing journals. A followed pin
// runs without each one, as without a foreign RISA_SESSIONS_DIR (RISA-3909).
describe("foreignDirs", () => {
  const projects = new Set(["/f/alpha", "/f/bravo"]);
  const hasConfig = (/** @type {string} */ o) => projects.has(o);
  const cwd = "/f/alpha/.loops/prd-x";

  it("names every RISA_*_DIR in another project's .loops, sorted", () => {
    const env = {
      RISA_LANDING_DIR: "/f/bravo/.loops/.landing",
      RISA_SESSIONS_DIR: "/f/bravo/.loops/.sessions",
      RISA_ASKS_DIR: "/f/bravo/.loops/.asks",
    };
    expect(foreignDirs(env, cwd, hasConfig)).toEqual([
      "RISA_ASKS_DIR",
      "RISA_LANDING_DIR",
      "RISA_SESSIONS_DIR",
    ]);
  });

  it("keeps this project's own, a pin, a deeper folder and a variable not a folder", () => {
    const env = {
      RISA_LANDING_DIR: "/f/alpha/.loops/.landing",
      RISA_ASKS_DIR: "/tmp/t1/.loops/.asks",
      RISA_WATCH_DIR: "/f/bravo/.loops/.watch/sub",
      RISA_LANDING: "/f/bravo/.loops/.landing",
    };
    expect(foreignDirs(env, cwd, hasConfig)).toEqual([]);
  });
});
