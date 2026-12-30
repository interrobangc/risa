// `risa report file` (report-file.ts) on a fixture backlog and mailbox: where each report ends,
// and that its message is done only then. The command runs in this process, once as a process of its own. Forwarding with --risa is in report.test.mjs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeRepo, sampleData } from "../sample-project/repo.mjs";
import { removeTemp, runGroup, runShort, tempDir } from "../test-support/test-temp.mjs";
import { createMessage, listMessages } from "../messaging/messages.ts";
import { reportMessage } from "../attention/report.ts";

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../../backlog/test-backlog-inproc.mjs");

const CLI = fileURLToPath(new URL("./report.ts", import.meta.url));
const TAG = "[signal job-failed:quick]";

const item = (n, title, status, { commit = "", notes = "", prd = "gate" } = {}) =>
  `\n### SAM-${n} · bug · ${title}\n\n- status: ${status}\n- prd: ${prd}\n- owner:\n- commit: ${commit}\n${notes && `\n- 2026-11-01 (t): ${notes}\n`}`;

let root, repo, env, start, first, later;
let n = 0;
const git = (...a) => {
  const r = runShort("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a]);
  expect(r.status, String(r.stderr)).toBe(0);
  return String(r.stdout).trim();
};

beforeAll(() => {
  root = tempDir("report-file-");
  repo = join(root, "repo");
  makeRepo(repo, { files: { ...sampleData(), "work/archive.md": "# Archive\n\n## Items\n" } });
  const config = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
  // Risa's own repository: the one where another project's reports are filed, and releases are tagged.
  writeFileSync(join(repo, "risa.json"), JSON.stringify({ ...config, tool: { ...config.tool, self: true } }));
  git("commit", "-qam", "chore: self");
  first = git("rev-parse", "HEAD");
  git("tag", "v1.0.0");
  git("tag", "v1.0.0+b1-");
  git("commit", "-q", "--allow-empty", "-m", "fix: a later one");
  later = git("rev-parse", "HEAD");
  git("tag", "v1.0.0+b2");
  writeFileSync(
    join(repo, "work/backlog.md"),
    [
      "# Backlog\n\n## Items\n",
      item(1, "The gate sticks in rain", "triaged"),
      item(2, "The lamp flickers at dusk", "landed", { commit: first }),
      item(3, "The lamp flickers at dusk again", "landed", { commit: first }),
      item(4, "The quick check died", "landed", { commit: first, notes: `seen ${TAG}` }),
      item(5, "The slow check died", "landed", { commit: later, notes: "seen [signal job-failed:slow]" }),
      item(6, "The hose leaks", "ready", {
        commit: "abc1234",
        // Another mailbox's m1: message numbers are each mailbox's own.
        notes: "Report m1 (fault) from prd-y in pond: The hose leaks.",
      }),
      item(7, "The fence is painted badly", "dropped"),
      item(8, "The bell rings twice", "landed", { commit: first }),
      item(9, "The bell rings twice", "landed", { commit: first }),
      item(10, "The pump hums", "landed", { commit: first }),
      item(11, "The pump hums", "triaged"),
    ].join(""),
  );
  git("commit", "-qam", "chore: items");
  start = git("rev-parse", "HEAD");
});
afterAll(() => removeTemp(root));
beforeEach(() => {
  git("reset", "-q", "--hard", start);
  const dir = join(root, `case-${++n}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "machine.json"), JSON.stringify({ repos: [{ path: repo }] }));
  env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
    RISA_CONFIG: join(repo, "risa.json"),
    RISA_MACHINE_CONFIG: join(dir, "machine.json"),
    RISA_MESSAGES_DIR: join(dir, "box"),
    RISA_SESSION_NAME: "tender",
  };
});

/** A report of WHAT in the mailbox; its message id. */
const report = (what, { evidence = "seen once", project = "sample" } = {}) =>
  createMessage(env.RISA_MESSAGES_DIR, {
    from: { project, machine: "mac-a", session: "prd-x" },
    to: "sample",
    text: reportMessage({ kind: "fault", what, evidence, session: "prd-x", project }),
  }).id;
const file = async (...args) => {
  const { status, out, err } = await runInProc(CLI, ["file", ...args], { cwd: repo, env });
  return { status, stdout: out, stderr: err };
};
const undone = () => listMessages(env.RISA_MESSAGES_DIR).map((m) => m.id);
/** The backlog's items as their text, by id. */
const items = () =>
  Object.fromEntries(
    readFileSync(join(repo, "work/backlog.md"), "utf8")
      .split(/^### /m)
      .slice(1)
      .map((t) => [t.split(" ")[0], t]),
  );
const unchanged = () => expect(git("rev-parse", "HEAD")).toBe(start);

describe("report file", () => {
  it("notes an open sure match, and a rerun that finds the note only finishes", async () => {
    const id = report("the gate STICKS in rain");
    // As a process of its own.
    const r = runGroup(process.execPath, [CLI, "file", id], { cwd: repo, encoding: "utf8", env });
    expect(r.status, r.stderr).toBe(0);
    expect(items()["SAM-1"]).toMatch(new RegExp(`Report ${id} \\(fault\\) from prd-x in sample`));
    expect(undone()).toEqual([]);
    // The crash before the last step: the note is there, the message undone.
    const box = join(env.RISA_MESSAGES_DIR, `${id}.json`);
    const { doneAt: _done, ...open } = JSON.parse(readFileSync(box, "utf8"));
    writeFileSync(box, JSON.stringify(open));
    const tip = git("rev-parse", "HEAD");
    expect((await file(id)).status).toBe(0);
    expect(git("rev-parse", "HEAD")).toBe(tip);
    expect(undone()).toEqual([]);
    expect((await file(id)).status).toBe(1);
  });

  it("reopens a finished sure match", async () => {
    const r = await file(report("The lamp flickers at dusk"));
    expect(r.status, r.stderr).toBe(0);
    expect(items()["SAM-2"]).toMatch(/- status: triaged[\s\S]*Reopened/);
    expect(undone()).toEqual([]);
  });

  it("reopens a finished one into the topic named (RISA-2631)", async () => {
    const r = await file(report("The lamp flickers at dusk"), "--prd", "fixes-lamp");
    expect(r.status, r.stderr).toBe(0);
    expect(items()["SAM-2"]).toMatch(/- status: triaged\n- prd: fixes-lamp/);
  });

  it("adds what matches nothing to the topic named, and refuses with none named", async () => {
    const id = report("A heron eats every fish", { project: "pond" });
    expect((await file(id)).status).toBe(1);
    unchanged();
    expect(undone()).toEqual([id]);
    const r = await file(id, "--prd", "gate");
    expect(r.status, r.stderr).toBe(0);
    expect(items()["SAM-12"]).toMatch(/bug · A heron eats every fish[\s\S]*- status: triaged\n- prd: gate/);
    expect(items()["SAM-12"]).toContain("- notify: pond");
    // One write holds both: an add the backlog queues still tells the project.
    expect(git("rev-list", "--count", `${start}..HEAD`)).toBe("1");
    expect(undone()).toEqual([]);
  });

  it("reopens a signal's item when the reporter's release has the fix, else notes it", async () => {
    const evidence = "log; Risa 1.0.0";
    expect((await file(report(`A job died ${TAG}`, { evidence }))).status).toBe(0);
    expect(items()["SAM-4"]).toContain("- status: triaged");
    expect(
      (await file(report("A job died [signal job-failed:slow]", { evidence, project: "pond" }))).status,
    ).toBe(0);
    expect(items()["SAM-5"]).toMatch(/- status: live[\s\S]*- notify: pond[\s\S]*not a reopen/);
    expect(undone()).toEqual([]);
  });

  it("notes any report from a release that lacks the fix; one whose release isn't told reopens (RISA-5462)", async () => {
    const lacks = { evidence: "seen on it all day, Risa 1.0.0", project: "pond" };
    expect((await file(report("The slow check died", lacks))).status).toBe(0);
    expect(items()["SAM-5"]).toMatch(/- status: live[\s\S]*not a reopen/);
    // The only release its words name is the reporter's; two could be either.
    expect((await file(report("The slow check died", { evidence: "on v1.0.0." }))).status).toBe(0);
    expect(items()["SAM-5"]).toContain("- status: live");
    // A build's tag is its own, read whole: the first lacks the fix, as only its own tag says.
    expect((await file(report("The slow check died", { evidence: "Risa 1.0.0+b1-." }))).status).toBe(0);
    expect(items()["SAM-5"]).toContain("- status: live");
    // The second has it, and what is no release's version names none.
    for (const evidence of ["Risa 1.0.0+b2", "Risa 1.0.0rc1"]) {
      expect((await file(report("The slow check died", { evidence }))).status).toBe(0);
      expect(items()["SAM-5"], evidence).toContain("- status: triaged");
      git("reset", "-q", "--hard", start);
    }
    expect((await file(report("The slow check died", { evidence: "v1.0.0, then v9.9.9" }))).status).toBe(0);
    expect(items()["SAM-5"]).toContain("- status: triaged");
  });

  it("notes a match that is built but not landed, keeping its commit", async () => {
    expect((await file("The hose leaks", "--evidence", "a puddle")).status).toBe(0);
    expect(items()["SAM-6"]).toMatch(
      /- commit: abc1234[\s\S]*from tender in sample: The hose leaks\. Evidence: a puddle/,
    );
  });

  it.each([
    ["the same words in another order", "In rain sticks the gate", ["SAM-1"]],
    ["an item its words name (RISA-4757)", "The stairs creak, as before (SAM-10)", ["SAM-10"]],
    ["one named in lower case (RISA-5307)", "The stairs creak, as before (sam-10)", ["SAM-10"]],
    ["a dropped match", "The fence is painted badly", ["SAM-7"]],
    ["two finished ones", "The bell rings twice", ["SAM-8", "SAM-9"]],
  ])("files nothing on %s, and lists it", async (_what, what, ids) => {
    const id = report(what);
    const r = await file(id, "--prd", "gate");
    expect(r.status, r.stderr).toBe(3);
    for (const x of ids) expect(r.stdout).toContain(x);
    unchanged();
    expect(undone()).toEqual([id]);
  });

  it("takes the session's word for a look-alike: --on files it there, --new adds", async () => {
    const what = "In rain sticks the gate";
    expect((await file(report(what), "--on", "SAM-1")).status).toBe(0);
    expect(items()["SAM-1"]).toContain(what);
    expect((await file(report(what), "--new", "--prd", "gate")).status).toBe(0);
    expect(items()["SAM-12"]).toContain(what);
    expect(undone()).toEqual([]);
  });

  /** The backlog with a topic table of ROWS (topic, flags). */
  const topics = (...rows) => {
    const path = join(repo, "work/backlog.md");
    const table = [
      "| PRD | Flags | After | Hot files | Doc and notes |",
      "| --- | ----- | ----- | --------- | ------------- |",
      ...rows.map(([topic, flags]) => `| \`${topic}\` | ${flags} | — | — | — |`),
    ];
    const text = readFileSync(path, "utf8").replace(
      "## Items",
      `## Topics\n\n${table.join("\n")}\n\n## Items`,
    );
    writeFileSync(path, text);
    git("commit", "-qam", "chore: topics");
  };

  it("files into the inbox when the project has no open fix topic (RISA-3180), else names the open ones", async () => {
    topics(["gate", "—"], ["fixes-old", "done"]);
    for (const [topic, what] of [
      ["fixes-bug", "A heron eats every fish"],
      ["fixes-old", "The kettle never boils"],
    ]) {
      const r = await file(report(what), "--prd", topic);
      expect(r.status, r.stderr).toBe(0);
    }
    expect(items()["SAM-12"]).toMatch(/A heron[\s\S]*- status: inbox\n- prd: *\n/);
    expect(items()["SAM-13"]).toMatch(/The kettle[\s\S]*- status: inbox/);
    expect(undone()).toEqual([]);
    // A finished one it surely is reopens in its own topic.
    expect((await file(report("The lamp flickers at dusk"), "--prd", "fixes-bug")).status).toBe(0);
    expect(items()["SAM-2"]).toMatch(/- status: triaged\n- prd: gate/);
    // Its own closed: the inbox, and the line says so.
    git("reset", "-q", "--hard", start);
    topics(["gate", "done"], ["fixes-old", "done"]);
    const back = await file(report("The lamp flickers at dusk"), "--prd", "fixes-old");
    expect(back.status, back.stderr).toBe(0);
    expect(back.stdout).toContain("inbox");
    // It says which topic was refused too (RISA-5345).
    expect(back.stdout).toContain("fixes-old isn't open here");
    expect(items()["SAM-2"]).toMatch(/- status: inbox\n- prd: *\n/);
    git("reset", "-q", "--hard", start);
    topics(["fixes-ui", "standing"]);
    const r = await file(report("A heron eats every fish"), "--prd", "fixes-bug");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("fix topics: fixes-ui");
    expect(items()["SAM-12"]).toBeUndefined();
  });

  it("with no topic given, a finished one whose own topic is done reopens in the inbox (RISA-5346)", async () => {
    topics(["gate", "done"]);
    const r = await file(report("The lamp flickers at dusk"));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("inbox");
    expect(items()["SAM-2"]).toMatch(/- status: inbox\n- prd: *\n/);
  });

  it("a reopen its topic refuses leaves the project to tell unwritten (RISA-5308)", async () => {
    topics(["gate", "—"], ["fixes-old", "done"], ["fixes-ui", "standing"]);
    const id = report("The lamp flickers at dusk", { project: "pond" });
    expect((await file(id, "--prd", "fixes-old")).status).toBe(1);
    expect(items()["SAM-2"]).not.toContain("pond");
    expect((await file(id, "--prd", "gate")).status).toBe(0);
    expect(items()["SAM-2"]).toMatch(/- status: triaged[\s\S]*- notify: pond/);
  });

  it("refuses a message that isn't a report", async () => {
    const { id } = createMessage(env.RISA_MESSAGES_DIR, {
      from: { project: "pond", machine: "mac-a", session: "s" },
      to: "sample",
      text: "Is the gate fixed?",
    });
    expect((await file(id)).status).toBe(1);
    expect(undone()).toEqual([id]);
  });
});
