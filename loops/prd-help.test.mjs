// `prd.sh help` lists `report` and `research`, which bin/risa routes before prd.sh.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { makeRepo } from "./sample-project/repo.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const PRD_SH = new URL("./prd.sh", import.meta.url).pathname;

describe("prd.sh help", () => {
  const out = spawnSync("bash", [PRD_SH, "help"], { encoding: "utf8" }).stdout;
  it("prints a report line", () => {
    expect(out).toMatch(/^ {4}report "<what>"/m);
  });
  it("the review line names --reply (RISA-1596)", () => {
    expect(out).toMatch(/^ {4}review <topic\|branch> .*--reply <threadId> <text>/m);
  });
  it("prints a research line", () => {
    expect(out).toMatch(/^ {4}research list/m);
    expect(out).toMatch(/^ {4}research append <topic>/m);
  });
});

// `<command> --help` and an unknown command (RISA-1902), in a temp copy of this checkout
// whose account, lease and doc files are stubs that log their arguments to $STUB_LOG.
const HERE = fileURLToPath(new URL("..", import.meta.url));
const STUBS = {
  "loops/account.mjs": `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, "account " + process.argv.slice(2).join(" ") + "\\n");\n`,
  "loops/doc.mjs": `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, "doc " + process.argv.slice(2).join(" ") + "\\n");\n`,
  "loops/lease-run.sh": `#!/usr/bin/env bash\nprintf 'lease %s\\n' "$*" >>"$STUB_LOG"\n`,
};

/** A temp repo with this checkout's bin/, loops/, backlog/ and ci/, STUBS in place; its paths. */
function stubbed() {
  const root = realpathSync(testTempDir("prd-help-"));
  const repo = join(root, "repo");
  makeRepo(repo);
  for (const d of ["bin", "loops", "backlog", "ci"])
    cpSync(join(HERE, d), join(repo, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
  for (const [rel, text] of Object.entries(STUBS)) writeFileSync(join(repo, rel), text, { mode: 0o755 });
  const home = join(root, "home");
  mkdirSync(home);
  const log = join(root, "stub.log");
  writeFileSync(log, "");
  return { repo, home, log };
}

/** FILE (repo-relative) run with ARGS in F's repo: its code, stdout and stderr. */
function run(
  /** @type {ReturnType<typeof stubbed>} */ f,
  /** @type {string} */ file,
  /** @type {string[]} */ args,
) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));
  const r = runGroup("bash", [join(f.repo, file), ...args], {
    cwd: f.repo,
    encoding: "utf8",
    env: { ...env, HOME: f.home, RISA_MACHINE_CONFIG: "", RISA_NO_PIN: "1", STUB_LOG: f.log },
    limit: 30,
  });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
}

describe("prd.sh <command> --help and an unknown command", () => {
  it("account --help and lease --help print their usage lines and start nothing; doc gets --help itself", () => {
    const f = stubbed();
    const account = run(f, "loops/prd.sh", ["account", "--help"]);
    expect(account.status, account.err).toBe(0);
    expect(account.out).toMatch(/^ {4}account /);
    expect(account.out).not.toMatch(/^ {4}status /m);
    const lease = run(f, "loops/prd.sh", ["lease", "--help"]);
    expect(lease.status, lease.err).toBe(0);
    expect(lease.out).toMatch(/^ {4}lease run /);
    expect(readFileSync(f.log, "utf8")).toBe("");
    const doc = run(f, "loops/prd.sh", ["doc", "--help"]);
    expect(doc.status, doc.err).toBe(0);
    expect(readFileSync(f.log, "utf8")).toBe("doc --help\n");
  });

  it("an unknown command gets one line naming the nearest, through prd.sh and bin/risa", () => {
    const f = stubbed();
    for (const file of ["loops/prd.sh", "bin/risa"]) {
      const r = run(f, file, ["dco"]);
      expect(r.status).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toBe("risa: unknown command 'dco' (nearest: doc); risa help lists them\n");
    }
  });

  it("no word prints the usage, as help does", () => {
    const f = stubbed();
    const none = run(f, "loops/prd.sh", []);
    expect(none.status).toBe(0);
    expect(none.out).toBe(run(f, "loops/prd.sh", ["help"]).out);
    expect(none.out).toMatch(/^ {4}report "<what>"/m);
  });
});
