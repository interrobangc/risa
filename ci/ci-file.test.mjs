// `ci zone-file` against a finished item: a landed or dropped item whose fix the
// tested commit lacks takes the run as a note; one whose fix is in it is a new failure.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { quarantineCheckHook } from "../loops/config/hooks.ts";
import { runShort, testTempDir } from "../loops/test-support/test-temp.mjs";

import { splitAgainstDev } from "./ci-blame.mjs";
import { fileFlakes, fileZoneVerdict } from "./ci-file.mjs";
import { EXIT } from "./ci-io.mjs";
import { UNCHECKED_LINE, applyFindings, checkResult, heldBy, refusedNote, staleNote } from "./filing.mjs";
import { findingKey, keyMark } from "./finding-key.mjs";
import { MAX_NOTE } from "./findings.mjs";
import { buildVerdict } from "./write-verdict.mjs";

const TESTED = "c".repeat(40);
const FIX = "f".repeat(40);
const ZONE = "Pacific/Auckland";
const FILE = "src/a.browser.test.tsx";
const KEY = findingKey({ file: FILE, name: `second zone ${ZONE}` });
const verdict = { commit: TESTED, secondZone: { zone: ZONE, mode: "report", files: [FILE] } };

/**
 * A backlog of one finished item for the zone's file, filed through fileZoneVerdict.
 * @param {{ status: string, commit?: string }} old
 * @param {string[]} fixesIn the fix commits the tested commit contains
 */
function file(old, fixesIn) {
  const b = { items: [{ id: "X-1", title: "old", notes: `${keyMark(KEY)} first`, ...old }] };
  /** @type {{ item: string, commit: string }[]} */ const asked = [];
  const write = {
    add: (/** @type {any} */ f) => {
      const item = { id: `X-${b.items.length + 1}`, title: f.title, status: "triaged", notes: f.note };
      b.items.push(item);
      return item;
    },
    note: (/** @type {any} */ item, /** @type {string} */ text) => {
      item.notes += `\n${text}`;
    },
    hasFix: (/** @type {any} */ item, /** @type {string} */ commit) => {
      asked.push({ item: item.id, commit });
      return fixesIn.includes(item.commit);
    },
  };
  /** @type {string[]} */ const lines = [];
  const io = /** @type {any} */ ({
    log: (/** @type {string} */ line) => lines.push(line),
    fileFindings: (/** @type {any[]} */ findings) => applyFindings(b, null, findings, write),
  });
  const code = fileZoneVerdict(verdict, { url: "https://ci.example/run/7" }, io);
  return { b, code, lines, asked };
}

describe("zone filing on a finished item", () => {
  it("notes a landed item whose fix the tested commit lacks", () => {
    const { b, code, lines, asked } = file({ status: "landed", commit: FIX }, []);
    expect(code).toBe(EXIT.green);
    expect(b.items).toHaveLength(1);
    expect(b.items[0]?.notes).toContain("https://ci.example/run/7");
    expect(b.items[0]?.notes).toContain("Its fix isn't in the tested commit.");
    expect(asked).toEqual([{ item: "X-1", commit: TESTED }]);
    expect(lines).toEqual(["  on X-1"]);
  });

  it("files a new item, naming the old, when the fix is in the tested commit", () => {
    const { b, lines } = file({ status: "landed", commit: FIX }, [FIX]);
    expect(b.items).toHaveLength(2);
    expect(b.items[0]?.notes).toBe(`${keyMark(KEY)} first`);
    expect(b.items[1]?.notes).toContain(keyMark(KEY));
    expect(b.items[1]?.notes).toContain("Fails again with X-1's fix in.");
    expect(lines).toEqual(["  filed X-2"]);
  });

  it("notes a dropped item, which has no fix", () => {
    const { b, asked } = file({ status: "dropped" }, []);
    expect(b.items).toHaveLength(1);
    expect(b.items[0]?.notes).toContain("[ci-zone cccccccc]");
    expect(asked).toEqual([]);
  });

  it("writes nothing new on a rerun of the same commit", () => {
    const { b } = file({ status: "landed", commit: FIX }, []);
    const wrote = () => {
      throw new Error("wrote on a rerun");
    };
    const io = /** @type {any} */ ({
      log: () => {},
      fileFindings: (/** @type {any[]} */ f) =>
        applyFindings(b, null, f, { add: wrote, note: wrote, hasFix: () => false }),
    });
    expect(fileZoneVerdict(verdict, { url: "https://ci.example/run/7" }, io)).toBe(EXIT.green);
  });
});

