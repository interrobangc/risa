// What the tests of build's prompts share: a throwaway repo on the fixture project's config, and the
// environment prompt.sh leaves a prompt's gatherers, which run in the test's own process.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runShort } from "../test-support/test-temp.mjs";

const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@t"];

export type PromptRepo = {
  root: string;
  main: string;
  env: Record<string, string>;
  git: (...args: string[]) => string;
  /** The environment naming the fixture's config edited, as NAME.json beside the repo. */
  configured: (name: string, edit: (config: Record<string, any>) => void) => { RISA_CONFIG: string };
};

/** FILES (path → text) in a repo of its own under the temp folder AT, with ROWS (topic → flags) in its registry. */
export function promptRepo(
  at: string,
  files: Record<string, string>,
  rows: Record<string, string> = {},
  env: Record<string, string | undefined> = process.env,
): PromptRepo {
  const root = realpathSync(at);
  const main = join(root, "main");
  const table = Object.entries(rows).map(([topic, flags]) => `| \`${topic}\` | ${flags} | — | — | notes |\n`);
  const all = {
    ...files,
    "plans/backlog.md": `# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n${table.join("")}\n## Items\n`,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(main, path)), { recursive: true });
    writeFileSync(join(main, path), text);
  }
  const git = (...args: string[]) => {
    const r = runShort("git", ["-C", main, ...IDENTITY, ...args], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.error?.message ?? r.stderr}`);
    return String(r.stdout).trim();
  };
  git("init", "-q", "-b", "dev");
  git("add", ".");
  git("commit", "-q", "--no-verify", "-m", "chore: init");
  // A machine of the `none` flavor, and the topic's items read already: a case names its own.
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [], flavor: "none" }));
  const items = join(root, "items.json");
  writeFileSync(items, "[]");
  return {
    root,
    main,
    git,
    env: {
      ...(env as Record<string, string>),
      RISA_MAIN: main,
      RISA_CONFIG: FIXTURE_CONFIG,
      RISA_MACHINE_CONFIG: machine,
      RISA_SLICE_ITEMS: items,
      RISA_WATCH_DIR: join(root, "watch"),
      RISA_JOBS_DIR: join(root, "jobs"),
    },
    configured: (name, edit) => {
      const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      edit(config);
      const file = join(root, `${name}.json`);
      writeFileSync(file, JSON.stringify(config));
      return { RISA_CONFIG: file };
    },
  };
}
