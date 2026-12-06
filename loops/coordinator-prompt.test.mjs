// The coordinator's prompt (prompt.sh coordinator, prompts/coordinator.sh) against a
// throwaway repo with the scripts copied in, on the fixture project's config
// (RISA_CONFIG, from the test setup), and on the sample project's with
// roles.coordinator.additions set: its start, the mailbox, reports (left to a live tender), the
// tender's messages and hand-overs, self-healing,
// releases, notes, the never list, its questions and how it ends; and the backlog
// prompt's hotfix line (--by user on the user's ask). Nothing here starts a session.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderPrompts } from "./prompt-render.mjs";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { copyLoops } from "./test-loops-files.mjs";
import { tempDir } from "./test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
let root, main;
const prompt = (args, env = {}) =>
  spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });

beforeAll(() => {
  root = realpathSync(tempDir("coordinator-prompt-"));
  main = join(root, "main");
  mkdirSync(join(main, "loops"), { recursive: true });
  copyLoops(main, {
    roots: [
      "loops/config.mjs",
      "loops/is-main.mjs",
      "loops/cross.mjs",
      "loops/machine.mjs",
      "loops/flavor.mjs",
    ],
    extra: ["prompt.sh", "lib.sh"],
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

describe("prompt.sh coordinator", () => {
  const text = (env) => {
    const r = prompt(["coordinator"], env);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return r.stdout;
  };

  it("names the mailbox, notes, jobs, hotfix, ship, the report per act and bye", () => {
    const t = text();
    expect(t).toMatch(/^You are the coordinator of /);
    expect(t).toContain(`you're in the main checkout (${main}), on dev.`);
    for (const name of [
      "`pnpm prd messages --wait`",
      "`pnpm prd messages --done <id>`",
      "`pnpm prd coordinator --notes`",
      '`pnpm prd coordinator note "<text>"`',
      "`pnpm prd coordinator done <id>`",
      "`pnpm prd job list --mine`",
      "`pnpm prd hotfix <name> --open`",
      "`pnpm prd ship <version> --by user`",
      '`pnpm prd ask --topic coordinator --report "',
      "`pnpm prd bye`",
      "`pnpm backlog prd list --pending`",
      "`pnpm backlog prd move <topic>",
      "`pnpm prd status --short`",
      "`rotate it now`",
      "SendMessage",
      "`from the user (console)`",
    ])
      expect(t, name).toContain(name);
    expect(t).toContain("start it again each time it exits");
  });

  // RISA-1969: the user follows this tab but wants less of it.
  it("narrates one short line per act and runs the short form of each routine command", () => {
    const t = text();
    expect(t).toContain(
      "- **Narration:** one short line per act in this tab: what you did and the id you acted on (a message, an item, a job, a topic). Never restate a command's output, and no running commentary between tool calls.",
    );
    for (const short of [
      "`pnpm prd coordinator --notes`",
      "`pnpm prd job list --mine`",
      "`pnpm backlog prd list --pending`",
      "`pnpm prd status --short`",
      "`pnpm prd status | grep hotfix-`",
      "`pnpm prd messages --wait`",
    ])
      expect(t, short).toContain(short);
    for (const long of ["`pnpm backlog prd list`", "`pnpm prd status`"]) expect(t, long).not.toContain(long);
  });

  it("ships alone only an urgent fix's patch, passing --by coordinator, and tells the backlog session", () => {
    const t = text();
    for (const name of [
      "`pnpm prd ship <the next patch> --by coordinator --for <id>`",
      "a patch only, never a minor or major",
      "only where the project's ship hooks deploy to no staging or production",
      "message the backlog session when your ship starts and when it ends",
    ])
      expect(t, name).toContain(name);
  });

  // session-roles (RISA-2081, RISA-2082): the tag yes, chores and a task's questions.
  it("opens the ship task on a tag yes once none is open, chores as Sonnet tasks, and settles a task's question", () => {
    const t = text();
    const tasks = t.split("\n").find((l) => l.startsWith("- **Tasks**")) ?? "";
    for (const name of [
      "**A tag yes:** a dispatcher's message",
      "opens the ship task with the exact request line it carries",
      "no `ship-v<x-y-z>` request pending or just opened in `pnpm prd session requests`",
      "no `backlog-ship-` session in `pnpm prd status | grep backlog-ship-`",
      "with one open, file nothing",
      "a chore with known steps",
      "`pnpm prd session request task <name> --brief <file> --model sonnet`",
      "**A task's off-path question**",
      "is yours to settle",
      "when code must change, open a hotfix",
      "`pnpm prd hotfix <name> --open` with no `--model`",
    ])
      expect(tasks, name).toContain(name);
  });

  it("passes --by user to a hotfix only on the user's own ask (RISA-1599)", () => {
    const t = text();
    expect(t).toContain(
      "On the user's own ask, add `--by user` (`pnpm prd hotfix <name> --open --by user`), so it works to their word; with no ask of theirs, leave it.",
    );
  });

  it("files reports with the backlog session's rule text", () => {
    const t = text();
    expect(t).toContain("- **Reports** (a message opening `Report (<kind>) from <session> in <project>`");
    expect(t).toContain("`pnpm backlog similar <what>`");
    expect(t).toContain('is forwarded with `pnpm prd report "<what>" --risa');
  });

  it("leaves reports to a live tender and files the ones that reach it", () => {
    const t = text();
    expect(t).toContain("file the reports the tender leaves");
    expect(t).toContain("the tender files them while it is live: they are kept from your mailbox");
    expect(t).toContain("`pnpm prd messages` says how many it holds");
    expect(t).toContain("One that reaches you is one the tender left for 30 minutes, or there is no tender");
    expect(t).toContain("`pnpm backlog similar` comes first as ever");
    expect(t).toContain('"no undone message" from `pnpm prd messages --done <id>` means the tender took it');
    expect(t).toContain('is forwarded with `pnpm prd report "<what>" --risa');
  });

  it("answers or passes on the tender's hand-overs and reads its messages as a peer's", () => {
    const t = text();
    expect(t).toContain("- **The tender's messages** (each opens `The tender: `");
    expect(t).toContain('`pnpm prd answer <id> "<option>"`');
    expect(t).toContain("`pnpm prd asks --to-user <id>`");
    expect(t).toContain("It reaches the user by itself 15 minutes after the hand-over");
    expect(t).toContain("is a peer's: decide, heal or call a hotfix");
    expect(t).toContain("the tender's and the dispatcher's reports, and the tender's hand-overs");
    expect(t.indexOf("- **The mailbox:**")).toBeLessThan(t.indexOf("- **The tender's messages**"));
    expect(t.indexOf("- **The tender's messages**")).toBeLessThan(t.indexOf("- **Reports**"));
  });

  it("says never AskUserQuestion, never rotate --self, and names the never list", () => {
    const t = text();
    expect(t).toContain("Never use AskUserQuestion");
    expect(t).toContain("no `pnpm prd rotate --self`");
    for (const word of [
      "dropped work",
      "discarded commits or branches",
      "a forced step",
      "data changed in place",
      "money",
      "a new dependency",
      "a release whose hooks deploy to staging or production",
      "another project's work",
      "never lift a hold",
      "Never a hold lifted, never a start of your own",
    ])
      expect(t, word).toContain(word);
    expect(t).toContain("never wait on it in the foreground");
  });

  it("sends its own questions past a skeptic and through ask, on its own topic", () => {
    const t = text();
    expect(t).toContain("goes past a skeptic and through `pnpm prd ask`");
    expect(t).toContain("`pnpm prd prompt skeptic ask --evidence <file>`");
    expect(t).toContain("--topic coordinator --question");
    expect(t).not.toContain("<topic> --question");
    expect(t).toContain("Pass `--defaults` on it");
    expect(t).toContain("send no PushNotification for it");
  });

  it("names no additions file unless the config sets one", () => {
    expect(text()).not.toContain("adds rules of its own");
    const config = join(root, "risa.json");
    const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    sample.roles.coordinator = { additions: "handbook/roles/coordinator.md" };
    writeFileSync(config, JSON.stringify(sample, null, 2));
    const t = text({ RISA_CONFIG: config });
    expect(t).toContain("This project adds rules of its own: read handbook/roles/coordinator.md first.");
    expect(t).toContain("`risa coordinator --notes`");
  });

  it("takes no flavor line and no arguments", () => {
    const t = text();
    expect(t.trimEnd().split("\n").at(-1)).toBe(
      "Run `pnpm prd coordinator --notes`, re-attach your jobs, settle each undone message from `pnpm prd messages`, then start the mailbox watch.",
    );
    const r = prompt(["coordinator", "extra"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("coordinator takes no topic or options");
  });
});

describe("prompt.sh backlog's hotfix line", () => {
  it("passes --by user to a hotfix only on the user's own ask (RISA-1599)", () => {
    const out = renderPrompts(SAMPLE_CONFIG, { cases: [["backlog"]] });
    expect(out).toMatch(/^===== backlog \(exit 0\)\n/);
    const line = out.split("\n").find((l) => l.startsWith("- You're in the main checkout")) ?? "";
    expect(line).toContain(
      "A code fix is a hotfix session: while a coordinator is live, the coordinator opens it (_The coordinator_, below); with none, `risa hotfix <name> --open`",
    );
    expect(line).toContain(
      "adding `--by user` on the user's own ask (`risa hotfix <name> --open --by user`), so it works to their word; with no ask of theirs, leave it.",
    );
  }, 60_000);
});