describe("a flake whose item a running topic holds (RISA-2658)", () => {
  const LIST = "ci/quarantine.txt";
  const topicOf = (/** @type {string} */ b) => /^(?:prd|slice)\/([^/]+)/.exec(b)?.[1] ?? "";
  const rows = [
    { topic: "fixes-test", hot: ["ci/"], state: "running" },
    { topic: "other", hot: ["loops/"], state: "running" },
    { topic: "fixes-idle", hot: ["ci/"], state: "idle" },
    { topic: "fixes-planned", hot: ["ci/"], state: "planned" },
  ];
  const finding = {
    key: findingKey({ file: "a/b.test.mjs", name: "b works" }),
    title: "flaky",
    prd: "fixes-test",
    note: "flaked",
    quarantine: { file: "a/b.test.mjs", name: "b works" },
  };
  /** @param {string} owner */
  const apply = (owner) => {
    const item = {
      id: "X-1",
      title: "t",
      status: "in-progress",
      owner,
      notes: `${keyMark(finding.key)} first`,
    };
    const write = {
      add: () => {
        throw new Error("filed a second item");
      },
      note: (/** @type {any} */ it, /** @type {string} */ text) => {
        it.notes += `\n${text}`;
      },
      held: (/** @type {any} */ it) => heldBy(it, rows, LIST, topicOf),
    };
    return { item, out: applyFindings({ items: [item] }, "# list\n", [finding], write) };
  };

  it("writes no quarantine line and notes the item instead, once", () => {
    const { item, out } = apply("prd/fixes-test");
    expect(out.quarantine).toBe("# list\n");
    expect(out.held).toEqual([expect.objectContaining({ id: "X-1", topic: "fixes-test" })]);
    expect(item.notes).toContain("fixes-test is running");
  });

  it("still quarantines a test whose item is claimed by a topic not holding the list, or by none", () => {
    for (const owner of ["prd/other", "", "someone"])
      expect(apply(owner).out.quarantine).toContain("a/b.test.mjs\tb works\tX-1");
  });

  it("quarantines a flake whose item an idle or planned topic claims though its row names the list hot (RISA-3735)", () => {
    for (const owner of ["prd/fixes-idle", "slice/fixes-planned/3"]) {
      const { item, out } = apply(owner);
      expect(out.quarantine).toContain("a/b.test.mjs\tb works\tX-1");
      expect(out.held ?? []).toEqual([]);
      expect(item.notes).not.toContain("is running");
    }
  });

  it("still holds for a running topic's slice branch", () => {
    expect(apply("slice/fixes-test/9").out.quarantine).toBe("# list\n");
  });
});

describe("command names", () => {
  it("names no literal `prd <command>` in ci-file.mjs: a message uses the configured command", () => {
    const src = readFileSync(new URL("./ci-file.mjs", import.meta.url), "utf8");
    expect(src).not.toMatch(/\b(prd|risa) [a-z]/);
  });
});

// RISA-1110: blame and ci file fetch and read the config's trunk, not dev by name.
describe("the trunk blame and ci file read", () => {
  // The sample project's trunk is main; the fixture project's (the tests' default) is dev.
  const MAIN_CONFIG = new URL("../loops/sample-project/risa.json", import.meta.url).pathname;
  afterEach(() => void vi.unstubAllEnvs());

  /** An io whose git fetch succeeds or fails, whose refs are unknown, and whose run 9 has a flake. */
  function fake(fetchOk = true) {
    /** @type {string[]} */ const calls = [];
    /** @type {string[]} */ const lines = [];
    const flaky = {
      version: 1,
      commit: TESTED,
      tier: "unit",
      kind: "flake",
      flaky: [{ job: "unit", file: FILE }],
    };
    const io = /** @type {any} */ ({
      git: (/** @type {string[]} */ args) => {
        calls.push(args.join(" "));
        return { ok: args[0] === "fetch" ? fetchOk : false, out: "" };
      },
      gh: (/** @type {string[]} */ args) => {
        writeFileSync(join(args[args.indexOf("--dir") + 1] ?? "", "verdict.json"), JSON.stringify(flaky));
        return { ok: true, out: "" };
      },
      log: (/** @type {string} */ line) => lines.push(line),
    });
    return { io, calls, lines };
  }
  const split = (/** @type {any} */ io) =>
    splitAgainstDev(
      {
        branch: "slice/t/5",
        verdict: { kind: "file" },
        run: null,
        waitMin: 1,
        file: () => new Map(),
        onCompared: () => {},
      },
      io,
    );

  it("blame fetches origin main and reads refs/remotes/origin/main when the trunk is main", async () => {
    vi.stubEnv("RISA_CONFIG", MAIN_CONFIG);
    const { io, calls } = fake();
    expect(await split(io)).toBe("no origin/main");
    expect(calls).toEqual([
      "fetch --quiet origin main",
      "rev-parse --verify --quiet refs/remotes/origin/main^{commit}",
    ]);
  });

  it("a failed fetch says it could not fetch main", async () => {
    vi.stubEnv("RISA_CONFIG", MAIN_CONFIG);
    expect(await split(fake(false).io)).toBe("could not fetch main");
  });

  it("keeps dev when the trunk is dev", async () => {
    const { io, calls } = fake();
    expect(await split(io)).toBe("no origin/dev");
    expect(calls).toEqual([
      "fetch --quiet origin dev",
      "rev-parse --verify --quiet refs/remotes/origin/dev^{commit}",
    ]);
    expect(await split(fake(false).io)).toBe("could not fetch dev");
  });

  it("ci file fetches the trunk and diffs against origin/main", () => {
    vi.stubEnv("RISA_CONFIG", MAIN_CONFIG);
    const { io, calls, lines } = fake();
    expect(fileFlakes({ branch: "slice/t/5", sha: TESTED, runId: "9" }, io)).toBe(EXIT.unknown);
    expect(calls).toEqual([
      "fetch --quiet origin main",
      `diff --name-only refs/remotes/origin/main...${TESTED}`,
    ]);
    const failed = fake(false);
    fileFlakes({ branch: "slice/t/5", sha: TESTED, runId: "9" }, failed.io);
    expect(failed.lines).toEqual(["verdict: unknown (could not fetch main)"]);
    expect(lines).toEqual(["verdict: unknown (could not read what the branch changed)"]);
  });
});

