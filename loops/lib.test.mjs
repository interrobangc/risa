// lib.sh's start (RISA-1281): a source reads the machine and project configs through
// Node only when they changed since the last read (its cache in $TMPDIR), so a script
// started again with the same files starts no Node, gets the same values, and an edit
// is read fresh, even within the same second. On a sample repo in the OS temp dir with
// its own machine config, cache folder and HOME; a stub `node` on PATH counts the
// calls and runs the real one.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { makeRepo } from "./sample-project/repo.mjs";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lib-sh-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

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
  const r = spawnSync("bash", ["-c", `source "${main}/loops/lib.sh"\n${script}`], {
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

  it("gives a script the same values as Node's own read", () => {
    source(main);
    const read = source(
      main,
      'printf "%s\\n" "$_config"; echo "trunk=$trunk name=$project_name"; config_get name',
    );
    expect(read.node).toEqual([]);
    const dump = execFileSync(process.execPath, [join(main, "loops/config.mjs"), "dump"], {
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

  it("finds a worktree's own config from the cache, as machine.mjs does", () => {
    const wt = join(tmp, "wt");
    git(main, "worktree", "add", "-q", "-b", "wt", wt);
    source(main);
    const read = source(wt, 'echo "$main $RISA_CONFIG"');
    expect(read.out).toBe(`${main} ${join(wt, "risa.json")}\n`);
    expect(read.node.filter((c) => c.includes("machine.mjs"))).toEqual([]);
  });
});
