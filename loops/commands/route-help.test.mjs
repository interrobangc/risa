// A directly-run command's help goes to the front door (ddd-command-router-1-5 slice 3):
// the route lookup (route.ts's lookup) gives a front entry whose help comes from the help
// text, on a line asking for help (helpAsked), a pass record, so bin/risa hands the line to
// the front door; there the help gate runs before the refusal of a front entry and before
// the config loads, so `risa <command> --help` and `risa --help` answer in a repo whose
// config doesn't load. No entry in today's table is front with help from the text, so the
// lookup is driven with a test table.
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { helpAsked, lookup, recordOf } from "./route.ts";
import { routes } from "./routes.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { NAME_ORDER, commandUsage } from "./usage.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** A route entry with the base facts; FACTS over them. */
const entry = (/** @type {Partial<import("./routes.ts").Route>} */ facts) =>
  /** @type {import("./routes.ts").Route} */ ({
    name: "x",
    spellings: [],
    context: "commands",
    kind: "front",
    file: "loops/x.mjs",
    runner: "node",
    defaults: [],
    passWord: false,
    words: [],
    main: "",
    help: "lines",
    gone: false,
    notices: false,
    config: false,
    ...facts,
  });

const TABLE = [
  entry({ name: "lined", spellings: ["ln"] }),
  entry({ name: "own", help: "self" }),
  entry({ name: "passed", kind: "pass" }),
];

describe("the lookup", () => {
  it("gives a front entry with help from the text a pass record on a line asking for help", () => {
    for (const rest of [
      ["--help"],
      ["-h"],
      ["start", "--help"],
      ["start", "-h"],
      ["--name", "a", "--help"],
      ["--question", "--help"],
    ]) {
      const r = lookup("lined", rest, TABLE);
      expect(r?.kind, rest.join(" ")).toBe("pass");
      expect({ ...r, kind: "front" }).toEqual(TABLE[0]);
    }
    expect(lookup("ln", ["--help"], TABLE)?.kind).toBe("pass");
  });

  it("gives the front record unchanged with no help asked, after a --, or to a command with its own help", () => {
    for (const [word, rest] of [
      ["lined", []],
      ["lined", ["start", "--name", "a"]],
      ["lined", ["--", "--help"]],
      ["lined", ["run", "--", "cmd", "-h"]],
      ["own", ["--help"]],
      ["own", ["-h"]],
    ]) {
      const r = lookup(word, rest, TABLE);
      expect(r, `${word} ${rest.join(" ")}`).toBe(TABLE.find((t) => t.name === word));
    }
  });

  it("leaves every other kind's record as it is, and an unknown word unknown", () => {
    expect(lookup("passed", ["--help"], TABLE)).toBe(TABLE[2]);
    expect(lookup("nope", ["--help"], TABLE)).toBeUndefined();
  });

  it("asks one predicate, helpAsked, which the front door's gate imports too", () => {
    expect(helpAsked(TABLE[0], ["a", "-h"])).toBe(true);
    expect(helpAsked(TABLE[1], ["--help"])).toBe(false);
    const cli = readFileSync(join(ROOT, "loops/commands/cli.ts"), "utf8");
    expect(cli).toMatch(/\{[^}]*\bhelpAsked\b[^}]*\} = await import\("\.\/commands\/route\.ts"\)/);
    expect(cli).not.toMatch(/["']--help["']/);
  });
});