// RISA-1843: a flake's note held only a cut message, so a plan guessed the wrong test.
describe("a flake's note", () => {
  const NAME = "places > keeps the order of 26 places";
  const MESSAGE = "AssertionError: expected [ { …(26) } ] to match object [ { place: 'a' } ]";
  const DIFF = `- Expected\n+ Received\n${Array.from({ length: 200 }, (_, i) => `-   place: "p${i}"`).join("\n")}`;
  const URL_ = "https://ci.example/run/46820238659";

  /** The note `ci file` files for run 9, whose verdict comes from a report with the given diff. */
  function noteFor(/** @type {string} */ diff) {
    const verdict = buildVerdict({
      commit: TESTED,
      runId: "9",
      tier: "slice",
      jobs: ["unit"],
      outcome: "failure",
      report: {
        testResults: [
          {
            name: FILE,
            status: "failed",
            assertionResults: [
              { fullName: NAME, status: "failed", failureDetails: [{ message: MESSAGE, diff }] },
            ],
          },
        ],
      },
      rerun: {
        testResults: [
          { name: FILE, status: "passed", assertionResults: [{ fullName: NAME, status: "passed" }] },
        ],
      },
    });
    /** @type {any[]} */ const filed = [];
    const io = /** @type {any} */ ({
      git: () => ({ ok: true, out: "" }),
      gh: (/** @type {string[]} */ args) => {
        if (args[0] === "run" && args[1] === "view") return { ok: true, out: JSON.stringify({ url: URL_ }) };
        writeFileSync(join(args[args.indexOf("--dir") + 1] ?? "", "verdict.json"), JSON.stringify(verdict));
        return { ok: true, out: "" };
      },
      log: () => {},
      fileFindings: (/** @type {any[]} */ findings) => {
        filed.push(...findings);
        return { filed: [], removed: [], pushed: true };
      },
    });
    fileFlakes({ branch: "slice/t/5", sha: TESTED, base: "b".repeat(40), runId: "9", noPush: true }, io);
    expect(filed).toHaveLength(1);
    return /** @type {string} */ (filed[0].note);
  }

  it("leads with the test's file and name, keeps the message, and cuts only the diff's tail", () => {
    const note = noteFor(DIFF);
    expect(note.startsWith(`${FILE}: ${NAME}: `)).toBe(true);
    expect(note.length).toBeLessThanOrEqual(MAX_NOTE);
    expect(note).toContain(`First failure: ${MESSAGE} Diff: - Expected + Received - place: "p0"`);
    expect(note).not.toContain('"p199"');
    expect(note).toMatch(/ … \(cut \d+ characters; the whole failure is in .+\)$/);
  });

  it("keeps a short diff whole, with no cut line", () => {
    const note = noteFor("- 1\n+ 2");
    expect(note).toContain(`First failure: ${MESSAGE} Diff: - 1 + 2`);
    expect(note).not.toContain("(cut ");
  });
});

