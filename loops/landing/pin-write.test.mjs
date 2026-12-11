// `risa pin` (loops/landing/pin-write.ts, RISA-1673): a temp project with an injected git
// (`ls-remote` answering a fictional origin's tags) and pnpm (writing the lockfile a test
// gives it). The project, its owner/repo and every commit are fictional.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { pinWrite } from "./pin-write.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const ORIGIN = "https://example.com/acme/tool.git";
const TAG_SHA = "1111111111111111111111111111111111111111";
const PEELED = "2222222222222222222222222222222222222222";
const GIT_FATAL = "fatal: unable to access 'https://example.com/acme/tool.git/': Could not resolve host";
const OLD = "3333333333333333333333333333333333333333";

/** A config with an odd layout, so a reformat shows. */
const config = (pin = "") =>
  `{\n    "name": "sample",   "risaVersion": "0.1.0",\n  "paths": { "backlog": "plans/backlog.md" }${pin}\n}\n`;

const pkg = (spec = `github:acme/tool#${OLD}`) =>
  `{\n  "name": "sample",\n  "devDependencies": {\n    "tool": "${spec}",\n    "vitest": "4.0.0"\n  }\n}\n`;

/** A pnpm 9 lockfile with the tool at COMMIT and vitest at VITEST. */
const lock = (commit, vitest = "4.0.0") => `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      tool:
        specifier: github:acme/tool#${commit}
        version: https://codeload.github.com/acme/tool/tar.gz/${commit}
      vitest:
        specifier: ${vitest}
        version: ${vitest}

packages:

  tool@https://codeload.github.com/acme/tool/tar.gz/${commit}:
    resolution: {tarball: https://codeload.github.com/acme/tool/tar.gz/${commit}}
    version: 0.1.0

  vitest@${vitest}:
    resolution: {integrity: sha512-fictional}

snapshots:

  tool@https://codeload.github.com/acme/tool/tar.gz/${commit}: {}

  vitest@${vitest}: {}
`;

/** A temp project holding FILES, and a runner whose pnpm writes AFTER as the lockfile. */
function project(files, after = null) {
  const cwd = testTempDir("pin-write-");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
  /** @type {string[][]} */
  const calls = [];
  /** @type {import("./pin-write.ts").PinRun} */
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "git" && args.includes("refs/tags/v0.6.6"))
      return { status: 128, stdout: "", stderr: `${GIT_FATAL}\n` };
    if (cmd === "git") {
      const known = args.includes("refs/tags/v0.2.0");
      return {
        status: 0,
        stdout: known ? `${TAG_SHA}\trefs/tags/v0.2.0\n${PEELED}\trefs/tags/v0.2.0^{}\n` : "",
        stderr: "",
      };
    }
    if (after !== null) writeFileSync(join(cwd, "pnpm-lock.yaml"), after);
    return { status: 0, stdout: "", stderr: "" };
  };
  const read = (name) => (existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), "utf8") : null);
  /** @type {string[]} */
  const errs = [];
  const pin = (version = "0.2.0") =>
    pinWrite({ cwd, version, origin: ORIGIN, run, out: () => {}, err: (l) => errs.push(l) });
  return { cwd, calls, read, pin, errs };
}

const pnpmRuns = (calls) => calls.filter((c) => c[0] === "pnpm").length;

describe("risa pin", () => {
  it("moves risaVersion alone, leaves package.json and never runs pnpm without pin.package", () => {
    const p = project({ "risa.json": config(), "package.json": pkg() });
    expect(p.pin("v0.2.0")).toBe(0);
    expect(p.read("risa.json")).toBe(config().replace('"0.1.0"', '"0.2.0"'));
    expect(p.read("package.json")).toBe(pkg());
    expect(pnpmRuns(p.calls)).toBe(0);
  });

  it("moves risaVersion in a project with no package.json", () => {
    const p = project({ "risa.json": config() });
    expect(p.pin()).toBe(0);
    expect(JSON.parse(p.read("risa.json") ?? "").risaVersion).toBe("0.2.0");
    expect(pnpmRuns(p.calls)).toBe(0);
  });

  it("moves the package's spec to the tag's peeled commit when the lockfile changes only in its entries", () => {
    const withPin = config(',\n  "pin": { "package": "tool" }');
    const p = project(
      { "risa.json": withPin, "package.json": pkg(), "pnpm-lock.yaml": lock(OLD) },
      lock(PEELED),
    );
    expect(p.pin()).toBe(0);
    expect(p.read("package.json")).toBe(pkg(`github:acme/tool#${PEELED}`));
    expect(JSON.parse(p.read("risa.json") ?? "").risaVersion).toBe("0.2.0");
    expect(p.read("pnpm-lock.yaml")).toBe(lock(PEELED));
    expect(pnpmRuns(p.calls)).toBe(1);
  });

  it("refuses a lockfile changed in another package and puts all three files back", () => {
    const withPin = config(',\n  "pin": { "package": "tool" }');
    const files = { "risa.json": withPin, "package.json": pkg(), "pnpm-lock.yaml": lock(OLD) };
    const p = project(files, lock(PEELED, "4.0.1"));
    expect(p.pin()).toBe(2);
    for (const [name, text] of Object.entries(files)) expect(p.read(name)).toBe(text);
  });

  it("refuses an unknown tag with nothing written", () => {
    const withPin = config(',\n  "pin": { "package": "tool" }');
    const files = { "risa.json": withPin, "package.json": pkg(), "pnpm-lock.yaml": lock(OLD) };
    const p = project(files, lock(PEELED));
    expect(p.pin("0.9.9")).toBe(2);
    for (const [name, text] of Object.entries(files)) expect(p.read(name)).toBe(text);
    expect(pnpmRuns(p.calls)).toBe(0);
  });

  it("refuses a failed ls-remote with git's own line, not as a missing tag, with nothing written", () => {
    const withPin = config(',\n  "pin": { "package": "tool" }');
    const files = { "risa.json": withPin, "package.json": pkg(), "pnpm-lock.yaml": lock(OLD) };
    const p = project(files, lock(PEELED));
    expect(p.pin("0.6.6")).toBe(2);
    expect(p.errs.join("\n")).toContain(GIT_FATAL);
    for (const [name, text] of Object.entries(files)) expect(p.read(name)).toBe(text);
    expect(pnpmRuns(p.calls)).toBe(0);
  });
});
