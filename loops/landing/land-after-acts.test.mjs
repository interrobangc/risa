// The program of the steps past a merge (land-after-acts.ts), from a journal in the bytes an earlier
// release wrote: the ends a whole landing seldom reaches. loops/land-resume.test.mjs and
// loops/land-to-test.test.mjs run it through land.sh.
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  GH_CI,
  branch,
  commit,
  config,
  git,
  repo,
  root,
  useLandHub,
  useLandRepo,
} from "../test-support/land-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { lineWith } from "../test-support/line-with.ts";
import { runGroup } from "../test-support/test-temp.mjs";
import { journalOf } from "./journal-store.ts";
import { MAYBE_OWN } from "../../ci/ci-file.mjs";
import { loadConfig } from "../config/config.ts";
import { LANDED_AS, reportBody } from "./land-report.ts";
import { quarantineLines } from "./quarantine-drop.ts";

// A landing's limit: a case that lands runs near the default even on an idle machine.
vi.setConfig({ testTimeout: scaledWait(3 * BASE.testTimeout) });
useLandRepo();
const QUARANTINE = loadConfig().config.paths.quarantine;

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
  const prd = () => JSON.parse(readFileSync(config, "utf8")).tool.prd;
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
      env: {
        ...process.env,
        RISA_NOTICES_DIR: join(root, "notices"),
        RISA_LANDING_DIR: folder(),
      },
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
    const facts = { topic: "throwaway-x", branch: "prd/throwaway-x", trunk: "dev", path: "local", url: "" };
    const words = { subject: "t", heading: "", at: "", commits: "", check: "green", tier: "", verdicts: "" };
    const lists = { items: null, changed: ["web/b.ts"], tries: [], notes: [], next: ["then: rm it"] };
    writeFileSync(
      join(folder(), "body.md"),
      reportBody({ ...facts, ...words, ...lists, forced: false, unreviewed: false }),
    );
    commit({ "ci/ci.mjs": "process.exit(1);\n" }, "a filing that fails");
    const r = run();
    expect(r.result, r.stderr).toContain("exit_code=5\n");
    const retry = `ci file prd/throwaway-x --sha ${tip} --base ${tip} --run 77`;
    expect(r.stderr).toContain(retry);
    const last = readFileSync(report(), "utf8").split("## After landing\n\n")[1];
    expect(last?.trimEnd().split("\n")).toEqual(["- then: rm it", lineWith(`\`${prd()} ${retry}\``)]);
    expect(existsSync(journal())).toBe(false);
  });

  it("a filed flake that may be the branch's own is in the report, the filing's other lines aren't (RISA-4133)", () => {
    cutOff(',"gateFlakes":"1"');
    const own = `${MAYBE_OWN}web/b.test.ts: opens: it imports web/b.ts`;
    const says = `console.log("  filed X-1");\nconsole.log(${JSON.stringify(own)});\n`;
    commit({ "ci/ci.mjs": says }, "a filing that names the branch's file");
    const r = run();
    expect(r.result, r.stderr).toContain("exit_code=0\n");
    expect(r.stdout).toContain(own);
    const text = readFileSync(report(), "utf8");
    expect(text).toContain(`- ${own.trim()}`);
    expect(text).not.toContain("filed X-1");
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
    expect(r.stdout).not.toEqual(lineWith("PRD registry"));
  });

  it("CodeRabbit's findings are filed by a PR's landing where the project names a topic, and a failure is passed over (RISA-4756)", () => {
    commit(
      {
        "loops/landing/coderabbit-timing.ts":
          'console.log(process.argv.slice(2).join(" "));\nconsole.error("no answer");\nprocess.exit(1);\n',
      },
      "a filing that fails",
    );
    const lands = () => {
      cutOff();
      writeFileSync(journal(), readFileSync(journal(), "utf8").replace('"path":"local"', '"path":"pr"'));
      const r = run("--from", "splits");
      expect(r.result, r.stderr).toContain("exit_code=0\n");
      return r;
    };
    expect(lands().stdout).not.toContain("CodeRabbit");
    const was = readFileSync(config, "utf8");
    writeFileSync(config, JSON.stringify({ ...JSON.parse(was), codeRabbit: { topic: "sample-findings" } }));
    try {
      const r = lands();
      expect(r.stdout).toContain("CodeRabbit: findings --file");
      expect(r.stderr).toContain("weren't all filed (no answer)");
    } finally {
      writeFileSync(config, was);
    }
  });

  it("a step that breaks is said and passed over: the landing is in", () => {
    cutOff();
    writeFileSync(journal(), readFileSync(journal(), "utf8").replace(join(folder(), "body.md"), folder()));
    const r = run();
    expect(r.result, r.stderr).toContain("exit_code=0\n");
    expect(r.stderr).toMatch(/warning: .*EISDIR.* \(ignored\)/);
    expect(r.stdout).toContain(report());
    expect(r.stdout).toEqual(lineWith("notice", "throwaway-x", "landed"));
  });

  it("a report whose copy for the store can't be made goes to the checkout's file", () => {
    cutOff();
    const stem = "2026-03-01-1000-throwaway-x";
    const text = readFileSync(journal(), "utf8");
    writeFileSync(
      journal(),
      text.replace(`"toTest":"${report()}","toTestStem":""`, `"toTest":"","toTestStem":"${stem}"`),
    );
    mkdirSync(join(folder(), "body.landed.md"));
    const r = run();
    expect(r.result, r.stderr).toContain("exit_code=0\n");
    expect(r.stdout).toContain("EISDIR");
    const file = join(repo, "to-test", `${stem}.md`);
    expect(r.stdout).toContain(file);
    expect(readFileSync(file, "utf8")).toContain(`as \`${git("rev-parse", "--short", "dev")}\``);
  });

  it("a failed install that says nothing adds no line of its own", () => {
    cutOff();
    writeFileSync(journal(), readFileSync(journal(), "utf8").replace('"web/b.ts"', '"package.json"'));
    const own = JSON.parse(readFileSync(config, "utf8"));
    own.commands.install = "exit 4";
    writeFileSync(config, JSON.stringify(own));
    const r = run();
    expect(r.result, r.stderr).toContain("exit_code=0\n");
    expect(r.stdout).toEqual(lineWith("`exit 4`", repo));
    expect(r.stdout.split("\n")).not.toContain("  ");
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
      expect(r.stderr).toEqual(lineWith("journal", "prd/throwaway-x"));
      expect(r.stdout).not.toContain("rm throwaway-x");
      expect(existsSync(journal())).toBe(true);
    } finally {
      chmodSync(folder(), 0o700);
    }
  });

  it("an install whose pipeline fails has failed, though its last command didn't: its log stays", () => {
    cutOff();
    writeFileSync(journal(), readFileSync(journal(), "utf8").replace('"web/b.ts"', '"package.json"'));
    const own = JSON.parse(readFileSync(config, "utf8"));
    own.commands.install = "{ echo out of date; false; } | cat";
    writeFileSync(config, JSON.stringify(own));
    const r = run();
    expect(r.result, r.stderr).toContain("exit_code=0\n");
    expect(r.stdout).toEqual(lineWith("install", /\bfailed\b/, "risa-land-install.log"));
    expect(readFileSync(join(repo, ".git", "risa-land-install.log"), "utf8")).toBe("out of date\n");
  });

  it("asks for the trunk's one CI run owed for landings a check stood in for, and again where it couldn't (RISA-6077)", ({
    onTestFinished,
  }) => {
    // The stub GitHub starts a run on a pushed ci/ ref.
    writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {} }));
    vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
    vi.stubEnv("GH_CI", join(root, "gh-ci.mjs"));
    vi.stubEnv("GH_CI_FIXTURE", join(root, "fixture.json"));
    onTestFinished(() => void vi.unstubAllEnvs());
    const log = process.env.RISA_RUN_LOG;
    const events = () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    const stood = { kind: "land-local", branch: "prd/lamp", tier: "unit", run: "12" };
    for (const e of [stood, { kind: "land-end", branch: "prd/lamp", landed: true }])
      appendFileSync(log, `${JSON.stringify(e)}\n`);
    const asked = () => events().filter((e) => e.kind === "land-local-run");
    // The first with no origin to push to.
    const url = git("remote", "get-url", "origin");
    git("remote", "set-url", "origin", join(root, "nowhere.git"));
    cutOff();
    const none = run();
    expect(none.result, none.stderr).toContain("exit_code=0\n");
    expect(none.stdout).toEqual(lineWith("prd/lamp", "ci run unit --ref dev"));
    expect(asked()).toEqual([]);
    git("remote", "set-url", "origin", url);
    git("push", "-q", "origin", "dev");
    cutOff();
    const said = run();
    expect(said.stdout, said.stderr).toEqual(lineWith("prd/lamp", "asked for a CI run of dev at unit"));
    expect(asked()).toMatchObject([{ tier: "unit" }]);
    cutOff();
    expect(run().stdout).not.toContain("prd/lamp");
  });

  describe("the project's own command after a landing (RISA-4755)", () => {
    const ran = () => join(root, "landed-args");
    /** The steps run again with COMMAND as the hook. */
    const landed = (command) => {
      cutOff();
      const own = JSON.parse(readFileSync(config, "utf8"));
      own.hooks = { ...own.hooks, landed: command };
      writeFileSync(config, JSON.stringify(own));
      const r = run();
      expect(r.result, r.stderr).toContain("exit_code=0\n");
      return r;
    };
    const keeps = () => `f() { printf '%s\\n' "$@" > "${ran()}"; }; f`;

    it("runs, told the branch, the commit and the trunk", () => {
      landed(keeps());
      expect(readFileSync(ran(), "utf8").trim().split("\n")).toEqual([
        ...["prd/throwaway-x", git("rev-parse", "dev"), "dev"],
      ]);
    });

    it("one that fails is said with its words, and in the report; the landing stands", () => {
      const r = landed("echo no such table >&2; exit 3 #");
      expect(r.stderr).toMatch(/hooks\.landed\b.*\bexit 3\b.*no such table/);
      expect(readFileSync(report(), "utf8")).toMatch(/hooks\.landed\b.*\bexit 3\b/);
      expect(existsSync(journal())).toBe(false);
    });

    it("isn't run in a main checkout off the trunk, which is said", () => {
      git("checkout", "-q", "-b", "elsewhere");
      expect(landed(keeps()).stderr).toMatch(/hooks\.landed\b.*isn't on dev/);
      expect(existsSync(ran())).toBe(false);
    });
  });

  it("restarts no service for a landing of docs alone (RISA-5117)", () => {
    // A service opted in that the project has not: the restart's request, once made, says so. The fixture
    // sets the variable back.
    const services = { web: { restartOnLand: true } };
    writeFileSync(join(root, "services.json"), JSON.stringify({ repos: [{ path: repo, services }] }));
    process.env.RISA_SERVICES_CONFIG = join(root, "services.json");
    const asked = /^service-landed: /m;
    cutOff();
    expect(run().stdout).toMatch(asked);
    cutOff();
    writeFileSync(journal(), readFileSync(journal(), "utf8").replace("web/b.ts", "docs/guide.md"));
    const docs = run();
    expect(docs.result, docs.stderr).toContain("exit_code=0\n");
    expect(docs.stdout).not.toMatch(asked);
  });

  describe("the main checkout's install", () => {
    const log = () => join(repo, ".git", "risa-land-install.log");
    /** The steps run again with COMMAND as the install, CHANGED what the landing changed. */
    const install = (command, changed = "pnpm-lock.yaml") => {
      cutOff();
      writeFileSync(journal(), readFileSync(journal(), "utf8").replace("web/b.ts", changed));
      const own = JSON.parse(readFileSync(config, "utf8"));
      own.commands.install = command;
      writeFileSync(config, JSON.stringify(own));
      const r = run();
      expect(r.result, r.stderr).toContain("exit_code=0\n");
      return r.stdout;
    };

    it("two failed ones leave one log in the git dir, the second's, and a passing one leaves none", () => {
      for (const n of ["1", "2"])
        expect(install(`{ echo run ${n}; echo why ${n} >&2; exit 1; }`)).toEqual(
          lineWith(/\bfailed\b/, log()),
        );
      expect(readdirSync(join(repo, ".git")).filter((f) => f.includes("install"))).toEqual([
        "risa-land-install.log",
      ]);
      expect(readFileSync(log(), "utf8")).toBe("run 2\nwhy 2\n");
      const passed = install("echo fine");
      expect(passed).toEqual(lineWith("installed", "echo fine"));
      expect(passed).not.toContain(log());
      expect(existsSync(log())).toBe(false);
    });

    // RISA-1947: `true` exits 0 having installed nothing.
    it("a no-op says nothing was installed, and no changed dependency says nothing", () => {
      const said = install("true");
      expect(said).toEqual(lineWith("commands.install", "`true`"));
      expect(said).not.toContain(log());
      expect(existsSync(log())).toBe(false);
      expect(install("true", "src/app.js")).not.toContain("commands.install");
    });
  });

  it("dev-sync brings a tree whose backlog this program can't load: the topic is still marked done", () => {
    commit(
      {
        "loops/commands/backlog-front.ts": `const [a, b] = process.argv.slice(2);
if (a === "prd") console.log(b === "list" ? '[{"topic":"throwaway-x","flags":[],"hot":[]}]' : "");
else console.log('[{"id":"B-1","status":"landed"}]');
`,
      },
      "a backlog with the topic's row",
    );
    git("checkout", "-q", "prd/throwaway-x");
    tip = commit(
      {
        "plans/throwaway-x-plan.md":
          "# Plan: X\n\n## Status\n\n| Slice | Wave | State | Merge |\n| - | - | - | - |\n| 1 | 1 | merged | abc |\n",
      },
      "its plan",
    );
    git("checkout", "-q", "dev");
    git("merge", "-q", "--no-ff", "-m", "feat(throwaway-x): t", "prd/throwaway-x");
    const before = git("rev-parse", "dev");
    commit({ "backlog/door.ts": "throw new Error('from after the sync');\n" }, "another tree");
    git("push", "-q", "origin", "dev");
    git("reset", "-q", "--hard", before);
    cutOff();
    writeFileSync(journal(), readFileSync(journal(), "utf8").replace('"path":"local"', '"path":"pr"'));
    const r = run();
    expect(r.result, r.stderr).toContain("exit_code=0\n");
    expect(git("rev-parse", "dev")).toBe(git("rev-parse", "origin/dev"));
    expect(r.stdout, r.stderr).toEqual(lineWith(/^Marked\b/, "throwaway-x", "done"));
  });

  describe("of a project with a private store", () => {
    useLandHub();
    /** cutOff's record, where this project's journal is. */
    const cutOffOnHub = () => {
      cutOff();
      const { step, at: _at, branch: of, ...fields } = JSON.parse(readFileSync(journal(), "utf8"));
      rmSync(journal());
      journalOf({ config: JSON.parse(readFileSync(config, "utf8")) }).step(of, step, fields);
    };
    /** The builder's worktree holding the file STATE, its plan's; what the steps, run again, say of it. */
    const ranWith = (state, flags = ["builder"]) => {
      const raw = JSON.parse(readFileSync(config, "utf8"));
      writeFileSync(
        config,
        JSON.stringify({ ...raw, inbox: { repo: "example/inbox", ...raw.inbox, planning: true } }),
      );
      const plan =
        "# Plan: X\\n\\n## Status\\n\\n| Slice | Wave | State | Merge |\\n| - | - | - | - |\\n| 1 | 1 | merged | abc |";
      commit(
        {
          "loops/commands/backlog-front.ts": `import { existsSync } from "node:fs";
const [a, b] = process.argv.slice(2);
if (a === "plans" && b === "show") console.log("${plan}");
else if (a === "plans" && existsSync(process.argv[process.argv.indexOf("--dir") + 1] + "/unread")) { console.error("no store"); process.exit(1); }
else if (a === "plans") console.log(existsSync(process.argv[process.argv.indexOf("--dir") + 1] + "/edited") ? "unsaved: plan" : "saved");
else if (a === "prd") console.log(b === "list" ? '[{"topic":"throwaway-x","flags":${JSON.stringify(flags)},"hot":[]}]' : "");
else console.log('[{"id":"B-1","status":"landed"}]');
`,
        },
        "a backlog with the topic's row and plan",
      );
      const home = join(repo, ".loops", "throwaway-x");
      mkdirSync(home, { recursive: true });
      if (state) writeFileSync(join(home, state), "");
      cutOffOnHub();
      return run();
    };
    // A case each: every run is a dozen node starts and hub calls (RISA-5966).
    it("a plan edited in the builder's worktree and not saved: the topic isn't marked done, and why is said", () => {
      const r = ranWith("edited");
      expect(r.stdout, r.stderr).not.toEqual(lineWith(/^Marked\b/, "throwaway-x"));
      expect(r.stdout).toContain("flags=builder,done");
    });
    it("a plan there that can't be read: the topic isn't marked done, and why is said", () => {
      const r = ranWith("unread");
      expect(r.stdout, r.stderr).toEqual(lineWith("throwaway-x", "no store"));
      expect(r.stdout).not.toEqual(lineWith(/^Marked\b/, "throwaway-x"));
    });
    it("a topic on hold keeps its hold and isn't marked done, and that is said (RISA-6159)", () => {
      const r = ranWith(null, ["builder", "hold"]);
      expect(r.stdout, r.stderr).toEqual(lineWith("throwaway-x", "on hold"));
      expect(r.stdout).not.toEqual(lineWith(/^Marked\b/, "throwaway-x"));
    });
    it("a plan there that is saved: the topic is marked done", () => {
      const r = ranWith(null);
      expect(r.stdout, r.stderr).toEqual(lineWith(/^Marked\b/, "throwaway-x", "done"));
    });
  });

  // RISA-6347: what becomes of each line is the filing's (ci/ci-file.test.mjs).
  it("the quarantine's lines of the files it changed or moved away are handed to the filing, and one that left is reported", () => {
    const asked = join(root, "asked");
    const gone = [{ id: "B-4", file: "web/b.ts", name: "opens", detail: "gone", noted: true }];
    commit(
      {
        "loops/commands/backlog-front.ts": `import { appendFileSync, readFileSync } from "node:fs";
if (process.argv[2] === "ci-file") {
  appendFileSync(${JSON.stringify(asked)}, JSON.stringify({ words: process.argv.slice(3), ...JSON.parse(readFileSync(0, "utf8")) }));
  console.log(${JSON.stringify(JSON.stringify({ gone, unjudged: [], pushed: true }))});
}
`,
        [QUARANTINE]: "web/b.ts\topens\tB-4\nweb/b.ts\tcloses\tB-5\nweb/moved.ts\tmoves\tB-6\n",
      },
      "a list, and a filing that says what it was asked",
    );
    const own = JSON.parse(readFileSync(config, "utf8"));
    own.hooks = { ...own.hooks, quarantineCheck: "true" };
    writeFileSync(config, JSON.stringify(own));
    cutOff();
    const r = run();
    expect(r.result, r.stderr).toContain("exit_code=0\n");
    expect(JSON.parse(readFileSync(asked, "utf8"))).toEqual({
      words: ["--push"],
      findings: [],
      landed: ["web/b.ts", "web/moved.ts"],
    });
    expect(readFileSync(report(), "utf8")).toEqual(lineWith("B-4", QUARANTINE, "web/b.ts"));

    // A list with no line of its files asks nothing.
    rmSync(asked);
    commit({ [QUARANTINE]: "web/c.ts\topens\tB-4\n", "web/c.ts": "1" }, "a list of another's");
    cutOff();
    expect(run().result).toContain("exit_code=0\n");
    expect(existsSync(asked)).toBe(false);
  });

  it("a quarantine list that comes with dev-sync is read then", async () => {
    const d = { main: repo, topic: "x", trunk: "dev", closing: "B-1", list: "ci/late-list.txt" };
    const lines = await quarantineLines(d);
    expect(lines.owed()).toBe(false);
    commit({ [d.list]: "web/a.test.ts\tflaky\tB-1\nweb/b.test.ts\tflaky\tB-2\n" }, "the first list");
    expect(lines.owed()).toBe(true);
    lines.drop("commit");
    expect(readFileSync(join(repo, d.list), "utf8")).toBe("web/b.test.ts\tflaky\tB-2\n");
  });

  it("a journal it can't write is a refusal at that step, with the way on, nothing after it run", () => {
    cutOff();
    chmodSync(folder(), 0o500);
    try {
      const r = run();
      expect(r.result).toMatch(/^outcome=refuse\ncause=fence\nwhy=land: .*\bjournal\b.*prd\/throwaway-x\b/);
      expect(r.result).toContain("land --resume prd/throwaway-x");
      expect(r.result).toContain("step=mark\n");
      expect(existsSync(report())).toBe(false);
    } finally {
      chmodSync(folder(), 0o700);
    }
  });
});
