// A slice start's reads (start-read.ts) in one process and one store fetch (RISA-4554): a git
// first on the PATH logs each fetch in the store's clone.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { envOf, git, side, useQueueFixture } from "../../backlog/test-backlog-queue-fixture.mjs";
import { writePlans } from "../planning/plan-home.ts";
import { runGroup } from "../test-support/test-temp.mjs";

useQueueFixture("start-read-");

const START_READ = new URL("./start-read.ts", import.meta.url).pathname;

/** start-read.ts run in CWD, and how many times it fetched the store. */
const run = (/** @type {string[]} */ args, cwd = side.dir) => {
  const [bin, log] = [join(side.root, "t/bin"), join(side.root, "t/fetches")];
  mkdirSync(bin, { recursive: true });
  writeFileSync(log, "");
  const real = String(runGroup("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout).trim();
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\ncase "$*" in *clones/*" fetch "*) echo fetch >> '${log}' ;; esac\nexec '${real}' "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const env = envOf({ PATH: `${bin}${delimiter}${process.env.PATH}` });
  const r = runGroup("node", [START_READ, ...args], { cwd, encoding: "utf8", env });
  return {
    status: r.status,
    err: String(r.stderr),
    fetches: readFileSync(log, "utf8").match(/fetch/g)?.length ?? 0,
  };
};

describe("start-read.ts", () => {
  it("reads the plan, the rows and the items from one fetch, and pulls the plan with none", () => {
    writePlans(
      { name: "sample", inbox: { repo: side.remote, planning: true } },
      "garden",
      () => ({ plan: "# garden\n" }),
      "a plan",
      { env: { RISA_INBOX_STORE: join(side.root, "t/other-clones") }, log: () => {} },
    );
    const out = join(side.root, "t/out");
    mkdirSync(out);
    expect(run(["read", "garden", "--out", out])).toMatchObject({ status: 0, fetches: 1 });
    const json = (/** @type {string} */ f) => JSON.parse(readFileSync(join(out, f), "utf8"));
    expect(readFileSync(join(out, "plan.md"), "utf8")).toBe("# garden\n");
    expect(json("rows.json").find((/** @type {any} */ r) => r.topic === "garden").state).toBe("planned");
    expect(json("items.json").map((/** @type {any} */ i) => i.id)).toEqual(["B-2", "B-3"]);

    const wt = join(side.root, "t/wt");
    git(side.dir, "worktree", "add", "-q", "-b", "slice/garden/1", wt);
    expect(run(["pull", "garden", "--dir", wt])).toMatchObject({ status: 0, fetches: 0 });
    expect(existsSync(join(wt, "plans/garden-plan.md"))).toBe(true);
  });

  it("leaves out what it can't read: a repo topic's plan", () => {
    const out = join(side.root, "t/out");
    mkdirSync(out);
    writeFileSync(join(out, "plan.md"), "an earlier read's");
    expect(run(["read", "garden", "--out", out]).status).toBe(0);
    expect(existsSync(join(out, "plan.md"))).toBe(false);
    expect(existsSync(join(out, "rows.json"))).toBe(true);
  });
});