// RISA-2702: `ci file` listed an entry the project's own stale-entry check refused, so its
// unit step failed every run. The filing now runs that check (hooks.quarantineCheck) on a
// scratch tree of the trunk with the would-be entry, and lists nothing it refuses.
describe("a new quarantine entry and the project's stale-entry check", () => {
  const LIST = "# flakes\n";
  const TEST = "src/b.test.ts";

  // The project's own check, in the scratch tree: each listed test's own title is in its file.
  const CHECK = `cd "$1" || exit 2
grep -v '^#' quarantine.txt | while IFS=$'\\t' read -r f n _; do
  grep -qF "\\"\${n##* }\\"" "$f" 2>/dev/null || { echo "stale: $f $n"; exit 1; }
done
`;

  /**
   * A throwaway project whose trunk (dev) has TEST and LIST, HOOK its quarantineCheck (null:
   * none); OFF_TRUNK checks out a branch without TEST. Its env (RISA_CONFIG).
   * @param {{ hook?: string | null, list?: string, offTrunk?: boolean }} [o]
   */
  function project({ hook = "bash check.sh", list = LIST, offTrunk = false } = {}) {
    const repo = testTempDir("quarantine-check-");
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, TEST), `describe("b", () => { it("works", () => {}); });\n`);
    writeFileSync(join(repo, "quarantine.txt"), list);
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    raw.hooks = hook ? { quarantineCheck: hook } : {};
    writeFileSync(join(repo, "check.sh"), CHECK);
    writeFileSync(join(repo, "risa.json"), JSON.stringify(raw));
    const git = (/** @type {string[]} */ ...a) =>
      runShort("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.test", ...a]);
    git("init", "-q", "-b", "dev");
    git("add", ".");
    git("commit", "-q", "--no-verify", "-m", "init");
    if (offTrunk) {
      git("checkout", "-q", "-b", "topic");
      git("rm", "-q", TEST);
      git("commit", "-q", "--no-verify", "-m", "drop");
    }
    return {
      repo,
      list,
      env: { ...process.env, RISA_CONFIG: join(repo, "risa.json"), RISA_MACHINE_CONFIG: "" },
    };
  }

  /** `ci file` of one flake naming NAME, on P's list, its backlog's write checking through the hook on the trunk. */
  function fileOne(/** @type {string} */ name, /** @type {ReturnType<typeof project>} */ p) {
    /** @type {any[]} */ const items = [];
    const write = {
      add: (/** @type {any} */ f) => {
        const item = { id: `X-${items.length + 1}`, title: f.title, status: "triaged", notes: f.note };
        items.push(item);
        return item;
      },
      note: (/** @type {any} */ item, /** @type {string} */ text) => {
        item.notes += `\n${text}`;
      },
      check: (/** @type {string} */ text) =>
        checkResult(
          quarantineCheckHook(text, { repo: p.repo, ref: "dev", rel: "quarantine.txt", env: p.env }),
        ),
    };
    const finding = {
      key: findingKey({ file: TEST, name }),
      title: "flaky",
      prd: "fixes-test",
      note: "flaky on main",
      quarantine: { file: TEST, name },
    };
    /** @type {any} */ let out = null;
    /** @type {string[]} */ const lines = [];
    const io = /** @type {any} */ ({
      git: () => ({ ok: true, out: "" }),
      gh: (/** @type {string[]} */ args) => {
        if (args[1] === "view") return { ok: false, out: "" };
        const flaky = {
          version: 1,
          commit: TESTED,
          tier: "unit",
          kind: "flake",
          flaky: [{ job: "unit", file: TEST, name }],
        };
        writeFileSync(join(args[args.indexOf("--dir") + 1] ?? "", "verdict.json"), JSON.stringify(flaky));
        return { ok: true, out: "" };
      },
      log: (/** @type {string} */ line) => lines.push(line),
      flakeTopic: () => "fixes-test",
      fileFindings: () => {
        out = applyFindings({ items }, p.list, [finding], write);
        return { ...out, pushed: null };
      },
    });
    fileFlakes({ branch: "main", sha: TESTED, base: "b".repeat(40), runId: "9", noPush: true }, io);
    return { out, items, lines };
  }

  it("lists nothing the check refuses, noting the item, and the run prints the check's cause", () => {
    const { out, items, lines } = fileOne("b mends", project());
    expect(out.quarantine).toBe(LIST);
    expect(out.refused).toMatchObject([{ id: "X-1", file: TEST, name: "b mends" }]);
    expect(items[0]?.notes).toContain(refusedNote({ file: TEST, name: "b mends" }));
    expect(lines.some((l) => l.includes("not quarantined") && l.includes(`stale: ${TEST} b mends`))).toBe(
      true,
    );
    expect(lines).not.toContain(UNCHECKED_LINE);
  });

  it("lists an entry the check accepts on the trunk, whatever the checkout's HEAD", () => {
    const { out, items, lines } = fileOne("b works", project({ offTrunk: true }));
    expect(out.quarantine).toBe(`${LIST}${TEST}\tb works\tX-1\n`);
    expect(out.refused).toEqual([]);
    expect(items[0]?.notes).not.toContain("Not quarantined");
    expect(lines).not.toContain(UNCHECKED_LINE);
  });

  it("leaves the entry off with no note when the check can't run, and says why", () => {
    const { out, items, lines } = fileOne("b works", project({ hook: "no-such-quarantine-check" }));
    expect(out.quarantine).toBe(LIST);
    expect(out.refused).toEqual([]);
    expect(out.failed).toMatchObject([{ id: "X-1", file: TEST, name: "b works" }]);
    expect(items[0]?.notes).not.toContain("Not quarantined");
    expect(lines.some((l) => l.includes("failed to run") && l.includes("not found"))).toBe(true);
  });

  it("checks a new entry alone when the list is already stale", () => {
    const list = `${LIST}${TEST}\tb gone\tB-9\n`;
    const good = fileOne("b works", project({ list }));
    expect(good.out.quarantine).toBe(`${list}${TEST}\tb works\tX-1\n`);
    expect(good.lines.some((l) => l.includes("already fails") && l.includes("b gone"))).toBe(true);
    const bad = fileOne("b mends", project({ list }));
    expect(bad.out.quarantine).toBe(list);
    expect(bad.out.refused).toMatchObject([{ name: "b mends" }]);
  });

  // RISA-6347: the trunk listed a test after a branch's last sync, and the branch had renamed it.
  describe("after a landing that changed a listed test's file", () => {
    const gone = `${TEST}\tb gone\tX-1`;
    const works = `${TEST}\tb works\tX-1`;
    const other = `src/other.test.ts\tc gone\tX-2`;
    const list = `${LIST}${gone}\n${works}\n${other}\n`;
    const judge = (/** @type {ReturnType<typeof project>} */ p, landed = [TEST]) => {
      const items = ["X-1", "X-2"].map((id) => ({ id, title: "flaky", status: "triaged", notes: "" }));
      const out = applyFindings({ items }, p.list, [], {
        add: () => expect.unreachable("nothing is filed"),
        note: (item, text) => void (item.notes += text),
        check: (text) =>
          checkResult(
            quarantineCheckHook(text, { repo: p.repo, ref: "dev", rel: "quarantine.txt", env: p.env }),
          ),
        landed,
      });
      return { out, notes: items.map((i) => i.notes) };
    };

    it("the entry that names no test there leaves, its item noted; every other one stays", () => {
      const { out, notes } = judge(project({ list }));
      expect(out.quarantine).toBe(`${LIST}${works}\n${other}\n`);
      const left = { id: "X-1", file: TEST, name: "b gone", detail: `stale: ${TEST} b gone` };
      expect(out.gone).toEqual([{ ...left, noted: true }]);
      expect(out.unjudged).toEqual([]);
      expect(notes).toEqual([staleNote(left), ""]);
    });

    it("an entry whose item nobody knows leaves too, and says it has no note", () => {
      const { out, notes } = judge(project({ list: `${LIST}${TEST}\tb gone\tX-9\n` }));
      expect(out.quarantine).toBe(LIST);
      expect(out.gone).toMatchObject([{ id: "X-9", noted: false }]);
      expect(notes).toEqual(["", ""]);
    });

    it.each([
      ["can't run", "no-such-quarantine-check", "not found"],
      ["refuses a list with no entry", "echo broken; false", "broken"],
    ])("a check that %s drops nothing, and that is said", (_what, hook, why) => {
      const { out, notes } = judge(project({ list, hook }));
      expect(out.quarantine).toBe(list);
      expect(out.gone).toEqual([]);
      expect(out.unjudged.map((u) => [u.name, u.detail.includes(why)])).toEqual([
        ["b gone", true],
        ["b works", true],
      ]);
      expect(notes).toEqual(["", ""]);
    });
  });

  it("lists the entry with no check configured, and says none ran", () => {
    const { out, lines } = fileOne("b mends", project({ hook: null }));
    expect(out.quarantine).toBe(`${LIST}${TEST}\tb mends\tX-1\n`);
    expect(out.unchecked).toBe(true);
    expect(lines.filter((l) => l === UNCHECKED_LINE)).toHaveLength(1);
  });
});
