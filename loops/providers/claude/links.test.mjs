// Linking a backup account's Claude config folder to the main one (links.ts),
// `risa account setup` and `loops/machine.mjs check`'s links. Every folder and machine config
// here is a temp one; none is the machine's own.
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyLinks, linkPlan, linkProblems, readEntries } from "./links.ts";
import { tempDir } from "../../test-support/test-temp.mjs";

const LOOPS = new URL("../../", import.meta.url).pathname;

let tmp = "";
beforeAll(() => {
  tmp = realpathSync(tempDir("account-links-"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A main and a backup folder: settings, CLAUDE.md, skills and a project memory in the main one. */
function folders(/** @type {string} */ at) {
  const main = join(tmp, at, "main");
  const backup = join(tmp, at, "backup");
  mkdirSync(join(main, "skills"), { recursive: true });
  mkdirSync(join(main, "projects/-x/memory"), { recursive: true });
  writeFileSync(join(main, "projects/-x/memory/MEMORY.md"), "- a fictional memory\n");
  writeFileSync(join(main, "settings.json"), "{}\n");
  writeFileSync(join(main, "CLAUDE.md"), "fictional\n");
  mkdirSync(join(backup, "skills/own-skill"), { recursive: true });
  writeFileSync(join(backup, ".claude.json"), "{}\n");
  writeFileSync(join(backup, "foo.txt"), "stray\n");
  symlinkSync(join(main, "CLAUDE.md"), join(backup, "CLAUDE.md"));
  return { main, backup };
}

const planOf = (/** @type {{ main: string, backup: string }} */ f) =>
  linkPlan({
    main: { dir: f.main, entries: readEntries(f.main) },
    backup: { dir: f.backup, entries: readEntries(f.backup) },
  });

const actions = (/** @type {ReturnType<typeof planOf>} */ plan) =>
  Object.fromEntries(plan.map((r) => [r.name, r.action]));

describe("the link plan", () => {
  it("links what's missing, keeps links, skips real entries, names own and unknown ones", () => {
    const f = folders("plan");
    const plan = planOf(f);
    expect(actions(plan)).toEqual({
      "CLAUDE.md": "linked",
      "settings.json": "link",
      skills: "skip",
      "projects/-x/memory": "link",
      ".claude.json": "own",
      "foo.txt": "unknown",
    });
    applyLinks(plan);
    expect(readlinkSync(join(f.backup, "settings.json"))).toBe(join(f.main, "settings.json"));
    expect(lstatSync(join(f.backup, "projects")).isDirectory()).toBe(true);
    expect(lstatSync(join(f.backup, "projects/-x")).isSymbolicLink()).toBe(false);
    expect(readlinkSync(join(f.backup, "projects/-x/memory"))).toBe(join(f.main, "projects/-x/memory"));
    expect(readFileSync(join(f.backup, "projects/-x/memory/MEMORY.md"), "utf8")).toMatch(/fictional/);
    // The backup's real skills folder is untouched.
    expect(lstatSync(join(f.backup, "skills")).isSymbolicLink()).toBe(false);
    expect(lstatSync(join(f.backup, "skills/own-skill")).isDirectory()).toBe(true);
    expect(readFileSync(join(f.backup, "foo.txt"), "utf8")).toBe("stray\n");

    const again = planOf(f);
    expect(actions(again)).toEqual({
      "CLAUDE.md": "linked",
      "settings.json": "linked",
      skills: "skip",
      "projects/-x/memory": "linked",
      ".claude.json": "own",
      projects: "own",
      "foo.txt": "unknown",
    });
    const before = readEntries(f.backup);
    applyLinks(again);
    expect(readEntries(f.backup)).toEqual(before);
  });

  it("skips a link to somewhere else, and is pure over the listings", () => {
    const plan = linkPlan({
      main: { dir: "/m", entries: [{ name: "settings.json", kind: "file" }] },
      backup: { dir: "/b", entries: [{ name: "settings.json", kind: "link", target: "/elsewhere" }] },
    });
    expect(plan).toEqual([
      expect.objectContaining({ name: "settings.json", action: "skip", why: "a link to /elsewhere" }),
    ]);
    const rel = linkPlan({
      main: { dir: "/m", entries: [{ name: "settings.json", kind: "file" }] },
      backup: { dir: "/b", entries: [{ name: "settings.json", kind: "link", target: "../m/settings.json" }] },
    });
    expect(rel[0].action).toBe("linked");
  });
});

describe("an empty project memory (RISA-1535)", () => {
  it("is neither planned as a link nor a problem; with a file in it, it is both", () => {
    const main = join(tmp, "empty", "main");
    const backup = join(tmp, "empty", "backup");
    mkdirSync(join(main, "projects/-tmp-scratch/memory"), { recursive: true });
    mkdirSync(backup, { recursive: true });
    const f = { main, backup };
    const machine = {
      repos: [],
      accounts: [
        { name: "main", dir: main },
        { name: "work", dir: backup },
      ],
    };
    const problems = () =>
      linkProblems(/** @type {any} */ (machine)).problems.filter((p) => p.includes("-tmp-scratch"));

    expect(actions(planOf(f))).toEqual({});
    expect(problems()).toEqual([]);

    writeFileSync(join(main, "projects/-tmp-scratch/memory/MEMORY.md"), "- a fictional memory\n");
    expect(actions(planOf(f))).toEqual({ "projects/-tmp-scratch/memory": "link" });
    expect(problems()).toEqual([expect.stringMatching(/work: .*-tmp-scratch\/memory isn't linked/)]);
  });

  it("an empty real memory in the backup is still a skip, never linked over", () => {
    const main = join(tmp, "empty-backup", "main");
    const backup = join(tmp, "empty-backup", "backup");
    mkdirSync(join(main, "projects/-x/memory"), { recursive: true });
    writeFileSync(join(main, "projects/-x/memory/MEMORY.md"), "- a fictional memory\n");
    mkdirSync(join(backup, "projects/-x/memory"), { recursive: true });
    expect(actions(planOf({ main, backup }))).toEqual({ "projects/-x/memory": "skip", projects: "own" });
  });
});

describe("risa account setup and machine check", () => {
  it("links what's missing, prints the skip and unknown rows, and check reports a removed link", () => {
    const f = folders("cli");
    const machine = join(tmp, "cli", "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [],
        accounts: [
          { name: "main", dir: f.main },
          { name: "work", dir: f.backup },
        ],
      }),
    );
    const env = {
      ...process.env,
      HOME: join(tmp, "cli"),
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: "",
    };
    const run = (/** @type {string} */ script, /** @type {string[]} */ args) =>
      spawnSync(process.execPath, [join(LOOPS, script), ...args], { encoding: "utf8", env });

    const before = run("machine.mjs", ["check"]);
    expect(before.status).toBe(3);
    expect(before.stderr).toMatch(/work: .*settings\.json isn't linked/);

    const setup = run("commands/account-front.ts", ["setup", "work"]);
    expect([setup.status, setup.stderr]).toEqual([0, ""]);
    expect(setup.stdout).toMatch(/^link {2}.*\/settings\.json -> /m);
    expect(setup.stdout).toMatch(/^link {2}.*\/projects\/-x\/memory -> /m);
    expect(setup.stdout).toMatch(/^skip {2}.*\/skills: a real folder, not replaced/m);
    expect(setup.stdout).toMatch(/^unknown {2}.*\/foo\.txt/m);
    expect(setup.stdout).not.toMatch(/^linked /m);
    expect(readlinkSync(join(f.backup, "settings.json"))).toBe(join(f.main, "settings.json"));

    // The skipped skills folder moved aside: check is clean, the stray file a note.
    rmSync(join(f.backup, "skills"), { recursive: true });
    expect(run("commands/account-front.ts", ["setup", "work"]).status).toBe(0);
    const clean = run("machine.mjs", ["check"]);
    expect([clean.status, clean.stderr]).toEqual([0, ""]);
    expect(clean.stdout).toMatch(/^note: accounts: work: unknown {2}.*\/foo\.txt/m);

    unlinkSync(join(f.backup, "settings.json"));
    const broken = run("machine.mjs", ["check"]);
    expect(broken.status).toBe(3);
    expect(broken.stderr).toMatch(/work: .*settings\.json isn't linked to .*\(risa account setup work\)/);

    expect(run("commands/account-front.ts", ["setup", "main"]).stderr).toMatch(/main account/);
    const unknown = run("commands/account-front.ts", ["setup", "nobody"]);
    expect([unknown.status, unknown.stderr]).toEqual([2, expect.stringMatching(/no account named nobody/)]);
  });
});
