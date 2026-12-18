// The route table and its lookup (RISA-1902): the table held to this checkout's
// bin/risa and loops/commands/launch.ts, read as text (every case label has
// an entry, and the exceptions bin/risa and the launch decide are named and are their only
// command words), the lookup's pure part, the record as bash's `read` splits it, and the
// lookup run as a command; the ts entries held to the map of their functions
// (loops/commands/commands.ts), and `help`, the first, run end to end.
//
// Each started command pays launch.ts and cli.ts, ~5 s at a load of 13: so each describe
// that starts them builds its fixture once, in a beforeAll (whose limit is the hooks'), and
// each case starts one or two commands, never a fixture of its own (RISA-4362).
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { commands } from "./commands.ts";
import { loadMap } from "../context-map.ts";
import { RECORD_FIELDS, findRoute, nearest, parseRecord, recordOf, setDefaults } from "./route.ts";
import { skepticDir } from "../asks/card-section.ts";
import { routes } from "./routes.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { NAME_ORDER, usage as usageText } from "./usage.ts";
import { toolChildEnv } from "../test-support/test-env.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
/** S seconds for a started command, scaled for the load as the tests' own limits are (RISA-3887). */
const secs = (/** @type {number} */ s) => Math.ceil(scaledWait(s * 1000) / 1000);
const BIN = readFileSync(join(ROOT, "bin/risa"), "utf8");
const LAUNCH = readFileSync(join(ROOT, "loops/commands/launch.ts"), "utf8");

/**
 * bin/risa's lines that are not routes of the table: a word with no arguments for one
 * that stays ahead of the pin or the lookup, and a word with the arguments that take
 * it for a line that depends on more than the command word.
 */
const EXCEPTIONS = [
  { word: "install", args: "", why: "goes ahead of the pin check" },
  { word: "--root", args: "", why: "prints the folder the pin resolved" },
  { word: "db", args: "migrate --db <url>", why: "a project CI's test hub database, no machine config" },
];

/**
 * bin/risa's chain and the launch's (loops/commands/launch.ts): each `${1:-} == <word>`
 * (bin/risa's `${pre[0]:-}`, its arguments past a leading --no-pin) and
 * `args[0] === "<word>"` test, and whether its line reads more arguments.
 */