describe("help through bin/risa when the config doesn't load", () => {
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));

  /** A temp git repo with bin/risa and the loops/ files the front door reaches; CONFIG its risa.json (null: none). */
  function fixture(/** @type {string | null} */ config) {
    const root = realpathSync(testTempDir("route-help-"));
    const repo = join(root, "repo");
    mkdirSync(join(repo, "bin"), { recursive: true });
    expect(runGroup("git", ["init", "-q", "-b", sample.branches.trunk, repo], { limit: 60 }).status).toBe(0);
    copyLoops(repo, {
      roots: ["loops/commands/cli.ts", "loops/commands/launch.ts"],
      extra: ["shared/lib.sh"],
    });
    copyFileSync(join(ROOT, "bin/risa"), join(repo, "bin/risa"));
    if (config !== null) writeFileSync(join(repo, "risa.json"), config);
    const home = join(root, "home");
    mkdirSync(home);
    const machine = join(root, "machine.json");
    writeFileSync(machine, "{ not json");
    return { repo, home, machine };
  }

  /** `bin/risa ARGS` in F's repo, MACHINE the machine config ("" for none). */
  function risa(
    /** @type {ReturnType<typeof fixture>} */ f,
    /** @type {string} */ machine,
    /** @type {string[]} */ args,
  ) {
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([k]) => !k.startsWith("RISA_") && !["TRUNK", "CDPATH"].includes(k),
        ),
      ),
      HOME: f.home,
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
      NVM_DIR: join(f.home, "nvm"),
      RISA_MACHINE_CONFIG: machine,
      RISA_NO_PIN: "1",
    };
    return runGroup(join(f.repo, "bin/risa"), args, { cwd: f.repo, env, encoding: "utf8", limit: 30 });
  }

  it("prints `risa land --help` and `risa --help` with exit 0 and no config key name", () => {
    const refused = JSON.stringify({ ...sample, backlog: { ...sample.backlog, idPrefix: 7 } });
    const cases = [
      { what: "a refused risa.json", f: fixture(refused), bad: false },
      { what: "a machine config that isn't JSON", f: fixture(JSON.stringify(sample)), bad: true },
      { what: "no risa.json", f: fixture(null), bad: false },
    ];
    // The names that are words of the text too (prd, backlog, trunk) aside.
    const keys = NAME_ORDER.filter((k) => !["prd", "backlog", "trunk"].includes(k));
    const problems = [];
    for (const c of cases)
      for (const args of [["land", "--help"], ["land", "x", "-h"], ["--help"], []]) {
        const r = risa(c.f, c.bad ? c.f.machine : "", args);
        const what = `${c.what}: risa ${args.join(" ")}`;
        if (r.status !== 0) problems.push(`${what}: exit ${r.status}: ${r.stderr}`);
        else if (!r.stdout.trim()) problems.push(`${what}: no output`);
        else for (const k of keys) if (r.stdout.includes(k)) problems.push(`${what}: prints ${k}`);
      }
    expect(problems).toEqual([]);
  });

  it("prints a command's lines with the configured names when the config loads", () => {
    const f = fixture(JSON.stringify(sample));
    const r = risa(f, "", ["land", "x", "--help"]);
    expect(r.status).toBe(0);
    const names = {
      prd: sample.tool.prd,
      backlog: sample.tool.backlog,
      idPrefix: `${sample.backlog.idPrefix}-`,
      prdPrefix: sample.branches.prefixes.prd,
      slicePrefix: sample.branches.prefixes.slice,
      planPrefix: sample.branches.prefixes.plan,
      hotfixPrefix: sample.branches.prefixes.hotfix,
      trunk: sample.branches.trunk,
    };
    expect(r.stdout).toBe(commandUsage(names, "land"));
  });

  it("refuses, never starts, a front entry handed to the front door as a pass record without help", () => {
    const f = fixture(JSON.stringify(sample));
    const front = /** @type {import("./routes.ts").Route} */ (routes.find((r) => r.kind === "front"));
    const record = recordOf({ ...front, kind: "pass" });
    const r = runGroup(
      process.execPath,
      [join(f.repo, "loops/commands/cli.ts"), "--route", record, front.name, "alpha"],
      {
        cwd: f.repo,
        env: { ...process.env, RISA_NO_PIN: "1", HOME: f.home, RISA_MACHINE_CONFIG: "" },
        encoding: "utf8",
        limit: 30,
      },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("runs through bin/risa");
  });
});
