// lib.sh's start (RISA-1281): a source reads the machine and project configs through
// Node only when they changed since the last read (its cache in $TMPDIR), so a script
// started again with the same files starts no Node, gets the same values, and an edit
// is read fresh, even within the same second. On a sample repo in the OS temp dir with
// its own machine config, cache folder and HOME; a stub `node` on PATH counts the
// calls and runs the real one.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir } from "./test-support/test-temp.mjs";
import { afterAll, describe, expect, it } from "vitest";
import { makeRepo } from "./sample-project/repo.mjs";

const tmp = realpathSync(tempDir("lib-sh-"));
afterAll(() => removeTemp(tmp));

const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, RISA_MAIN: _m, TRUNK: _t, ...env } = process.env;
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const bin = join(tmp, "bin");
const calls = join(tmp, "node-calls");
mkdirSync(bin);
writeFileSync(join(bin, "node"), `#!/bin/sh\necho "$*" >> "${calls}"\nexec "${process.execPath}" "$@"\n`);
chmodSync(join(bin, "node"), 0o755);

const main = join(tmp, "repo");
makeRepo(main);
const machine = join(tmp, "machine.json");
writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
const home = join(tmp, "home");
mkdirSync(home);

/** Sources the repo's lib.sh from CWD, then runs SCRIPT; its stdout and the Node calls it made. */
const source = (/** @type {string} */ cwd, script = ":", /** @type {Record<string, string>} */ more = {}) => {
  writeFileSync(calls, "");
  const r = spawnSync("bash", ["-c", `source "${main}/loops/shared/lib.sh"\n${script}`], {
    cwd,
    encoding: "utf8",
    env: {
      ...env,
      PATH: `${bin}:${env.PATH}`,
      HOME: home,
      TMPDIR: join(tmp, "cache"),
      RISA_MACHINE_CONFIG: machine,
      ...more,
    },
  });
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return { out: r.stdout, node: readFileSync(calls, "utf8").split("\n").filter(Boolean) };
};
mkdirSync(join(tmp, "cache"));

