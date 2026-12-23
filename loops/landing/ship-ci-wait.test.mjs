// The ship's CI wait (chore-automation slice 6, RISA-1499): the pure refusal match and
// wait step, and runShip in this process over a throwaway project whose check hook
// refuses as ciVerdict does, with the run listing, sleep and clock injected. Every sha
// and project is fictional; nothing reads GitHub.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ciVerdict } from "../../release/ship.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { ciPending, waitForCi, waitStep } from "./ship-ci-wait.ts";
import { runShip as ship } from "./ship.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const SHA_A = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const SHA_B = "b2c3d4e5f60718293a4b5c6d7e8f901234567890";
const run = (sha, status, conclusion = "") => ({
  headSha: sha,
  status,
  conclusion,
  createdAt: "2026-11-28T10:00:00Z",
  workflowName: "CI",
});
/** ciVerdict's refusal for SHA with RUNS, as the ship hook prints it. */
const refusal = (runs, sha) => {
  const v = ciVerdict(runs, sha);
  if (v.ok) throw new Error("expected a refusal");
  return v.why;
};

describe("ciPending", () => {
  it("matches both of ciVerdict's pending texts, and nothing else", () => {
    expect(ciPending(`ship: ${refusal([], SHA_A)}`)).toBe(SHA_A.slice(0, 8));
    expect(ciPending(`ship: ${refusal([run(SHA_B, "in_progress")], SHA_B)}`)).toBe(SHA_B.slice(0, 8));
    expect(ciPending(refusal([run(SHA_A, "completed", "failure")], SHA_A))).toBeNull();
    expect(ciPending(refusal(null, SHA_A))).toBeNull();
    expect(ciPending("push refused\nexit 1")).toBeNull();
  });

  it("takes the last sha a tail names", () => {
    expect(ciPending(`${refusal([], SHA_A)}\n${refusal([], SHA_B)}`)).toBe(SHA_B.slice(0, 8));
  });
});

describe("waitStep", () => {
  const sha = SHA_A.slice(0, 8);
  const at = (min) => ({ sha, startedAt: 0, now: min * 60_000, limitMin: 60 });
  it("waits while a run on the sha is in progress, or none is there yet", () => {
    expect(waitStep({ runs: [run(SHA_A, "in_progress")], ...at(1) })).toBe("wait");
    expect(waitStep({ runs: [run(SHA_A, "completed", "success"), run(SHA_A, "queued")], ...at(1) })).toBe(
      "wait",
    );
    expect(waitStep({ runs: [], ...at(1) })).toBe("wait");
    expect(waitStep({ runs: null, ...at(1) })).toBe("wait");
    expect(waitStep({ runs: [run(SHA_B, "completed", "success")], ...at(1) })).toBe("wait");
  });

  it("is done on a completed run, green or red", () => {
    expect(waitStep({ runs: [run(SHA_A, "completed", "success")], ...at(1) })).toBe("done");
    expect(waitStep({ runs: [run(SHA_A, "completed", "failure")], ...at(1) })).toBe("done");
    expect(waitStep({ runs: [run(SHA_A, "completed", "failure")], ...at(90) })).toBe("done");
  });

  it("gives up past the limit", () => {
    expect(waitStep({ runs: [run(SHA_A, "in_progress")], ...at(59) })).toBe("wait");
    expect(waitStep({ runs: [run(SHA_A, "in_progress")], ...at(60) })).toBe("give-up");
  });
});

/** A clock that sleep moves on. */
const fakeClock = () => {
  let t = Date.parse("2026-11-28T10:00:00Z");
  return { now: () => t, sleep: async (ms) => void (t += ms) };
};

describe("waitForCi", () => {
  it("says it waits once, then each 5 min, and polls every 30 s", async () => {
    const clock = fakeClock();
    const lines = [];
    let polls = 0;
    const r = await waitForCi("a1b2c3d4", {
      ...clock,
      limitMin: 60,
      print: (l) => lines.push(l),
      listRuns: () => (++polls > 22 ? [run(SHA_A, "completed", "success")] : [run(SHA_A, "in_progress")]),
    });
    expect(r).toEqual({ step: "done", minutes: 11 });
    expect(lines).toEqual([
      "waiting for CI on a1b2c3d4",
      "still waiting for CI on a1b2c3d4 (5 min)",
      "still waiting for CI on a1b2c3d4 (10 min)",
    ]);
  });
});

/** The ship as its command starts it, no message expected. */
const runShip = (/** @type {string} */ version, /** @type {any} */ opts) =>
  ship(version, {
    ...opts,
    handed: { asker: "dispatch", urgentTopic: "fixes-urgent", cli: "", send: () => expect.unreachable() },
  });

