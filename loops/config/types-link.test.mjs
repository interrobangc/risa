import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { PGLITE_MISSING } from "../store/db-cli.ts";
import { check, link, relinkMoved } from "./types-link.mjs";
import { childEnv } from "../test-support/test-env.mjs";

const TSC = join(ROOT, "node_modules", ".bin", "tsc");
const PIN = "0.9.0";

/** A fake release vVERSION under HOME, its types/ with the console types or (bare) only the Node stand-in. */
function fakeRelease(home, version, { bare = false } = {}) {
  const types = join(home, ".risa", "releases", `v${version}`, "types");
  mkdirSync(types, { recursive: true });
  writeFileSync(join(types, "node-shim.d.ts"), "declare var process: any;\n");
  if (!bare) writeFileSync(join(types, "hub-read.d.mts"), "export {};\n");
  return types;
}

/** A temp git project pinning PIN (none when null), in a temp HOME. */
function project(pin = PIN) {
  const home = testTempDir("types-link-home-");
  const dir = join(testTempDir("types-link-proj-"), "proj");
  mkdirSync(dir);
  const r = runGroup("git", ["init", "-q", dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git init: ${r.stderr}`);
  writeFileSync(join(dir, "risa.json"), JSON.stringify(pin ? { risaVersion: pin } : {}));
  const run = (/** @type {Record<string, string>} */ env = {}, toolRoot = ROOT) => ({
    cwd: dir,
    env: { HOME: home, ...env },
    home,
    toolRoot,
  });
  return { home, dir, at: join(dir, ".risa-types"), run };
}

const resolved = (/** @type {string} */ p) => realpathSync(p);

describe("risa types link", () => {
  it("makes the link and the ignore line once; a second run changes nothing", () => {
    const p = project();
    const types = fakeRelease(p.home, PIN);
    writeFileSync(join(p.dir, ".gitignore"), "node_modules/");
    expect(link(p.run()).code).toBe(0);
    expect(resolved(p.at)).toBe(resolved(types));
    expect(readFileSync(join(p.dir, ".gitignore"), "utf8")).toBe("node_modules/\n/.risa-types\n");
    const ino = lstatSync(p.at).ino;
    expect(link(p.run()).code).toBe(0);
    expect(lstatSync(p.at).ino).toBe(ino);
    expect(readFileSync(join(p.dir, ".gitignore"), "utf8")).toBe("node_modules/\n/.risa-types\n");
  });

  it("relinks over a link to another release and over a dangling link", () => {
    const p = project();
    const types = fakeRelease(p.home, PIN);
    symlinkSync(fakeRelease(p.home, "0.8.0"), p.at);
    expect(link(p.run()).code).toBe(0);
    expect(resolved(p.at)).toBe(resolved(types));
    const q = project();
    const qTypes = fakeRelease(q.home, PIN);
    symlinkSync(join(q.home, "gone"), q.at);
    expect(link(q.run()).code).toBe(0);
    expect(resolved(q.at)).toBe(resolved(qTypes));
  });

  it("refuses over a real folder, leaving it", () => {
    const p = project();
    fakeRelease(p.home, PIN);
    mkdirSync(p.at);
    writeFileSync(join(p.at, "mine.ts"), "x");
    expect(link(p.run()).code).toBe(1);
    expect(lstatSync(p.at).isDirectory()).toBe(true);
    expect(existsSync(join(p.at, "mine.ts"))).toBe(true);
  });

  it("refuses with the install line when the pinned release isn't installed", () => {
    const p = project("0.7.0");
    fakeRelease(p.home, PIN);
    const r = link(p.run());
    expect(r.code).toBe(1);
    expect(r.line).toContain("risa install 0.7.0");
    expect(existsSync(p.at)).toBe(false);
  });

  it("refuses, and --check fails, for a pinned release without the console types", () => {
    const p = project("0.5.0");
    fakeRelease(p.home, "0.5.0", { bare: true });
    const r = link(p.run());
    expect(r).toEqual({
      code: 1,
      line: "v0.5.0 carries no console types: bump the pin to a release that does",
    });
    expect(lstatSync(p.at, { throwIfNoEntry: false })).toBeUndefined();
    expect(check(p.run())).toEqual(r);
  });

  it("follows the pin from another release's folder and under RISA_NO_PIN=1; with no pin, links its own types/", () => {
    const p = project();
    const types = fakeRelease(p.home, PIN);
    const other = join(p.home, ".risa", "releases", "v0.8.0");
    fakeRelease(p.home, "0.8.0");
    expect(link(p.run({ RISA_NO_PIN: "1" }, other)).code).toBe(0);
    expect(resolved(p.at)).toBe(resolved(types));
    const q = project();
    const qTypes = fakeRelease(q.home, PIN);
    expect(link(q.run({}, ROOT)).code).toBe(0);
    expect(resolved(q.at)).toBe(resolved(qTypes));
    const n = project(null);
    expect(link(n.run({}, other)).code).toBe(0);
    expect(resolved(n.at)).toBe(resolved(join(other, "types")));
  });

  it("refuses an explicit RISA_CONFIG naming a missing file; a found mark or no config is no pin (RISA-1930)", () => {
    const p = project();
    fakeRelease(p.home, PIN);
    const gone = join(p.dir, "gone.json");
    const want = { code: 1, line: `risa types: RISA_CONFIG names ${gone}, which doesn't exist` };
    expect(link(p.run({ RISA_CONFIG: gone }))).toEqual(want);
    expect(check(p.run({ RISA_CONFIG: gone }))).toEqual(want);
    expect(lstatSync(p.at, { throwIfNoEntry: false })).toBeUndefined();
    expect(existsSync(join(p.dir, ".gitignore"))).toBe(false);
    const n = project(null);
    rmSync(join(n.dir, "risa.json"));
    const own = join(ROOT, "types");
    expect(link(n.run()).code).toBe(0);
    expect(resolved(n.at)).toBe(resolved(own));
    rmSync(n.at);
    const missing = join(n.dir, "found.json");
    expect(link(n.run({ RISA_CONFIG: missing, RISA_CONFIG_FOUND: missing })).code).toBe(0);
    expect(resolved(n.at)).toBe(resolved(own));
  });

  it("adds /.risa-types over a folder-only .risa-types/ line, keeping a line that covers the link (RISA-1931)", () => {
    for (const line of [".risa-types/", "/.risa-types/"]) {
      const p = project();
      fakeRelease(p.home, PIN);
      writeFileSync(join(p.dir, ".gitignore"), `${line}\n`);
      expect(link(p.run()).code).toBe(0);
      expect(readFileSync(join(p.dir, ".gitignore"), "utf8")).toBe(`${line}\n/.risa-types\n`);
      expect(runGroup("git", ["-C", p.dir, "check-ignore", "-q", ".risa-types"]).status).toBe(0);
    }
    for (const line of [".risa-types", "/.risa-types"]) {
      const p = project();
      fakeRelease(p.home, PIN);
      writeFileSync(join(p.dir, ".gitignore"), `${line}\n`);
      expect(link(p.run()).code).toBe(0);
      expect(readFileSync(join(p.dir, ".gitignore"), "utf8")).toBe(`${line}\n`);
    }
  });

  it("--check passes on the pinned link and fails on missing, dangling, real folder and other-release links", () => {
    const p = project();
    const types = fakeRelease(p.home, PIN);
    const other = fakeRelease(p.home, "0.8.0");
    const fails = (/** @type {() => void} */ make) => {
      make();
      const r = check(p.run());
      expect(r.code).toBe(1);
      expect(r.line).toContain("risa types link");
      rmSync(p.at, { recursive: true, force: true });
    };
    fails(() => {});
    fails(() => symlinkSync(join(p.home, "gone"), p.at));
    fails(() => mkdirSync(p.at));
    fails(() => symlinkSync(other, p.at));
    symlinkSync(types, p.at);
    expect(check(p.run()).code).toBe(0);
  });

  it("runs from an installed release's bin/risa in a project pinning it, with no machine config", () => {
    const home = testTempDir("types-link-home-");
    const release = join(home, ".risa", "releases", `v${PIN}`);
    mkdirSync(join(release, "bin"), { recursive: true });
    copyFileSync(join(ROOT, "bin", "risa"), join(release, "bin", "risa"));
    chmodSync(join(release, "bin", "risa"), 0o755);
    copyLoops(release, {
      roots: ["loops/config/types-link.mjs", "loops/landing/pin.mjs", "loops/commands/launch.ts"],
    });
    cpSync(join(ROOT, "types"), join(release, "types"), { recursive: true });
    const dir = testTempDir("types-link-proj-");
    expect(runGroup("git", ["init", "-q", dir]).status).toBe(0);
    writeFileSync(join(dir, "risa.json"), JSON.stringify({ risaVersion: PIN }));
    const r = runGroup(join(release, "bin", "risa"), ["types", "link"], {
      cwd: dir,
      env: childEnv({ PATH: process.env.PATH ?? "", HOME: home }),
      encoding: "utf8",
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(resolved(join(dir, ".risa-types"))).toBe(resolved(join(release, "types")));
    expect(readlinkSync(join(dir, ".risa-types"))).toBe(join(release, "types"));
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("/.risa-types\n");
  });

  it("sends `db migrate --db` straight to db-cli with no machine config, and `db status` to the front door", () => {
    const home = testTempDir("types-link-home-");
    const release = join(home, ".risa", "releases", `v${PIN}`);
    mkdirSync(join(release, "bin"), { recursive: true });
    copyFileSync(join(ROOT, "bin", "risa"), join(release, "bin", "risa"));
    chmodSync(join(release, "bin", "risa"), 0o755);
    copyLoops(release, { roots: ["loops/landing/pin.mjs", "loops/commands/launch.ts"] });
    copyBacklog(release, { roots: ["loops/store/db-cli.ts"], cli: false });
    for (const f of ["risa.json", "package.json"]) copyFileSync(join(ROOT, f), join(release, f));
    // A stand-in prd.sh, so a command it gets says so (bin/risa's route dropped).
    writeFileSync(
      join(release, "loops", "prd.sh"),
      '#!/usr/bin/env bash\n[[ ${1:-} != --route ]] || shift 2\necho "front door $*"\n',
    );
    chmodSync(join(release, "loops", "prd.sh"), 0o755);
    // And a stand-in front door, which bin/risa starts itself on Node 24 (RISA-2585).
    writeFileSync(
      join(release, "loops", "commands", "cli.ts"),
      'const a = process.argv.slice(2);\nconsole.log(`front door ${(a[0] === "--route" ? a.slice(2) : a).join(" ")}`);\n',
    );
    const dir = testTempDir("types-link-proj-");
    expect(runGroup("git", ["init", "-q", dir]).status).toBe(0);
    const risa = (/** @type {string[]} */ args) =>
      runGroup(join(release, "bin", "risa"), args, {
        cwd: dir,
        env: childEnv({ PATH: process.env.PATH ?? "", HOME: home }),
        encoding: "utf8",
      });
    expect(existsSync(join(home, ".risa", "machine.json"))).toBe(false);
    const m = risa(["db", "migrate", "--db", "pglite:memory", "--dry-run"]);
    expect(m.stdout).toBe("");
    expect(m.stderr.trim()).toBe(PGLITE_MISSING);
    expect(m.status).toBe(1);
    const s = risa(["db", "status"]);
    expect(s.stdout).toBe("front door db status\n");
    expect(s.status).toBe(0);
  });

  it("runs `db migrate --db` in a project whose risa.json is no full Risa config (RISA-1944)", () => {
    const home = testTempDir("types-link-home-");
    const release = join(home, ".risa", "releases", `v${PIN}`);
    mkdirSync(join(release, "bin"), { recursive: true });
    copyFileSync(join(ROOT, "bin", "risa"), join(release, "bin", "risa"));
    chmodSync(join(release, "bin", "risa"), 0o755);
    copyLoops(release, { roots: ["loops/landing/pin.mjs", "loops/commands/launch.ts"] });
    copyBacklog(release, { roots: ["loops/store/db-cli.ts"], cli: false });
    copyFileSync(join(ROOT, "package.json"), join(release, "package.json"));
    const dir = testTempDir("types-link-proj-");
    expect(runGroup("git", ["init", "-q", dir]).status).toBe(0);
    writeFileSync(join(dir, "risa.json"), JSON.stringify({ name: "sample" }));
    expect(existsSync(join(home, ".risa", "machine.json"))).toBe(false);
    const m = runGroup(
      join(release, "bin", "risa"),
      ["db", "migrate", "--db", "pglite:memory", "--dry-run"],
      {
        cwd: dir,
        env: childEnv({ PATH: process.env.PATH ?? "", HOME: home }),
        encoding: "utf8",
      },
    );
    expect(m.stdout).toBe("");
    expect(m.stderr.trim()).toBe(PGLITE_MISSING);
    expect(m.status).toBe(1);
  });
});

describe("relinkMoved (RISA-1981)", () => {
  it("names the hand command when the moved-to release isn't installed, and changes nothing", () => {
    const p = project("0.8.0");
    const old = fakeRelease(p.home, "0.8.0");
    writeFileSync(join(p.dir, ".gitignore"), "/.risa-types\n");
    const git = (/** @type {string[]} */ ...a) =>
      runGroup("git", ["-C", p.dir, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], {
        encoding: "utf8",
      });
    git("add", "-A");
    git("commit", "-qm", "pin");
    const before = git("rev-parse", "HEAD").stdout.trim();
    symlinkSync(old, p.at);
    writeFileSync(join(p.dir, "risa.json"), JSON.stringify({ risaVersion: "0.8.2" }));
    git("commit", "-qam", "bump");
    const r = relinkMoved({ cwd: p.dir, before, env: { HOME: p.home }, home: p.home, toolRoot: ROOT });
    expect(r?.ok).toBe(false);
    expect(r?.line).toContain("risa install 0.8.2");
    expect(r?.line).toContain(`run risa types link in ${resolved(p.dir)}`);
    expect(resolved(p.at)).toBe(resolved(old));
  });
});

describe("the linked types under tsc", () => {
  it("type-checks a strict nodenext project importing every type and calling createReader", () => {
    const p = project(null);
    expect(link(p.run({}, ROOT)).code).toBe(0);
    const names = (/** @type {string} */ file) =>
      [...readFileSync(join(ROOT, "types", file), "utf8").matchAll(/^export (?:interface|type) (\w+)/gm)].map(
        (m) => m[1],
      );
    const hub = names("hub-read.d.mts");
    const json = names("json.d.mts");
    expect(hub).toContain("HubReader");
    expect(json).toContain("BacklogRow");
    writeFileSync(
      join(p.dir, "main.mts"),
      [
        `import { createReader, type ${hub.join(", type ")} } from "./.risa-types/hub-read.mjs";`,
        `import type { ${json.join(", ")} } from "./.risa-types/json.mjs";`,
        `export type All = [${[...hub, ...json].join(", ")}];`,
        `const reader: HubReader = createReader(async () => ({ rows: [] }));`,
        `export const claims: Promise<ClaimRow[]> = reader.claims();`,
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(p.dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "nodenext",
          moduleResolution: "nodenext",
          target: "esnext",
          strict: true,
          noEmit: true,
          types: [],
        },
        files: ["main.mts"],
      }),
    );
    const r = runGroup(TSC, ["-p", p.dir], { encoding: "utf8" });
    expect(`${r.stdout}${r.stderr}`).toBe("");
    expect(r.status).toBe(0);
  });
});
