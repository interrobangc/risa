// The tender's prompt (prompt.sh tender, prompts/tender.sh) against a throwaway repo
// with the scripts copied in, on the fixture project's config (RISA_CONFIG, from the
// test setup): its watch, each step and its mark, the report per act, the priorities,
// the never list, its questions and how it ends. Nothing here starts a session.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HERE = new URL(".", import.meta.url).pathname;
let root, main;
const prompt = (...args) =>
  spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], { cwd: main, encoding: "utf8" });

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tender-prompt-")));
  main = join(root, "main");
  mkdirSync(join(main, "loops"), { recursive: true });
  for (const f of [
    "prompt.sh",
    "lib.sh",
    "config.mjs",
    "is-main.mjs",
    "cross.mjs",
    "machine.mjs",
    "flavor.mjs",
  ])
    copyFileSync(join(HERE, f), join(main, "loops", f));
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

  it("sends its own questions past a skeptic and through ask, on its own topic", () => {
    const t = text();
    expect(t).toContain("goes past a skeptic and through `pnpm prd ask`");
    expect(t).toContain("`pnpm prd prompt skeptic ask --evidence <file>`");
    expect(t).toContain("--topic tender --question");
    expect(t).not.toContain("<topic> --question");
    expect(t).toContain("send no PushNotification for it");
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