function chainWords() {
  const out = [];
  for (const line of BIN.split("\n"))
    for (const m of line.matchAll(/\$\{(?:1|pre\[0\]):-\} == ([^\s\]]+)/g))
      out.push({ word: m[1], args: /\$\{(?:[2-9*@]|pre\[[1-9*@]\])|\$[*@2-9]/.test(line) });
  for (const line of LAUNCH.split("\n"))
    for (const m of line.matchAll(/args\[0\] === "([^"]+)"/g))
      out.push({ word: m[1], args: /args\[[1-9]\]|args\.slice\(/.test(line) });
  return out;
}

/** The usage text's entry words (loops/commands/usage.ts), by cmd_usage's rule: an indent of 2 to 4, the first word. */
function usageWords() {
  const names = /** @type {import("./usage.ts").Names} */ (Object.fromEntries(NAME_ORDER.map((k) => [k, k])));
  const words = new Set();
  for (const line of usageText(names).split("\n")) {
    const ind = /^ */.exec(line)?.[0].length ?? 0;
    if (ind >= 2 && ind <= 4 && line.length > ind) words.add(line.slice(ind).split(" ")[0]);
  }
  return words;
}

describe("the route table", () => {
  it("covers bin/risa's chain, and names its exceptions", () => {
    const problems = [];
    const chain = chainWords();
    expect(chain.map((c) => c.word)).toContain("install");
    for (const { word, args } of chain) {
      const exception = EXCEPTIONS.find((e) => e.word === word && !e.args === !args);
      if (exception) continue;
      if (args)
        problems.push(
          `routes: bin/risa's "${word}" line reads more than the command word (add it to EXCEPTIONS in loops/commands/routes.test.mjs)`,
        );
      else if (!findRoute(word))
        problems.push(
          `routes: no entry for bin/risa's "${word}" (add it to loops/commands/routes.ts, kind front)`,
        );
      else if (findRoute(word)?.kind !== "front")
        problems.push(
          `routes: bin/risa starts "${word}" itself (make its entry in loops/commands/routes.ts kind front)`,
        );
    }
    for (const e of EXCEPTIONS)
      if (!chain.some((c) => c.word === e.word && !c.args === !e.args))
        problems.push(
          `routes: exception "${e.word} ${e.args}" is gone from bin/risa (drop it from EXCEPTIONS)`,
        );
    for (const r of routes) {
      if (r.kind === "ts" && !commands.has(r.name))
        problems.push(
          `routes: ${r.name} is ts but loops/commands/commands.ts has no function for it (add it to the map)`,
        );
      if (r.kind === "ts" && !r.file.endsWith(".ts"))
        problems.push(`routes: ${r.name} is ts but its file ${r.file} isn't a .ts module (name the module)`);
    }
    for (const name of commands.keys())
      if (findRoute(name)?.kind !== "ts" || findRoute(name)?.name !== name)
        problems.push(
          `routes: loops/commands/commands.ts maps ${name} but the table has no ts entry by that name (make its entry kind ts, or drop it from the map)`,
        );
    expect(problems).toEqual([]);
  });

  it("holds each word once, existing files, defined contexts and help lines", () => {
    const problems = [];
    const seen = new Set();
    const contexts = new Set(loadMap(ROOT).contexts.map((c) => c.name));
    const usage = usageWords();
    for (const r of routes) {
      for (const w of [r.name, ...r.spellings]) {
        if (seen.has(w)) problems.push(`routes: "${w}" appears twice (keep one in loops/commands/routes.ts)`);
        seen.add(w);
      }
      if (!existsSync(join(ROOT, r.file)))
        problems.push(
          `routes: ${r.name}'s file ${r.file} doesn't exist (fix its file in loops/commands/routes.ts)`,
        );
      if (!contexts.has(r.context))
        problems.push(
          `routes: ${r.name}'s context "${r.context}" isn't in docs/context-map.json (name a context it defines)`,
        );
      if (r.help === "lines" && !usage.has(r.name))
        problems.push(
          `routes: ${r.name} prints help lines but the usage text has none (add its line, or make its help "self")`,
        );
    }
    expect(problems).toEqual([]);
  });
});

describe("the lookup", () => {
  it("finds an entry by name and by spelling", () => {
    expect(findRoute("status")?.name).toBe("status");
    expect(findRoute("ls")?.name).toBe("status");
    expect(findRoute("--help")?.name).toBe("help");
    expect(findRoute("nosuch")).toBeUndefined();
  });

  it("names the nearest command, and none past the set distance", () => {
    expect(nearest("dco")).toBe("doc");
    expect(nearest("stauts")).toBe("status");
    expect(nearest("messags")).toBe("message");
    expect(nearest("zzzzzzzz")).toBeUndefined();
  });

  it("gives back every entry's fields from its record", () => {
    for (const r of routes) expect(parseRecord(recordOf(r))).toEqual(r);
  });

  it("refuses a value holding a separator or a newline", () => {
    for (const bad of ["a,b", "a\x1fb", "a\nb"])
      expect(() => recordOf({ ...routes[0], words: [bad] })).toThrow(/separator or newline/);
  });

  it("writes a record bash's read splits into the entry's fields", () => {
    const names = RECORD_FIELDS.join(" ");
    const script = `while IFS=$'\\x1f' read -r ${names}; do printf '%s\\n' ${RECORD_FIELDS.map((f) => `"$${f}"`).join(" ")}; done`;
    const r = runGroup("bash", ["--norc", "--noprofile", "-c", script], {
      input: routes.map((x) => `${recordOf(x)}\n`).join(""),
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    const flag = (/** @type {boolean} */ b) => (b ? "1" : "");
    const want = routes.flatMap((x) => [
      x.name,
      x.spellings.join(","),
      x.kind,
      x.context,
      x.file,
      x.runner,
      x.defaults.map((d) => `${d.name}=${d.dir}`).join(","),
      flag(x.passWord),
      x.words.join(","),
      x.main,
      x.help,
      flag(x.gone),
      flag(x.notices),
      flag(x.config),
    ]);
    expect(String(r.stdout).split("\n").slice(0, -1)).toEqual(want);
  });

  it("starts a skeptic-reading command in skepticDir's folder, with and without RISA_SKEPTIC_DIR (RISA-3117)", () => {
    const main = "/x/main";
    const readers = routes.filter((r) => r.defaults.some((d) => d.name === "RISA_SKEPTIC_DIR"));
    expect(readers.map((r) => r.name)).toEqual(expect.arrayContaining(["prompt", "fleet"]));
    for (const given of [{}, { RISA_SKEPTIC_DIR: "/y/sk" }]) {
      for (const r of readers) {
        /** @type {Record<string, string | undefined>} */
        const env = { ...given };
        setDefaults(parseRecord(recordOf(r)).defaults, env, join(main, ".loops"));
        expect(env.RISA_SKEPTIC_DIR).toBe(skepticDir(main, given));
      }
    }
  });

  it("landing/land.sh's skeptic folder is skepticDir's (RISA-3128)", () => {
    // land.sh reads it from land-start.ts's first line (RISA-3465), which imports skepticDir.
    const land = readFileSync(join(ROOT, "loops/landing/land.sh"), "utf8");
    expect(land).toMatch(/node "\$land_here\/land-start\.ts"/);
    expect(land).toMatch(/IFS= read -r skeptic_dir;/);
    const start = readFileSync(join(ROOT, "loops/landing/land-start.ts"), "utf8");
    expect(start).toMatch(/import \{ skepticDir \} from "\.\.\/asks\/card-section\.ts"/);
    const main = "/x/main";
    const log = join(testTempDir("routes-skeptic-"), "run-log.jsonl");
    for (const given of [{}, { RISA_SKEPTIC_DIR: "/y/sk" }]) {
      const r = runGroup(
        process.execPath,
        [
          join(ROOT, "loops/landing/land-start.ts"),
          "--main",
          main,
          "--branch",
          "plan/x",
          "--log",
          log,
          "--resume",
        ],
        { encoding: "utf8", env: toolChildEnv({ PATH: process.env.PATH, ...given }) },
      );
      expect(r.status, String(r.stderr)).toBe(0);
      expect(String(r.stdout).split("\n")[0]).toBe(skepticDir(main, given));
    }
  });

  it("only card-section.ts spells the skeptic folder's rule (RISA-3128)", () => {
    const ls = runGroup("git", ["-C", ROOT, "ls-files", "loops", "bin", "ci"], { encoding: "utf8" });
    const files = String(ls.stdout)
      .split("\n")
      .filter(
        (f) => /\.(m?js|ts|sh)$|^bin\//.test(f) && !/test/.test(f) && f !== "loops/asks/card-section.ts",
      );
    const found = files.filter((f) =>
      readFileSync(join(ROOT, f), "utf8")
        .split("\n")
        .some((l) => !/^\s*(\/\/|\*|#)/.test(l) && SKEPTIC_SPELLED.test(l)),
    );
    expect(found).toEqual([]);
  });
});

// The rule's spelling (RISA-3128): a `.skeptic` folder name closed by a quote, a backtick or a
// brace, outside comments and tests. A property read (`opts.skeptic`, `${opts.skeptic}`) is no
// folder name: the dot follows an identifier, `)` or `]`, so it never matches (RISA-3727); nor
// does an optional one (`${opts?.skeptic}`), the `?.` read like `.` (RISA-3737).
const SKEPTIC_SPELLED = /(?<![\w$)\]]\??)\.skeptic["'`}]/;

describe("the skeptic folder spelling rule (RISA-3727)", () => {
  it("still fails the folder name the rule forbids", () => {
    for (const l of [
      'const dir = join(main, ".loops", ".skeptic");',
      "const dir = `${main}/.loops/.skeptic`;",
      'dir="${RISA_SKEPTIC_DIR:-$main/.loops/.skeptic}"',
      "const f = '.skeptic';",
    ])
      expect(SKEPTIC_SPELLED.test(l), l).toBe(true);
  });

  it("passes a plain option read in a message", () => {
    for (const l of [
      "msg = `skeptic: ${opts.skeptic}`;",
      "const s = `${args[0].skeptic}`;",
      "const t = `${pick().skeptic}`;",
      'const u = o.skeptic + "x";',
      "msg = `skeptic: ${opts?.skeptic}`;",
      "const v = `${args[0]?.skeptic}`;",
    ])
      expect(SKEPTIC_SPELLED.test(l), l).toBe(false);
  });
});

describe("the lookup run as a command", () => {
  const run = (/** @type {string[]} */ ...args) =>
    runGroup(process.execPath, [join(ROOT, "loops/commands/route.ts"), ...args], {
      encoding: "utf8",
      limit: secs(30),
    });

  it("prints a known word's record on one line", () => {
    const r = run("doc");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${recordOf(/** @type {any} */ (findRoute("doc")))}\n`);
  });

  it("names the nearest command for an unknown word, exit 3", () => {
    const r = run("dco");
    expect(r.status).toBe(3);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("risa: unknown command 'dco' (nearest: doc); risa help lists them\n");
  });

  it("is a usage error with no word, exit 2", () => {
    expect(run().status).toBe(2);
  });
});

describe("help, the first ts command", () => {
  const trunk = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).branches.trunk;

  /** A temp git repo with the sample config, bin/risa and the loops/ files the front door reaches; its lib.sh records each source. */
  function fixture() {
    const root = realpathSync(tempDir("routes-help-"));
    roots.push(root);
    const repo = join(root, "repo");
    mkdirSync(join(repo, "bin"), { recursive: true });
    expect(runGroup("git", ["init", "-q", "-b", trunk, repo], { limit: secs(60) }).status).toBe(0);
    copyLoops(repo, {
      roots: ["loops/commands/cli.ts", "loops/commands/launch.ts"],
      extra: ["shared/lib.sh"],
    });
    copyFileSync(join(ROOT, "bin/risa"), join(repo, "bin/risa"));
    copyFileSync(SAMPLE_CONFIG, join(repo, "risa.json"));
    const sourced = join(root, "sourced");
    const lib = join(repo, "loops/shared/lib.sh");
    writeFileSync(lib, `${readFileSync(lib, "utf8")}\necho "lib $$" >>${JSON.stringify(sourced)}\n`);
    const home = join(root, "home");
    mkdirSync(home);
    return { repo, home, sourced };
  }
  /** @type {string[]} */
  const roots = [];
  /** @type {ReturnType<typeof fixture>} */
  let f;
  beforeAll(() => {
    f = fixture();
  });
  afterAll(() => roots.forEach((r) => removeTemp(r)));

  it("lists every route through bin/risa and loops/commands/cli.ts by path, exit 0, sourcing no shell library", async () => {
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([k]) => !k.startsWith("RISA_") && !["TRUNK", "CDPATH"].includes(k),
        ),
      ),
      HOME: f.home,
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
      NVM_DIR: join(f.home, "nvm"),
      RISA_MACHINE_CONFIG: "",
      RISA_NO_PIN: "1",
    };
    const problems = [];
    const names = routes.map((r) => r.name);
    const doors = [
      { via: "bin/risa", start: [join(f.repo, "bin/risa")] },
      { via: "cli.ts", start: [process.execPath, join(f.repo, "loops/commands/cli.ts")] },
    ];
    // All eight at once: each only reads the repo, and one after another they took the
    // case's whole time on a busy machine (RISA-3887).
    const ran = await Promise.all(
      doors.flatMap(({ via, start }) =>
        [[], ["help"], ["-h"], ["--help"]].map(async (args) => {
          const child = spawnGroup(start[0], [...start.slice(1), ...args], {
            cwd: f.repo,
            env,
            stdio: ["ignore", "pipe", "pipe"],
            limit: secs(30),
          });
          const out = { what: `${via} ${args.join(" ")}`.trim(), stdout: "", stderr: "" };
          child.stdout?.setEncoding("utf8").on("data", (d) => (out.stdout += d));
          child.stderr?.setEncoding("utf8").on("data", (d) => (out.stderr += d));
          const [status, signal] = await once(child, "close");
          return { ...out, status, signal };
        }),
      ),
    );
    for (const { what, status, signal, stdout, stderr } of ran) {
      if (status !== 0) problems.push(`${what}: exit ${status ?? signal}: ${stderr}`);
      // The command list: each indented line's first word.
      const listed = new Set(
        stdout
          .split("\n")
          .filter((l) => /^ {4}\S/.test(l))
          .map((l) => l.trim().split(" ")[0]),
      );
      const missing = names.filter((n) => !listed.has(n));
      if (missing.length) problems.push(`${what}: no line for ${missing.join(", ")}`);
    }
    expect(problems).toEqual([]);
    expect(existsSync(f.sourced) ? readFileSync(f.sourced, "utf8") : "").toBe("");
  });
});

describe("bin/risa's start (RISA-2585)", () => {
  /** The help fixture with stubs for a pass and a front command, and a `node` on PATH that logs each start. */
  function startFixture() {
    const root = realpathSync(tempDir("routes-start-"));
    roots.push(root);
    const repo = join(root, "repo");
    mkdirSync(join(repo, "bin"), { recursive: true });
    expect(runGroup("git", ["init", "-q", "-b", trunk, repo], { limit: secs(60) }).status).toBe(0);
    copyLoops(repo, {
      roots: ["loops/commands/cli.ts", "loops/commands/launch.ts"],
      extra: ["shared/lib.sh"],
    });
    copyFileSync(join(ROOT, "bin/risa"), join(repo, "bin/risa"));
    copyFileSync(SAMPLE_CONFIG, join(repo, "risa.json"));
    const stub = (/** @type {string} */ rel) =>
      writeFileSync(
        join(repo, rel),
        `process.stdout.write(JSON.stringify([${JSON.stringify(rel)}, ...process.argv.slice(2)]) + "\\n");\n`,
      );
    stub("loops/asks/message.ts");
    stub("loops/asks/report.ts");
    const bin = join(root, "stubs");
    mkdirSync(bin);
    const log = join(root, "node.log");
    writeFileSync(
      join(bin, "node"),
      `#!/usr/bin/env bash\nprintf '%s\\n' "\${1##*/}" >>${JSON.stringify(log)}\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    );
    chmodSync(join(bin, "node"), 0o755);
    const home = join(root, "home");
    mkdirSync(home);
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([k]) => !k.startsWith("RISA_") && !k.startsWith("NODE_") && !["TRUNK", "CDPATH"].includes(k),
        ),
      ),
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      NVM_DIR: join(home, "nvm"),
      RISA_MACHINE_CONFIG: "",
      RISA_NO_PIN: "1",
    };
    /** `risa ARGS` in the repo: its exit, stdout, and the node starts the stub logged (script names, `-v`). */
    const risa = (/** @type {string[]} */ ...args) => {
      rmSync(log, { force: true });
      const r = runGroup(join(repo, "bin/risa"), args, { cwd: repo, env, encoding: "utf8", limit: secs(30) });
      const starts = existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(0, -1) : [];
      return { status: r.status, stdout: String(r.stdout), stderr: String(r.stderr), starts };
    };
    return { repo, env, risa };
  }
  const trunk = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).branches.trunk;
  /** @type {string[]} */
  const roots = [];
  /** @type {ReturnType<typeof startFixture>} */
  let f;
  beforeAll(() => {
    f = startFixture();
  });
  afterAll(() => roots.forEach((r) => removeTemp(r)));

  it("routes a pass to its file with its arguments, in no more node starts than the change allows", () => {
    const pass = f.risa("message", "--sent", "x");
    expect(pass.stderr).toBe("");
    expect(JSON.parse(pass.stdout)).toEqual([
      "loops/asks/message.ts",
      "message",
      "--sent",
      "x",
      "--main",
      f.repo,
    ]);
    // The lookup (pin and route in one), the front door, the command. The stub isn't Node
    // itself, so the front door asks it its version once (commands/here.ts nodeDir); a real node
    // on PATH is known without. Before: the pin, the lookup and the front door's
    // `node -v` too.
    expect(pass.starts).toEqual(["launch.ts", "cli.ts", "-v", "message.ts"]);
  });

  it("routes a front command, and --help, in no more node starts than the change allows", () => {
    const front = f.risa("report", "a", "b");
    expect(JSON.parse(front.stdout)).toEqual(["loops/asks/report.ts", "a", "b"]);
    expect(front.starts).toEqual(["launch.ts", "report.ts"]);
    const help = f.risa("--help");
    expect(help.status).toBe(0);
    expect(help.starts).toEqual(["launch.ts", "cli.ts"]);
  });

  it("passes an argument holding a space and a newline to the command intact (RISA-1939)", () => {
    const r = f.risa("report", "a b\nc", "");
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual(["loops/asks/report.ts", "a b\nc", ""]);
  });

  it("fails open on a broken pin check, saying so in one line", () => {
    // The shared fixture: the pin and the env come back for any case after this one.
    const pin = join(f.repo, "loops/landing/pin.ts");
    const kept = readFileSync(pin, "utf8");
    writeFileSync(pin, 'throw new Error("the pin broke");\n');
    delete f.env.RISA_NO_PIN;
    try {
      const r = f.risa("report", "a");
      expect(JSON.parse(r.stdout)).toEqual(["loops/asks/report.ts", "a"]);
      expect(r.stderr).toBe("risa: the pin check failed (the pin broke): running this release\n");
    } finally {
      writeFileSync(pin, kept);
      f.env.RISA_NO_PIN = "1";
    }
  });
});

describe("orchestrator start (RISA-2214)", () => {
  const trunk = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).branches.trunk;
  const plans = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).paths.plans;

  /** A temp repo on the sample config with bin/risa, the front door, the digest and a fictional plan for `gizmo`. */
  function fixture() {
    const root = realpathSync(tempDir("routes-orchestrator-"));
    roots.push(root);
    const repo = join(root, "repo");
    mkdirSync(join(repo, "bin"), { recursive: true });
    mkdirSync(join(repo, plans), { recursive: true });
    copyLoops(repo, {
      roots: ["loops/commands/cli.ts", "loops/commands/launch.ts", "loops/dispatch/start-digest.ts"],
      extra: ["shared/lib.sh"],
    });
    copyFileSync(join(ROOT, "bin/risa"), join(repo, "bin/risa"));
    copyFileSync(SAMPLE_CONFIG, join(repo, "risa.json"));
    writeFileSync(
      join(repo, plans, "gizmo-plan.md"),
      [
        "# gizmo: plan",
        "",
        "## Status",
        "",
        "**Now:** wave 1.",
        "",
        "| Slice | Wave | State |",
        "| ----- | ---- | ----- |",
        "| 1 | 1 | to do |",
        "",
        "## How to run this plan",
        "",
        "One wave.",
        "",
        "## Slice 1: Sprocket",
        "",
        "Stack: no · Reads: none · Tests: unit",
        "",
      ].join("\n"),
    );
    const git = (/** @type {string[]} */ ...a) =>
      expect(runGroup("git", ["-C", repo, ...a], { limit: secs(60) }).status).toBe(0);
    git("init", "-q", "-b", trunk);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init", "--no-verify");
    const home = join(root, "home");
    mkdirSync(home);
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([k]) => !k.startsWith("RISA_") && !["TRUNK", "CDPATH"].includes(k),
        ),
      ),
      HOME: home,
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
      NVM_DIR: join(home, "nvm"),
      RISA_MACHINE_CONFIG: "",
      RISA_NO_PIN: "1",
      RISA_JOBS_DIR: join(root, "jobs"),
    };
    const risa = (/** @type {string[]} */ ...args) =>
      runGroup(join(repo, "bin/risa"), args, { cwd: repo, env, encoding: "utf8", limit: secs(40) });
    return { risa };
  }
  /** @type {string[]} */
  const roots = [];
  /** @type {ReturnType<typeof fixture>} */
  let f;
  beforeAll(() => {
    f = fixture();
  });
  afterAll(() => roots.forEach((r) => removeTemp(r)));

  it("routes to arms.ts in the dispatch context", () => {
    expect(findRoute("orchestrator")).toMatchObject({
      kind: "ts",
      context: "dispatch",
      file: "loops/commands/arms.ts",
    });
  });

  // Three node starts over large graphs (launch.ts, cli.ts, then arms.ts's start-digest.ts):
  // ~11 s at a load of 13 before the scale starts, so more than the default limit allows
  // (RISA-4362). The child's own 40 s bound ends a hang first, naming its output.
  it("prints the digest's seven parts for a topic", { timeout: scaledWait(45_000) }, () => {
    const r = f.risa("orchestrator", "start", "gizmo");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const heads = String(r.stdout)
      .split("\n")
      .filter((l) => l.startsWith("### "))
      .map((l) => l.replace(/ \(.*\)$/, ""));
    expect(heads).toEqual([
      "### Status",
      "### How to run this plan",
      "### Slices to run",
      "### The open wave",
      "### Jobs",
      "### Anchors",
      "### Preferences",
    ]);
  });

  it("prints the usage with exit 2 for any other subcommand", () => {
    const nope = f.risa("orchestrator", "nope");
    expect(nope.status).toBe(2);
    expect(String(nope.stderr)).toContain("orchestrator start <topic>");
    expect(String(nope.stdout)).toBe("");
  });
});
