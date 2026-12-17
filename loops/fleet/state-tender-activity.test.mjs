// The state tender's activity facts (state-tender.ts tenderFacts): one `activity` fact
// per session of each configured repo, keyed `<project>/<name>`, and a repo whose scan
// throws dropping only its own rows, and one whose config won't load publishing null limits. The repos, sessions and machine are fictional.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { limitsFor } from "../sessions/context.ts";
import { repoActivity, tenderFacts } from "./state-tender.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const T0 = Date.parse("2026-12-01T09:00:00.000Z");

/** An activityRows row for NAME. */
const ROW = (name, state) => ({
  name,
  pid: 4300,
  label: null,
  state,
  since: "2026-12-01T08:59:00.000Z",
  userAt: null,
  commands: [{ text: "pnpm test", startedAt: "2026-12-01T08:59:30.000Z", background: false }],
  subagents: [],
  jobs: [{ id: "j1", name: "slice check", state: "running", startedAt: "2026-12-01T08:58:00.000Z" }],
});

/** A home with two repo checkouts, `sample` and `other`, on the machine config. */
function machineWithTwoRepos() {
  const home = testTempDir("state-tender-activity-");
  const repos = ["sample", "other"].map((p) => {
    const path = join(home, p);
    mkdirSync(path);
    return { path };
  });
  return { home, machine: { path: join(home, "machine.json"), repos } };
}

/** One tenderFacts pass over MACHINE: every fact, OPTS over the defaults. */
const pass = (home, machine, opts) =>
  tenderFacts({
    env: { HOME: home },
    machine,
    now: T0,
    sessions: () => [],
    accounts: () => [],
    log: () => {},
    ...opts,
  });

const facts = (home, machine, activity, log = () => {}) =>
  pass(home, machine, { activity, log }).filter((f) => f.kind === "activity");

describe("tenderFacts activity", () => {
  it("gives one fact per session in each repo, keyed <project>/<name>", () => {
    const { home, machine } = machineWithTwoRepos();
    const got = facts(home, machine, ({ project, path, now }) => {
      expect(path).toBe(join(home, project));
      expect(now).toBe(T0);
      return [ROW(project === "sample" ? "backlog" : "coordinator", "working")];
    });
    expect(got.map((f) => f.key)).toEqual(["sample/backlog", "other/coordinator"]);
    const row = ROW("backlog", "working");
    expect(got[0].fact).toEqual({
      project: "sample",
      session: "backlog",
      label: null,
      state: row.state,
      since: row.since,
      userAt: null,
      commands: row.commands,
      subagents: row.subagents,
      jobs: row.jobs,
      context: { size: null, limit: null, hard: null, over: null, note: null },
    });
  });

  it("publishes a session's context use, label and last user turn; nulls without them", () => {
    const { home, machine } = machineWithTwoRepos();
    const context = { size: 130_000, limit: 120_000, hard: 225_000, over: true, note: "130k over soft" };
    const got = facts(home, machine, ({ project }) =>
      project === "sample"
        ? [
            {
              ...ROW("prd-alpha", "working"),
              label: "Captain Sisko",
              userAt: "2026-12-01T08:55:00.000Z",
              context,
            },
          ]
        : [ROW("coordinator", "idle")],
    );
    expect(got[0].fact).toMatchObject({
      label: "Captain Sisko",
      userAt: "2026-12-01T08:55:00.000Z",
      context,
    });
    expect(got[1].fact).toMatchObject({
      label: null,
      userAt: null,
      context: { size: null, limit: null, hard: null, over: null, note: null },
    });
  });

  it("drops only a failing repo's rows and logs the failure", () => {
    const { home, machine } = machineWithTwoRepos();
    const lines = [];
    const got = facts(
      home,
      machine,
      ({ project }) => {
        if (project === "sample") throw new Error("sessions folder unreadable");
        return [ROW("coordinator", "idle")];
      },
      (line) => lines.push(line),
    );
    expect(got.map((f) => f.key)).toEqual(["other/coordinator"]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("sample");
    expect(lines[0]).toContain("sessions folder unreadable");
  });

  it("publishes null limits and the project's name as store for a repo whose config won't load, and logs it once", () => {
    const { home, machine } = machineWithTwoRepos();
    writeFileSync(join(home, "sample", "risa.json"), "{ not json");
    const lines = [];
    const configs = new Map();
    const context = { size: 130_000, limit: 120_000, hard: 225_000, over: true, note: "130k over soft" };
    const rows = (sessions, { config }) => {
      const project = sessions.includes(join(home, "sample")) ? "sample" : "other";
      configs.set(project, config);
      return [{ ...ROW(project === "sample" ? "backlog" : "coordinator", "working"), context }];
    };
    const all = pass(home, machine, {
      activity: (repo) => repoActivity(repo, rows),
      log: (line) => lines.push(line),
    });
    const got = all.filter((f) => f.kind === "activity");
    expect(configs.get("sample")).toBeNull();
    expect(got[0].fact.context).toEqual({ size: 130_000, limit: null, hard: null, over: null, note: null });
    expect(got[1].fact.context).toEqual(context);
    const presence = all.filter((f) => f.kind === "presence");
    expect(presence.find((f) => f.key.startsWith("sample/"))?.fact.store).toBe("sample");
    expect(presence.find((f) => f.key.startsWith("other/"))?.fact.store).toBe("other");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("sample");
    expect(lines[0]).toContain("context limits published null");
    expect(lines[0]).toContain("presence facts publish store sample");
  });

  it("loads each repo's config once a pass, with the tender's env, for both the activity limit and the presence store", () => {
    const { home, machine } = machineWithTwoRepos();
    // The sample project's fictional config (named `sample`), never the checkout's own.
    copyFileSync(SAMPLE_CONFIG, join(home, "sample", "risa.json"));
    // Keys only the tender's env carries: the file names neither the store nor the limit.
    const env = { HOME: home, SAMPLE_INBOX: "sample-inbox.md", SAMPLE_SOFT: "77000" };
    const loads = [];
    const load = (path, given) => {
      loads.push({ path, env: given });
      const { config } = loadConfig({ path, env: given });
      return {
        ...config,
        inbox: { repo: "shared", file: given.SAMPLE_INBOX },
        roles: { ...config.roles, backlog: { context: { soft: Number(given.SAMPLE_SOFT) } } },
      };
    };
    const rows = (sessions, { config }) => {
      if (!sessions.includes(join(home, "sample"))) return [];
      const { soft, hard } = limitsFor("backlog", { env: {}, config });
      return [
        { ...ROW("backlog", "working"), context: { size: null, limit: soft, hard, over: null, note: null } },
      ];
    };
    const lines = [];
    const all = pass(home, machine, {
      env,
      activity: (repo) => repoActivity(repo, rows),
      log: (line) => lines.push(line),
      loadConfig: load,
    });
    expect(loads).toEqual([{ path: join(home, "sample", "risa.json"), env }]);
    const activity = all.filter((f) => f.kind === "activity" && f.fact.project === "sample");
    expect(activity.map((f) => f.fact.context.limit)).toEqual([77_000]);
    const presence = all.filter((f) => f.kind === "presence" && f.fact.project === "sample");
    expect(presence.map((f) => f.fact.store)).toEqual(["sample-inbox"]);
    expect(lines).toEqual([]);
  });
});
