// loops/commands/ts-hook.mjs and bin/risa's preload of it (RISA-2303): Risa run from a
// node_modules install, as a project pinning it as a git dependency runs it.
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ROOT } from "../test-support/test-backlog-files.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { ownsUrl, strip } from "./ts-hook.mjs";

/** A project with Risa installed under node_modules/risa: bin/risa, package.json and what `risa doc` reads. */
function installed() {
  const project = testTempDir("ts-hook-");
  const pkg = join(project, "node_modules", "risa");
  mkdirSync(join(pkg, "bin"), { recursive: true });
  copyFileSync(join(ROOT, "bin", "risa"), join(pkg, "bin", "risa"));
  chmodSync(join(pkg, "bin", "risa"), 0o755);
  copyFileSync(join(ROOT, "package.json"), join(pkg, "package.json"));
  const loops = join(pkg, "loops");
  mkdirSync(loops, { recursive: true });
  for (const f of readdirSync(join(ROOT, "loops"))) {
    if (loopsCopyFilter(f)) copyFileSync(join(ROOT, "loops", f), join(loops, f));
  }
  copyLoopsFolders(loops);
  cpSync(join(ROOT, "loops", "docs"), join(pkg, "loops", "docs"), { recursive: true });
  return { project, pkg };
}

const env = () => {
  const e = { ...process.env, RISA_NO_PIN: "1" };
  delete e.NODE_OPTIONS;
  return e;
};

