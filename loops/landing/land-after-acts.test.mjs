// The program of the steps past a merge (land-after-acts.ts), from a journal in the bytes an earlier
// release wrote: the ends a whole landing seldom reaches. loops/land-resume.test.mjs and
// loops/land-to-test.test.mjs run it through land.sh.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { branch, commit, config, git, repo, root, useLandRepo } from "../test-support/land-fixture.mjs";
import { runGroup } from "../test-support/test-temp.mjs";
import { LANDED_AS } from "./land-report.ts";

useLandRepo();

describe("the steps past a merge, from a journal", () => {
  const folder = () => join(root, "landing");
  const journal = () => join(folder(), "prd-throwaway-x.json");
  const report = () => join(repo, "to-test", "a-report.md");
  let tip = "";

  beforeEach(() => {
    branch({ "web/b.ts": "2" });
    tip = git("rev-parse", "prd/throwaway-x");
    git("merge", "-q", "--no-ff", "-m", "feat(throwaway-x): t", "prd/throwaway-x");
    mkdirSync(folder(), { recursive: true });
    writeFileSync(join(folder(), "body.md"), `# Landed: x\n\nas \`${LANDED_AS}\`\n`);
  });
  /** The journal of a local landing cut off at its mark step, as v0.45.0 wrote it, with FIELDS. */
  const cutOff = (fields = "") =>
    writeFileSync(
      journal(),
      `{"step":"mark","at":"2026-03-01T10:00:00.000Z","branch":"prd/throwaway-x","path":"local","tip":"${tip}","msg":"feat(throwaway-x): t","topic":"throwaway-x","number":"","url":"","wantToTest":"1","toTest":"${report()}","toTestStem":"","toTestBody":"${join(folder(), "body.md")}","changed":"web/b.ts","gateBase":"${tip}","gateRun":"77","pid":"1","closing":""${fields}}\n`,
    );
  const run = (...more) => {
    const out = join(root, "result");
    const words = {
      from: "mark",
      branch: "prd/throwaway-x",
      main: repo,
      loops: join(repo, ".loops"),
      trunk: "dev",
    };
    const paths = { worktree: "throwaway-x", "skeptic-dir": join(root, "skeptic"), "land-pid": "1", out };
    const args = Object.entries({ ...words, ...paths }).flatMap(([k, v]) => [`--${k}`, v]);
    const r = runGroup("node", [join(repo, "loops/landing/land-after-acts.ts"), ...args, ...more], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, RISA_NOTICES_DIR: join(root, "notices"), RISA_LANDING_DIR: folder() },
    });
    return { ...r, result: existsSync(out) ? readFileSync(out, "utf8") : "" };
  };

  it("finishes it: the report names the commit, the journal's record and the body go, exit 0", () => {
    cutOff();
    const r = run();
    expect(r.result, r.stderr).toBe("outcome=go\nexit_code=0\nstep=splits\n");
    expect(readFileSync(report(), "utf8")).toContain(`as \`${git("rev-parse", "--short", "dev")}\``);
    expect(existsSync(journal())).toBe(false);
    expect(existsSync(join(folder(), "body.md"))).toBe(false);
  });

  it("flakes that can't be filed: exit 5, the command to retry said and in the report, the rest done", () => {
    cutOff(',"gateFlakes":"1"');
    commit({ "ci/ci.mjs": "process.exit(1);\n" }, "a filing that fails");
    const r = run();
    expect(r.result, r.stderr).toContain("exit_code=5\n");
    const retry = `ci file prd/throwaway-x --base ${tip} --run 77`;
    expect(r.stderr).toContain(retry);
    expect(readFileSync(report(), "utf8")).toContain(retry);
    expect(existsSync(journal())).toBe(false);
  });

  it("a backlog whose config can't be read: said, nothing of it run, and the landing ends well", () => {
    cutOff();
    const asked = join(root, "asked");
    commit(
      {
        "loops/commands/backlog-front.ts": `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(asked)}, "1");\n`,
      },
      "a backlog that says it was asked",
    );
    const r = run("--backlog-config", "none");
    expect(r.result, r.stderr).toContain("exit_code=0\n");
    expect(existsSync(asked)).toBe(false);
    expect(r.stdout).not.toContain("done in the PRD registry");
  });

  it("a step that breaks is said and passed over: the landing is in", () => {
    cutOff();
    writeFileSync(journal(), readFileSync(journal(), "utf8").replace(join(folder(), "body.md"), folder()));
    const r = run();
    expect(r.result, r.stderr).toContain("exit_code=0\n");
    expect(r.stderr).toMatch(/warning: EISDIR.* \(ignored\)/);
    expect(r.stdout).toContain("notice posted: throwaway-x landed");
  });

  it("a journal whose record can't be removed: exit 3, said, and no next steps", () => {
    cutOff();
    writeFileSync(journal(), readFileSync(journal(), "utf8").replace('"web/b.ts"', '"package.json"'));
    // The install runs after the last step's record: it makes the folder read-only.
    const own = JSON.parse(readFileSync(config, "utf8"));
    own.commands.install = `chmod 500 '${folder()}'`;
    writeFileSync(config, JSON.stringify(own));
    try {
      const r = run();
      expect(r.result, r.stderr).toContain("exit_code=3\n");
      expect(r.stderr).toContain("the landing journal of prd/throwaway-x couldn't be dropped");
      expect(r.stdout).not.toContain("rm throwaway-x");
      expect(existsSync(journal())).toBe(true);
    } finally {
      chmodSync(folder(), 0o700);
    }
  });

  it("a journal it can't write is a refusal at that step, with the way on, nothing after it run", () => {
    cutOff();
    chmodSync(folder(), 0o500);
    try {
      const r = run();
      expect(r.result).toMatch(
        /^outcome=refuse\ncause=fence\nwhy=land: the landing journal of prd\/throwaway-x couldn't /,
      );
      expect(r.result).toContain("land --resume prd/throwaway-x");
      expect(r.result).toContain("step=mark\n");
      expect(existsSync(report())).toBe(false);
    } finally {
      chmodSync(folder(), 0o700);
    }
  });
});