describe("runShip's CI wait", () => {
  let repo, count, saved, cwd, out;

  /** The check hook: refuses with REFUSALS in turn (one a call), then passes. */
  const configure = (/** @type {string[]} */ refusals) => {
    writeFileSync(join(repo, "refusals"), refusals.join("\n") + (refusals.length ? "\n" : ""));
    const stub = join(repo, "check.sh");
    writeFileSync(
      stub,
      [
        `n=$(cat ${JSON.stringify(count)} 2>/dev/null || echo 0); n=$((n + 1)); echo $n > ${JSON.stringify(count)}`,
        `line=$(sed -n "\${n}p" ${JSON.stringify(join(repo, "refusals"))})`,
        'if [[ -n $line ]]; then echo "ship: $line" >&2; exit 1; fi',
        'echo "tip=fictional"',
        "",
      ].join("\n"),
    );
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    raw.hooks = { shipCheck: `bash ${stub}`, ship: "true" };
    writeFileSync(join(repo, "risa.json"), JSON.stringify(raw, null, 2));
  };
  const checks = () => (existsSync(count) ? Number(readFileSync(count, "utf8")) : 0);
  const record = (v) => JSON.parse(readFileSync(join(repo, "ships", `${v}.json`), "utf8"));
  const reports = () =>
    readdirSync(join(repo, "asks"))
      .filter((f) => /^a\d+\.json$/.test(f))
      .map((f) => JSON.parse(readFileSync(join(repo, "asks", f), "utf8")));

  beforeEach(() => {
    repo = testTempDir("ship-ci-wait-");
    count = join(repo, "count");
    execFileSync("git", ["init", "-q", repo]);
    saved = { ...process.env };
    Object.assign(process.env, {
      RISA_CONFIG: join(repo, "risa.json"),
      RISA_CONFIG_FOUND: "",
      RISA_SHIPS_DIR: join(repo, "ships"),
      RISA_ASKS_DIR: join(repo, "asks"),
      RISA_MAIN: repo,
    });
    cwd = process.cwd();
    process.chdir(repo);
    out = [];
    vi.spyOn(process.stdout, "write").mockImplementation((s) => (out.push(String(s)), true));
    vi.spyOn(process.stderr, "write").mockImplementation((s) => (out.push(String(s)), true));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  /** Runs listed for a sha: completed once its wait has polled twice. */
  const ciDeps = () => {
    const clock = fakeClock();
    const polled = [];
    const listRuns = (sha) => {
      polled.push(sha);
      const n = polled.filter((s) => s === sha).length;
      const full = [SHA_A, SHA_B].find((s) => s.startsWith(sha));
      return [run(full, n > 2 ? "completed" : "in_progress", n > 2 ? "success" : "")];
    };
    return { ...clock, listRuns, polled };
  };

  it("waits on each refused sha, reruns the phase and ships with both waits recorded", async () => {
    configure([refusal([run(SHA_A, "in_progress")], SHA_A), refusal([run(SHA_B, "in_progress")], SHA_B)]);
    const ci = ciDeps();
    const code = await runShip("1.2.3", { ci });
    expect(code, out.join("")).toBe(0);
    expect(checks()).toBe(3);
    const check = record("1.2.3").phases[0];
    expect(check).toMatchObject({ name: "check", ok: true });
    expect(check.facts).toEqual(["ci-wait=a1b2c3d4 (1 min)", "ci-wait=b2c3d4e5 (1 min)", "tip=fictional"]);
    expect(out.join("")).toContain("waiting for CI on a1b2c3d4\n");
    expect(out.join("")).toContain("waiting for CI on b2c3d4e5\n");
    expect(reports()[0].text).toContain("- check: ok: ci-wait=a1b2c3d4 (1 min), ci-wait=b2c3d4e5 (1 min)");
  });

  it("a second refusal on a sha it waited for fails the phase", async () => {
    const text = refusal([], SHA_A);
    configure([text, text]);
    const code = await runShip("1.2.3", { ci: ciDeps() });
    expect(code).toBe(1);
    expect(checks()).toBe(2);
    expect(record("1.2.3").phases[0]).toMatchObject({ ok: false, facts: ["ci-wait=a1b2c3d4 (1 min)"] });
  });

  it("gives up past --ci-wait, failing the phase with why", async () => {
    configure([refusal([run(SHA_A, "in_progress")], SHA_A)]);
    const clock = fakeClock();
    const code = await runShip("1.2.3", {
      ciWait: 2,
      ci: { ...clock, listRuns: () => [run(SHA_A, "in_progress")] },
    });
    expect(code).toBe(1);
    expect(checks()).toBe(1);
    const [check] = record("1.2.3").phases;
    expect(check.tail.at(-1)).toBe("CI on a1b2c3d4 didn't finish within 2 min");
    expect(reports()[0].text).toContain("  CI on a1b2c3d4 didn't finish within 2 min");
  });

  it("with --ci-wait 0 fails at once, as before the wait", async () => {
    configure([refusal([run(SHA_A, "in_progress")], SHA_A)]);
    const ci = ciDeps();
    const code = await runShip("1.2.3", { ciWait: 0, ci });
    expect(code).toBe(1);
    expect(checks()).toBe(1);
    expect(ci.polled).toEqual([]);
    expect(record("1.2.3").phases[0]).toMatchObject({ ok: false, facts: [] });
  });
});