describe("ts-hook", () => {
  it("owns only a .ts file inside its own package", () => {
    const root = "file:///p/node_modules/risa/";
    expect(ownsUrl(`${root}loops/commands/route.ts`, root)).toBe(true);
    expect(ownsUrl(`${root}loops/dispatch/base.ts`, root)).toBe(true);
    expect(ownsUrl(`${root}loops/prompts/doc.mjs`, root)).toBe(false);
    expect(ownsUrl("file:///p/node_modules/other/x.ts", root)).toBe(false);
  });

  it("strips types and keeps Node's experimental warning off stderr", () => {
    const seen = [];
    const on = (w) => seen.push(w.message);
    process.on("warning", on);
    try {
      expect(strip("const a: number = 1;").replace(/\s+/g, " ").trim()).toBe("const a = 1;");
    } finally {
      process.off("warning", on);
    }
    expect(seen.filter((m) => /stripTypeScriptTypes/.test(m))).toEqual([]);
  });

  it("Node alone refuses Risa's .ts under node_modules (the fault the hook answers)", () => {
    const { project, pkg } = installed();
    const r = runGroup(process.execPath, [join(pkg, "loops", "commands", "route.ts"), "doc"], {
      cwd: project,
      env: env(),
      encoding: "utf8",
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING");
  });

  it("risa doc runs from node_modules/.bin, its output clean", () => {
    const { project } = installed();
    const bin = join(project, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "risa"), '#!/usr/bin/env bash\nexec "$(dirname "$0")/../risa/bin/risa" "$@"\n');
    chmodSync(join(bin, "risa"), 0o755);
    const r = runGroup(join(bin, "risa"), ["doc", "hotfix"], { cwd: project, env: env(), encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^# Hotfix handbook/);
  });

  it("every node bin/risa starts after the pin preloads the hook, once even when nested", () => {
    const { project, pkg } = installed();
    const shim = testTempDir("ts-hook-node-");
    const log = join(shim, "log");
    writeFileSync(
      join(shim, "node"),
      `#!/usr/bin/env bash\nprintf '%s|%s\\n' "$*" "\${NODE_OPTIONS:-}" >>${JSON.stringify(log)}\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    );
    chmodSync(join(shim, "node"), 0o755);
    const hook = realpathSync(join(pkg, "loops", "commands", "ts-hook.mjs"));
    for (const preset of [undefined, `--import "${hook}"`]) {
      writeFileSync(log, "");
      // A fresh TMPDIR each time: lib.sh's config cache would skip the dump's node start.
      const e = { ...env(), PATH: `${shim}:${process.env.PATH}`, TMPDIR: testTempDir("ts-hook-tmp-") };
      if (preset) e.NODE_OPTIONS = preset;
      const r = runGroup(join(pkg, "bin", "risa"), ["doc", "hotfix"], {
        cwd: project,
        env: e,
        encoding: "utf8",
      });
      expect(r.status).toBe(0);
      const runs = readFileSync(log, "utf8").trim().split("\n");
      const after = runs.filter((l) => !l.includes("landing/pin.mjs"));
      const ran = after.map((l) => l.split("|")[0]).join("\n");
      for (const f of ["loops/commands/launch.ts", "loops/commands/cli.ts", "loops/prompts/doc.mjs"])
        expect(ran).toContain(f);
      for (const l of after) expect(l.split("|")[1].match(/ts-hook\.mjs/g)).toHaveLength(1);
    }
  });

  it("every node session.sh started directly (a tab's start) preloads the hook, once even when preset", () => {
    const { project, pkg } = installed();
    const shim = testTempDir("ts-hook-node-");
    const log = join(shim, "log");
    writeFileSync(
      join(shim, "node"),
      `#!/usr/bin/env bash\nprintf '%s|%s\\n' "$*" "\${NODE_OPTIONS:-}" >>${JSON.stringify(log)}\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    );
    chmodSync(join(shim, "node"), 0o755);
    const hook = realpathSync(join(pkg, "loops", "commands", "ts-hook.mjs"));
    for (const preset of [undefined, `--import "${hook}"`]) {
      writeFileSync(log, "");
      // A fresh TMPDIR each time: lib.sh's config cache would skip the dump's node start.
      const e = { ...env(), PATH: `${shim}:${process.env.PATH}`, TMPDIR: testTempDir("ts-hook-tmp-") };
      if (preset) e.NODE_OPTIONS = preset;
      // No session name: the shortest refusal, after lib.sh's starts (the Node check now
      // reads the answer run's version, past the usage line, RISA-3588).
      const r = runGroup(join(pkg, "loops", "sessions", "session.sh"), [], {
        cwd: project,
        env: e,
        encoding: "utf8",
      });
      expect(r.stderr).toContain("usage: session.sh");
      const runs = readFileSync(log, "utf8").trim().split("\n");
      expect(runs.map((l) => l.split("|")[0]).join("\n")).toContain("config.mjs dump");
      for (const l of runs) expect(l.split("|")[1].match(/ts-hook\.mjs/g)).toHaveLength(1);
    }
  });

  // RISA-2615: check-hook.sh and lease.sh start node with no bin/risa above them.
  it("sourcing lib.sh from node_modules, whole or to lease.sh's line, preloads the hook once", () => {
    const { project, pkg } = installed();
    const lib = join(pkg, "loops", "shared", "lib.sh");
    const hook = join(pkg, "loops", "commands", "ts-hook.mjs");
    const sourced = (file, extra) => {
      const r = runGroup(
        "bash",
        ["-c", 'source "$1" >/dev/null 2>&1; printf %s "${NODE_OPTIONS-unset}"', "_", file],
        {
          cwd: project,
          env: { ...env(), TMPDIR: testTempDir("ts-hook-tmp-"), ...extra },
          encoding: "utf8",
        },
      );
      return r.stdout;
    };
    for (const extra of [{}, { lib_base_only: "1" }, { NODE_OPTIONS: `--import "${hook}"` }]) {
      const opts = sourced(lib, extra);
      expect(opts).toContain(hook);
      expect(opts.match(/ts-hook\.mjs/g)).toHaveLength(1);
    }
    expect(sourced(join(ROOT, "loops", "shared", "lib.sh"), {})).toBe("unset");
  });

  it("leaves another package's .ts to Node", () => {
    const { project, pkg } = installed();
    const other = join(project, "node_modules", "other");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "x.ts"), "export const x: number = 1;\n");
    const r = runGroup(
      process.execPath,
      ["--import", join(pkg, "loops", "commands", "ts-hook.mjs"), join(other, "x.ts")],
      {
        cwd: project,
        env: env(),
        encoding: "utf8",
      },
    );
    expect(r.stderr).toContain("ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING");
  });
});
