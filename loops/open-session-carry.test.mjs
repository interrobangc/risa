// The first message of a reopened orchestrator or planner (RISA-1303): on
// 2026-11-30, after a terminal restart, three orchestrators reopened with a bare
// --continue sat at a stale "background command didn't finish" notification for 25
// minutes. Every session is now a background one (RISA-4083): a resumed prd or plan
// session gets the carry-on prompt with --carry-on, else its resume prompt; a hotfix its
// own prompt. A fresh session and a live headless attach are as before.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import "./test-support/config-fixture.mjs";
import { carryOnPrompt, chooseCommand, chooseFor } from "./sessions/open-choice.ts";
import { openFacts } from "./commands/open-front.ts";
import { projectFolder } from "./test-support/transcripts.ts";
import { testTempDir } from "./test-support/test-temp.mjs";

const WRAP = "/o/loops/sessions/session.sh";
const W = `cd /w/.loops/t && ${WRAP} prd-t`;
/** A prompt as the command quotes it (sh's single quotes). */
const q = (/** @type {string} */ s) => `'${s.replace(/'/g, `'\\''`)}'`;
const REOPEN = /reopened after it stopped .*stale: do not wait on it\./;

const choose = (/** @type {any} */ over = {}) =>
  chooseCommand({
    dir: "/w/.loops/t",
    branch: "prd/t",
    runThrough: false,
    record: { managed: true, ended: "2026-11-30T00:00:00Z" },
    wrapper: WRAP,
    ...over,
  });

describe("the reopen line", () => {
  it("is carryOnPrompt without the usage limit: the stale note, then the same reconcile as the carry-on prompt", () => {
    const prd = carryOnPrompt("prd", "t", { usageLimit: false });
    expect(prd).toMatch(REOPEN);
    expect(prd).not.toMatch(/usage limit/);
    expect(prd).toMatch(
      /stale: do not wait on it\. Run `[^`]* messages` once for mail left undone; new mail arrives by itself\./,
    );
    expect(carryOnPrompt("plan", "u", { usageLimit: false })).not.toMatch(/ messages`/);
    expect(prd).toMatch(/land --resume <branch>.*Reconcile your plan's _Status_ with git/);
    expect(carryOnPrompt("plan", "u", { usageLimit: false })).toMatch(
      /stale: do not wait on it\. Check what you had written against git .*the plan for u/,
    );
    // The usage-limit prompt is the default, unchanged.
    expect(carryOnPrompt("prd", "t")).toBe(carryOnPrompt("prd", "t", { usageLimit: true }));
    expect(carryOnPrompt("prd", "t")).toMatch(/^This session stopped on a usage limit/);
  });
});

describe("a resumed prd or plan session gets a first message", () => {
  it("a dead headless one resumes with a prompt: the resume prompt, or the carry-on prompt with --carry-on", () => {
    const record = { headless: "true", sessionId: "s-1", configDir: "/acct", managed: true };
    const dead = { live: false, configDir: "/acct", transcript: true };
    const resume = choose({ record, headless: dead });
    expect(resume).toMatchObject({
      mode: "resume",
      command: `cd /w/.loops/t && ${WRAP} prd-t --headless --resume --managed -- "$(/o/loops/prompt.sh orchestrator t --resume)"`,
    });
    expect(choose({ record, headless: dead, carryOn: true }).command).toBe(
      `cd /w/.loops/t && ${WRAP} prd-t --headless --resume --managed -- ${q(carryOnPrompt("prd", "t"))}`,
    );
  });
});

describe("unchanged", () => {
  it("a fresh session keeps its resume prompt, with or without --carry-on", () => {
    const fresh = `${W} --managed --headless -- --model opus --permission-mode auto --remote-control prd-t "$(/o/loops/prompt.sh orchestrator t --resume)"`;
    expect(choose().command).toBe(fresh);
    expect(choose({ carryOn: true }).command).toBe(fresh);
    expect(choose({ record: { managed: true, rotating: true } })).toMatchObject({
      mode: "fresh",
      command: fresh,
    });
  });

  it("a hotfix resumes with its own prompt, never the carry-on prompt", () => {
    const hot = (/** @type {any} */ over) =>
      choose({ dir: "/w/hotfix-x", branch: "hotfix/x", record: { model: "sonnet" }, ...over }).command;
    const fresh = `cd /w/hotfix-x && ${WRAP} hotfix-x --headless -- --model sonnet --permission-mode auto --remote-control hotfix-x "$(/o/loops/prompt.sh hotfix x)"`;
    expect(hot({})).toBe(fresh);
    expect(hot({ carryOn: true })).toBe(fresh);
    const record = { model: "sonnet", headless: "true", sessionId: "s-2", configDir: "/acct" };
    const dead = { live: false, configDir: "/acct", transcript: true };
    const resumed = `cd /w/hotfix-x && ${WRAP} hotfix-x --headless --resume -- "$(/o/loops/prompt.sh hotfix x)"`;
    expect(hot({ record, headless: dead })).toBe(resumed);
    expect(hot({ record, headless: dead, carryOn: true })).toBe(resumed);
  });

  it("a live headless session is attached to, with nothing sent", () => {
    const line = "CLAUDE_CONFIG_DIR=/acct claude attach s1";
    const c = choose({
      record: { headless: "true", sessionId: "s-1", configDir: "/acct" },
      headless: { live: true, configDir: "/acct", transcript: true, attachLine: line },
    });
    expect(c).toMatchObject({ mode: "attach", command: line });
  });
});

describe("chooseFor on a real worktree", () => {
  it("starts a dead tab-era prd session fresh in the background, a saved conversation or not, with its resume prompt", () => {
    const root = testTempDir("open-carry-");
    const main = join(root, "repo");
    const git = (/** @type {string[]} */ ...a) =>
      execFileSync("git", ["-C", main, ...a], { encoding: "utf8" });
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    git("-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "init");
    const dir = join(main, ".loops", "t");
    git("worktree", "add", "-q", "-b", "prd/t", dir);
    const sessions = join(root, "sessions");
    mkdirSync(sessions);
    writeFileSync(
      join(sessions, "prd-t.json"),
      JSON.stringify({ pid: 1, managed: true, ended: "2026-11-30T00:00:00Z" }),
    );
    const projects = join(root, "projects");
    mkdirSync(join(projects, projectFolder(dir)), { recursive: true });
    writeFileSync(join(projects, projectFolder(dir), "0b5e-session.jsonl"), '{"type":"user"}\n');

    const c = chooseFor(dir, openFacts, projects, sessions);
    expect(c.mode).toBe("fresh");
    expect(c.headless).toBe(true);
    expect(c.command).toMatch(
      / prd-t --managed --headless -- --model opus --permission-mode auto --remote-control prd-t "\$\(.*prompt\.sh orchestrator t --resume\)"$/,
    );
    expect(chooseFor(dir, openFacts, projects, sessions, { carryOn: true }).command).toBe(c.command);
  });
});
