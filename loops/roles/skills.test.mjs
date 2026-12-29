// Risa's skills (RISA-4683): loops/plugin holds one SKILL.md per skill, the one copy of its
// steps; a project's additions come by the command its last line runs, and `doc <skill>` prints
// both for a session with no skills. Structure and behaviour only, no wording.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DocError, SKILLS, SKILLS_DIR, knownRoles, roleDoc, skillExtras } from "./docs.ts";
import { sectionOf } from "../shared/headings.ts";
import { REASONS, ROLES } from "../sessions/request-store.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const file = (/** @type {string} */ name) => readFileSync(join(SKILLS_DIR, name, "SKILL.md"), "utf8");
/** @type {string} */ let root;
beforeAll(() => {
  root = tempDir("skills-");
  // The `risa` a skill's command runs: this checkout's doc command alone.
  const doc = fileURLToPath(new URL("./doc.ts", import.meta.url));
  writeFileSync(join(root, "risa"), `#!/usr/bin/env bash\nshift\nexec node "${doc}" "$@"\n`, { mode: 0o755 });
});
afterAll(() => removeTemp(root));

it("the plugin holds exactly the skills docs.ts names, and each is a role", () => {
  expect(readdirSync(SKILLS_DIR).sort()).toEqual([...SKILLS].sort());
  expect(knownRoles({})).toEqual(expect.arrayContaining(SKILLS));
});

describe.each(SKILLS)("the %s skill", (name) => {
  // Claude lists a skill by this frontmatter, and drops a whole skill whose command fails.
  it("is named by its folder and described", () => {
    const head = /^---\n([\s\S]*?)\n---\n/.exec(file(name))?.[1] ?? "";
    expect(head.split("\n")).toContain(`name: ${name}`);
    expect(head).toMatch(/^description: \S/m);
  });

  it("runs, as it opens, a command that brings the project's steps and never fails", () => {
    const commands = [...file(name).matchAll(/!`([^`]*)`/g)].map((m) => m[1] ?? "");
    expect(commands).toHaveLength(1);
    const run = (/** @type {string} */ additions) => {
      const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
      config.roles = { [name]: { additions } };
      writeFileSync(join(root, "risa.json"), JSON.stringify(config));
      return runGroup("bash", ["-c", commands[0] ?? ""], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, RISA_CONFIG: join(root, "risa.json"), PATH: `${root}:${process.env.PATH}` },
      });
    };
    writeFileSync(join(root, `${name}.md`), "- Feed the harbour seals first.\n");
    const found = run(`${name}.md`);
    expect(found.status, found.stderr).toBe(0);
    expect(found.stdout).toContain("harbour seals");
    const missing = run("missing.md");
    expect(missing.status).toBe(0);
    expect(missing.stdout).not.toContain("harbour seals");
    expect(missing.stderr).not.toBe("");
  });

  it("prints with doc as its own steps, then the project's, with no skill markup", () => {
    writeFileSync(join(root, `${name}.md`), "- Feed the harbour seals first.\n");
    const config = { roles: { [name]: { additions: `${name}.md` } } };
    const text = roleDoc(name, { config, root });
    expect(text).not.toContain("!`");
    expect(text.endsWith(skillExtras(name, { config, root }))).toBe(true);
    expect(skillExtras(name, { config, root })).toContain("harbour seals");
    expect(roleDoc(name, { config: {}, root })).not.toContain("harbour seals");
  });

  it("refuses a project's replacement, whole or as extras", () => {
    const config = { roles: { [name]: { replacement: `${name}.md` } } };
    expect(() => roleDoc(name, { config, root })).toThrow(DocError);
    expect(() => skillExtras(name, { config, root })).toThrow(DocError);
  });
});

it("the sessions skill gives the command that asks for each kind of session (RISA-5728)", () => {
  const text = file("sessions");
  for (const kind of ["backlog", ...ROLES])
    expect(text, kind).toMatch(new RegExp(`risa session request ${kind} <name>`));
  expect(text).toMatch(/risa hotfix <name> --open/);
  for (const flag of ["--interactive", "--now"]) expect(text).toContain(flag);
  const reasons = /--for ([a-z|]+)/.exec(text)?.[1] ?? "";
  expect(reasons.split("|").sort()).toEqual([...REASONS].sort());
});

