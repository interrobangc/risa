// The tender's prompt (prompt.sh tender, prompts/tender.md) against a throwaway repo
// with the scripts copied in, on the fixture project's config (RISA_CONFIG, from the
// test setup): its watch, each step and its mark, the
// report per act, the clerk's steps, the priorities, the never
// list, its questions (to the coordinator while one is live) and how it ends. Nothing
// here starts a session.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { tempDir } from "./test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
let root, main;
const prompt = (...args) =>
  spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], { cwd: main, encoding: "utf8" });

beforeAll(() => {
  root = realpathSync(tempDir("tender-prompt-"));
  main = join(root, "main");
  copyLoops(main, {
    roots: [
      "config/config.ts",
      "landing/cross.ts",
      "config/machine.ts",
      "sessions/persona-line.ts",
      "roles/doc.ts",
    ].map((f) => `loops/${f}`),
    extra: ["prompt.sh", "shared/lib.sh"],
  });
  cpSync(join(HERE, "prompts"), join(main, "loops/prompts"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  execFileSync("git", ["-C", main, "add", "."]);
  execFileSync("git", [
    "-C",
    main,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--no-verify",
    "-m",
    "init",
  ]);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("prompt.sh tender", () => {
  const text = () => {
    const r = prompt("tender");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return r.stdout;
  };

  it("names the watch, each step's command and its mark, and the report per act", () => {
    const t = text();
    expect(t).toMatch(/^You are the tender: a session whose only job is keeping the lanes moving\./);
    expect(t).toContain(`You're in the main checkout (${main}), on dev.`);
    for (const name of [
      "`pnpm prd tend --watch`",
      "`pnpm prd tend`",
      "`pnpm prd tend --mark <key> <mark>`",
      '`pnpm prd answer <id> "close it out"`',
      "`pnpm prd asks --to-user <id>`",
      "`pnpm prd dispatch --restart`",
      "`pnpm backlog prd move <topic>",
      '`pnpm prd ask --topic tender --report "',
      "`pnpm prd bye`",
      "`pnpm prd fleet prefs`",
      "docs/preferences.md",
      "SendMessage",
    ])
      expect(t, name).toContain(name);
    for (const mark of ["`nudged`", "`answered`", "`restarted`", "`handed`"]) expect(t, mark).toContain(mark);
    expect(t).toContain("start it again each time it exits");
  });

  it("says no AskUserQuestion, no --force, no rm of its own, never rotate it now, never rotate --self", () => {
    const t = text();
    expect(t).toContain("never use AskUserQuestion");
    expect(t).toContain("no `--force`");
    expect(t).toContain("no `rm` of your own (the close-out answer is the one route)");
    expect(t).toContain("never `rotate it now`");
    expect(t).toContain("no `pnpm prd rotate --self`");
    expect(t).toMatch(/Past your context limit, .*run `pnpm prd bye`/);
    expect(t).toContain("nothing in another project");
    expect(t).toContain("no answer to a question the dispatcher didn't ask");
    expect(t).toContain("never a running topic, never a hold lifted");
  });

  it("names the clerk's steps and the hand-over to the coordinator, with no report for them", () => {
    const t = text();
    for (const step of ["`to-coordinator`", "`file`", "`read`", "`ingest`"]) expect(t, step).toContain(step);
    for (const name of [
      "`pnpm prd asks --to-coordinator <id>`",
      "`pnpm prd report file <id> --prd <fix topic>`",
      "`pnpm backlog ingest`",
    ])
      expect(t, name).toContain(name);
    expect(t).toContain("(`to-coordinator`, `file`, `read` and `ingest` file no report)");
    expect(t).toContain("Triage of what it files is not yours");
    expect(t).toContain("talk to no one but the sessions you nudge and the coordinator");
    expect(t).toContain(
      "no commits of your own, and edit no file; the backlog commands below commit by themselves",
    );
    expect(t).toContain("no edit of backlog or registry rows beyond `prd move` and filing a report");
    expect(t).toContain("goes up, to the coordinator when one is live");
    expect(t).toContain("a report to file, inbox lines to ingest");
  });

  it("files a stopped or lost report at normal urgency and tells the coordinator, with the fallback", () => {
    const t = text();
    expect(t).toContain("the lower urgency when unsure, never an urgent topic yourself");
    expect(t).toMatch(
      /stopped or lost, file it at normal urgency and send the coordinator one line opening `The tender: `/,
    );
    expect(t).toMatch(/naming the item's id \(`pnpm prd message \S+ --to coordinator`\)/);
  });

  it("sends a question of its own to the live coordinator, else through ask", () => {
    const t = text();
    expect(t).toContain("`coordinator: live`");
    expect(t).toContain("`coordinator: none`");
    const live = t.split("\n").find((l) => l.startsWith("  - `coordinator: live`")) ?? "";
    expect(live).toContain("one message opening `The tender: `");
    expect(live).toMatch(/`pnpm prd message \S+ --to coordinator "<text>"`/);
    expect(live).toContain("ask the user nothing");
    expect(live).toContain("on a machine that isn't the home it arrives later");
    expect(live).toMatch(
      /one that fails, with any error \(`session is not active` included\), is never dropped: send the same text by that command/,
    );
    expect(t).not.toContain("travels by the store");
    const none = t.split("\n").find((l) => l.startsWith("  - `coordinator: none`")) ?? "";
    expect(none).toContain("goes through `pnpm prd ask --topic tender`");
    expect(none).toContain("`--waits` and `--blocks no`");
  });

  it("never allows AskUserQuestion nor rotate --self", () => {
    const t = text();
    expect(t.match(/AskUserQuestion/g)).toHaveLength(1);
    expect(t).toContain("never use AskUserQuestion");
    expect(t.match(/rotate --self/g)).toHaveLength(1);
    expect(t).toContain("no `pnpm prd rotate --self`");
  });

  it("takes no flavor line and no arguments", () => {
    const t = text();
    expect(t.trimEnd().split("\n").at(-1)).toBe(
      "Start the watch, then run `pnpm prd tend` and take what it lists.",
    );
    const r = prompt("tender", "extra");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("tender takes no topic or options");
  });
});