describe("sourcing lib.sh", () => {
  it("starts Node for the machine and project configs once, then not while they are unchanged", () => {
    expect(source(main).node.map((c) => c.split(" ")[1])).toEqual(["repo", "dump"]);
    expect(source(main).node).toEqual([]);
    expect(source(main).node).toEqual([]);
  });

  it("on a Node too old for TypeScript, reads both configs with nvm's Node 24 and leaves the PATH's", () => {
    // Runs .mjs, as a real Node 20 does, and fails a .ts.
    const old = join(tmp, "old-node");
    const nvm = join(tmp, "nvm");
    const nvmBin = join(nvm, "versions/node/v24.1.0/bin");
    const cache = join(tmp, "old-cache");
    for (const d of [old, nvmBin, cache]) mkdirSync(d, { recursive: true });
    writeFileSync(
      join(old, "node"),
      `#!/bin/sh\ncase "$*" in -v) echo v20.14.0 ;; *.ts*) echo ERR_UNKNOWN_FILE_EXTENSION >&2; exit 1 ;; *) exec "${process.execPath}" "$@" ;; esac\n`,
    );
    chmodSync(join(old, "node"), 0o755);
    symlinkSync(join(bin, "node"), join(nvmBin, "node"));
    const path = { PATH: `${old}:${env.PATH}`, TMPDIR: cache };
    // source() asserts exit 0 and an empty stderr: the old Node's own error is not shown.
    const read = source(main, "config_get name; echo $RISA_CONFIG_FOUND; node -v", { ...path, NVM_DIR: nvm });
    expect(read.out).toBe(`sample\n${join(main, "risa.json")}\nv20.14.0\n`);
    expect(read.node.map((c) => c.split(" ")[1])).toEqual(["repo", "dump"]);
  });

  it("gives a script the same values as Node's own read", () => {
    source(main);
    const read = source(
      main,
      'printf "%s\\n" "$_config"; echo "trunk=$trunk name=$project_name"; config_get name',
    );
    expect(read.node).toEqual([]);
    const dump = execFileSync(process.execPath, [join(main, "loops/config/config.ts"), "dump"], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(main, "risa.json") },
    });
    expect(read.out).toBe(`${dump}trunk=main name=sample\nsample\n`);
  });

  it("reads an edited project config fresh, even within the second", () => {
    const file = join(main, "risa.json");
    const text = readFileSync(file, "utf8");
    try {
      source(main);
      writeFileSync(file, text.replace('"name": "sample"', '"name": "samplf"'));
      const read = source(main, "echo $project_name");
      expect(read.out).toBe("samplf\n");
      expect(read.node.map((c) => c.split(" ")[1])).toEqual(["dump"]);
      expect(source(main, "echo $project_name")).toEqual({ out: "samplf\n", node: [] });
    } finally {
      writeFileSync(file, text);
    }
    expect(source(main, "echo $project_name").out).toBe("sample\n");
  });

  it("reads an edited machine config fresh: a repo it no longer lists takes no found config", () => {
    const at = (/** @type {Record<string, string>} */ more = {}) =>
      source(main, 'echo "$main ${RISA_CONFIG_FOUND:-none}"', more);
    expect(at().out).toBe(`${main} ${join(main, "risa.json")}\n`);
    writeFileSync(machine, JSON.stringify({ repos: [] }));
    try {
      const read = at();
      expect(read.out).toBe(`${main} none\n`);
      expect(read.node.map((c) => c.split(" ")[1])).toEqual(["repo"]);
    } finally {
      writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
    }
    expect(at().out).toBe(`${main} ${join(main, "risa.json")}\n`);
  });

  it("finds a worktree's own config from the cache, as machine.ts does", () => {
    const wt = join(tmp, "wt");
    git(main, "worktree", "add", "-q", "-b", "wt", wt);
    source(main);
    const read = source(wt, 'echo "$main $RISA_CONFIG"');
    expect(read.out).toBe(`${main} ${join(wt, "risa.json")}\n`);
    expect(read.node.filter((c) => c.includes("machine.ts"))).toEqual([]);
  });

  // RISA-4675: the machine config's text (the hub's URL and password in it) sat in traced
  // assignments, tests and arguments.
  describe("under bash -x", () => {
    const password = "made-up-pw-4675";
    const url = `postgres://fleet:${password}@hub.example.test/fleet`;
    const secret = join(tmp, "secret-machine.json");
    const script = join(tmp, "traced.sh");
    /** Runs a script that sources lib.sh after BEFORE, then says its own trace state. */
    const run = (/** @type {string[]} */ flags, /** @type {string} */ cache, before = "") => {
      writeFileSync(secret, JSON.stringify({ repos: [{ path: main }], hub: { url } }));
      writeFileSync(
        script,
        `set -euo pipefail\n${before}\nsource "${main}/loops/shared/lib.sh"\n` +
          `case $- in *x*) state=on ;; *) state=off ;; esac\necho "trace $state, main $main"\n`,
      );
      mkdirSync(join(tmp, cache), { recursive: true });
      writeFileSync(calls, "");
      const r = runGroup("bash", [...flags, script], {
        cwd: main,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...env,
          PATH: `${bin}:${env.PATH}`,
          HOME: home,
          TMPDIR: join(tmp, cache),
          RISA_MACHINE_CONFIG: secret,
          RISA_SESSIONS_DIR: join(tmp, "no-sessions"),
        },
      });
      expect(r.status).toBe(0);
      const starts = readFileSync(calls, "utf8").split("\n").filter(Boolean);
      return { out: String(r.stdout), err: String(r.stderr), node: starts.map((c) => c.split(" ")[1]) };
    };
    const expectTracedClean = (/** @type {{ out: string, err: string }} */ { out, err }) => {
      // Booleans, so a failure prints no trace.
      for (const text of [password, url]) expect((out + err).includes(text)).toBe(false);
      expect(out).toBe(`trace on, main ${main}\n`);
      expect(err.includes(`+ echo 'trace on, main ${main}'`)).toBe(true);
    };

    it("prints none of the machine config, on a miss and on a hit", () => {
      const miss = run(["-x"], "trace-cache");
      expect(miss.node).toEqual(["repo", "dump"]);
      expectTracedClean(miss);
      const hit = run(["-x"], "trace-cache");
      expect(hit.node).toEqual([]);
      expectTracedClean(hit);
    });

    it("prints none of it when the script reads ahead", () => {
      const ahead = `lib_reads=("${main}/loops/commands/rotate-front.ts" slice-x-1 1)`;
      const read = run(["-x"], "trace-ahead-cache", ahead);
      expect(read.node).toEqual(["start"]);
      expectTracedClean(read);
    });

    it("leaves the trace off for a script that had it off", () => {
      for (const _ of ["miss", "hit"])
        expect(run([], "untraced-cache")).toMatchObject({ out: `trace off, main ${main}\n`, err: "" });
    });
  });
});

it("pid_tree says a pgrep that failed, and nothing where none is found (RISA-6055)", () => {
  const tree = (/** @type {number} */ exit) =>
    source(main, `pgrep() { return ${exit}; }; pid_tree 41 2>"$TMPDIR/said"; echo "$?|$(<"$TMPDIR/said")"`)
      .out;
  expect(tree(1)).toBe("41\n0|\n");
  // The list holds processes alone.
  expect(tree(3)).toMatch(/^41\n0\|.*\b41\b.*\b3\b.*\n$/);
});