// RISA-2482: a declared wait names its condition, which the command requires.
it("every wait the waits skill shows how to declare names a condition", () => {
  const watches = [...file("waits").matchAll(/job watch [^`]+/g)].map(([cmd]) => cmd);
  expect(watches.length).toBeGreaterThan(0);
  expect(watches.filter((cmd) => !/--(for|stop-for|stop-from)\b/.test(cmd))).toEqual([]);
});

// An item a fixes topic's session leaves untaken never stays triaged, or it restarts the topic (RISA-2759).
it("the wave skill gives each way out for an item a fixes topic doesn't take", () => {
  const part = sectionOf(file("wave"), "An item you don't take") ?? "";
  for (const said of ["waits=<id>", "`risa job watch`", "`status=dropped"]) expect(part).toContain(said);
  for (const heading of ["A fixes topic's wave", "A builder's fix topic"])
    expect(sectionOf(file("wave"), heading), heading).toContain("_An item you don't take_");
});

// A topic blocked by another's work declares the wait, with both names, and tells its own session (RISA-2293).
it("the waits skill has a blocked topic declare its wait on the commit", () => {
  const cmd = /`(risa job watch --for commit:<text> [^`]*)`/.exec(file("waits"))?.[1] ?? "";
  for (const flag of ["--tell orchestrator:<topic>", "--blocked", "--meanwhile"]) expect(cmd).toContain(flag);
});

// The Agent tool runs no shell, so a `$(…)` prompt would reach a slice's agent as text (RISA-1619).
it("the wave skill briefs a slice's agent by a file, never a command in its prompt", () => {
  const start = sectionOf(file("wave"), "Start the wave's slices") ?? "";
  expect(start).toContain("`risa prompt slice <topic> <n>`");
  expect(start).toMatch(/Save `risa prompt slice <topic> <n>` to a file/);
  expect(start).toMatch(/never `\$\(…\)`/);
});

// The lander's four states and its start, and no step of a wave among them (RISA-3385).
it("the wave skill answers each state the lander reads, and takes a wave only at `back`", () => {
  const part = sectionOf(file("wave"), "The lander") ?? "";
  const at = (/** @type {RegExp} */ state) =>
    part.split("\n").find((l) => l.startsWith("- ") && state.test(l)) ?? "";
  expect(part).toContain("`risa lander state <topic>`");
  expect(at(/`running` or `landing`/)).toMatch(/risa lander back <topic> --why/);
  expect(at(/`landed`.*no later wave/)).toMatch(/risa status-trim <topic>/);
  expect(at(/`landed` or no wave/)).toMatch(/risa lander start/);
  expect(at(/^- \W*`back`/)).not.toBe("");
  expect(part).toContain("`risa lander start <topic> --wave <n> --slices <n>:");
  for (const step of ["risa watch", "git merge"]) expect(part).not.toContain(step);
});

// A bare `coordinator` matches every project's on the account (RISA-2390), so a name is always qualified.
it.each(SKILLS)("the %s skill never sends to a bare role by SendMessage", (name) => {
  for (const line of file(name).split("\n"))
    expect(line).not.toMatch(/SendMessage (?:to )?(?:the )?`(?:coordinator|backlog)`/);
});

// A plain `prd list` reads the last fetched copy, which a planning session's can be far behind (RISA-2080).
it.each(["planning", "wave"])("the %s skill decides on a registry fetched first", (name) => {
  const lists = [...file(name).matchAll(/`risa backlog prd list[^`]*`/g)].map(([cmd]) => cmd);
  expect(lists.length).toBeGreaterThan(0);
  for (const cmd of lists) expect(cmd).toContain("--fetch");
});

it("the command refuses --extras for a role that is no skill", () => {
  const r = runGroup(
    process.execPath,
    [fileURLToPath(new URL("./doc.ts", import.meta.url)), "loop", "--extras"],
    { encoding: "utf8", env: { ...process.env, RISA_CONFIG: SAMPLE_CONFIG } },
  );
  expect(r.status).toBe(2);
  expect(r.stdout).toBe("");
});
