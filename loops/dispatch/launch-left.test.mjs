// What a start cut off at its limit leaves (RISA-4610), on the dispatch fixture: a planner's session
// that came up unrecorded, and a removal cut off part way. The "claude" is a node process named as
// the fixture's claude, so nothing real is started or ended.
// Tests ./launch-left.ts
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CLAUDE,
  T0,
  calls,
  dstate,
  git,
  loops,
  main,
  ok,
  openCalls,
  removed,
  root,
  scripts,
  sessions,
  setClock,
  setRows,
  state,
  stubBin,
  until,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";
import { createRequest } from "../sessions/request-store.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { writeRecord } from "../sessions/record.ts";
import { processOf } from "../shared/processes.ts";
import { groupAlive } from "../shared/run-group.ts";
import { REMOVAL_RETRY_MS, adoptLaunched, readLeft, settleOne } from "./launch-left.ts";
import { REMOVAL_LIMIT_MS } from "./start-removal.ts";

useDispatchRepo();

const MAKES = { STUB_NEW_MAKE: "1" };
const FAILS = { ...MAKES, STUB_SESSION_FAIL: "1" };
const SESSION_ID = "abcdef12-0000-4000-8000-000000000000";
const toWrite = (/** @type {string[]} */ ...topics) =>
  setRows(topics.map((topic) => ({ topic, state: "to-write", waiting: 1 })));
const record = (/** @type {string} */ name) =>
  JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));
const listed = (/** @type {string} */ name) =>
  git(main, "worktree", "list", "--porcelain")
    .split("\n")
    .includes(`worktree ${join(loops, name)}`);
const pidFile = () => join(root, "left.pid");

/** @type {Record<string, string>} */
let stubs = {};
beforeEach(() => {
  stubs = Object.fromEntries(
    ["sessions/session.sh", "commands/rm.sh"].map((f) => [f, readFileSync(scripts(f), "utf8")]),
  );
  rmSync(pidFile(), { force: true });
});
afterEach(() => {
  for (const [f, text] of Object.entries(stubs)) writeFileSync(scripts(f), text);
});

/**
 * A session.sh whose session comes up in plan-a's worktree, its daemon row too with ROW, and which
 * then fails unrecorded. The session is this test's own process (spawnGroup), waiting for the folder.
 */
const launchLeavesSession = ({ row, at = join(loops, "plan-a") }) => {
  const claude = join(root, CLAUDE);
  writeFileSync(
    claude,
    `const fs = require("node:fs");
const t = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(join(state, "session.calls"))})) return;
  clearInterval(t);
  process.chdir(${JSON.stringify(at)});
  if (${row}) fs.writeFileSync(${JSON.stringify(join(stubBin, "claude-bg.row.json"))}, JSON.stringify({
    pid: process.pid, id: "abcdef12", sessionId: "${SESSION_ID}", kind: "background", startedAt: Date.now() }));
  fs.writeFileSync(${JSON.stringify(pidFile())}, String(process.pid));
  setInterval(() => {}, 1000);
}, 20);
`,
  );
  spawnGroup("node", [claude], { stdio: "ignore", limit: scaledWait(120_000) / 1000 });
  writeFileSync(
    scripts("sessions/session.sh"),
    `#!/usr/bin/env bash\necho "$*" >> "$STUB_STATE/session.calls"\nuntil [[ -s "${pidFile()}" || ! -d "$STUB_STATE" ]]; do sleep 0.05; done\nexit 1\n`,
  );
};

describe("a planner's launch that fails with its session up", () => {
  it("is adopted: its worktree stays, its record names the session, and no second planner opens", () => {
    launchLeavesSession({ row: true });
    toWrite("a");
    ok(undefined, MAKES);
    const pid = Number(readFileSync(pidFile(), "utf8"));
    expect(calls("rm")).toEqual([]);
    expect(listed("plan-a")).toBe(true);
    expect(record("plan-a")).toMatchObject({
      pid,
      sessionId: SESSION_ID,
      bgId: "abcdef12",
      managed: true,
      headless: true,
      dir: join(loops, "plan-a"),
    });
    expect(ok(undefined, MAKES)).toContain("being planned");
    expect(calls("session")).toHaveLength(1);
    expect(openCalls()).toEqual([]);
  });

  it("keeps the worktree and opens nothing over a claude it can't identify, then adopts it once its row shows", () => {
    launchLeavesSession({ row: false });
    toWrite("a");
    ok(undefined, MAKES);
    ok(undefined, MAKES);
    expect(calls("rm")).toEqual([]);
    expect(listed("plan-a")).toBe(true);
    expect(calls("session")).toHaveLength(1);
    expect(openCalls()).toEqual([]);
    expect(dstate().planRestarts.a).toBe(1);
    const pid = Number(readFileSync(pidFile(), "utf8"));
    writeFileSync(
      join(stubBin, "claude-bg.row.json"),
      JSON.stringify({ pid, id: "abcdef12", sessionId: SESSION_ID, kind: "background" }),
    );
    ok(undefined, MAKES);
    expect(record("plan-a")).toMatchObject({ pid, sessionId: SESSION_ID });
    // Its failed launch no longer counts toward the ask.
    expect(dstate().planRestarts?.a).toBeUndefined();
    expect(dstate().codexFailed?.["plan-a"]).toBeUndefined();
    expect(openCalls()).toEqual([]);
  });
});

// RISA-6145: adoption couldn't tell at first, so the launch still read as out: it held every start for ten minutes.
// RISA-6156: its record keeps the earlier session's pid and end, so the driver it left was looked for by nobody.
it("a return whose launch was cut off is settled before its retry, and a session that ended since isn't", () => {
  const dir = testTempDir("left-return-");
  const gone = { kind: "prd", managed: true, pid: 999_999, started: "2027-01-15T01:00:00Z", ended: "2027-01-15T01:30:00Z" }; // prettier-ignore
  const put = (topic, over) => writeRecord(dir, `prd-${topic}`, { ...gone, topic, ...over });
  put("cut", { launchingAt: "2027-01-15T02:00:00Z" });
  put("since", { launchingAt: "2027-01-15T00:59:00Z" });
  put("plain", {});
  put("live", { launchingAt: new Date(Date.now() + 5000).toISOString(), pid: process.pid, started: new Date(Date.now() - process.uptime() * 1000).toISOString(), ended: undefined }); // prettier-ignore
  // Its mark is the retry's lane: it isn't taken off.
  expect([...readLeft(dir)]).toMatchObject([{ session: "prd-cut", name: "cut", launching: false }]);
});

it("a return's session is looked for among those begun since its launch, and a first start's among all", () => {
  const dir = testTempDir("left-among-");
  const p = /** @type {any} */ ({ sessions: dir, loops: dir });
  const launchingAt = "2027-01-15T02:00:00Z";
  const asked = (/** @type {any} */ record) => {
    writeRecord(dir, "prd-rye", { kind: "prd", topic: "rye", managed: true, launchingAt, ...record });
    /** @type {any[]} */ let how = [];
    adoptLaunched(p, "prd-rye", "rye", () => {}, (_s, _n, _d, ...more) => ((how = more), { state: "none" })); // prettier-ignore
    return how;
  };
  expect(asked({})).toEqual([undefined, undefined]);
  const was = { pid: 999_999, started: "2027-01-15T01:00:00Z", ended: "2027-01-15T01:30:00Z" };
  expect(asked({ ...was, sessionId: SESSION_ID })).toEqual([Date.parse(launchingAt), SESSION_ID]);
  expect(asked({ ...was, sessionId: undefined })).toEqual([Date.parse(launchingAt), null]);
});

it.each([
  ["none", ["plan-a"]],
  ["unknown", []],
  ["live", []],
])("a launch still marked out, its session found %s, has the mark taken off: %j", (state, unlaunched) => {
  const off = [];
  const door = {
    hasFolder: () => true,
    adopt: () => state,
    unlaunch: (session) => off.push(session),
    remove: () => "",
    clear: () => null,
    update: () => {},
  };
  const left = { session: "plan-a", kind: "plan", topic: "a", name: "plan-a", launching: true };
  settleOne(left, 0, door, () => {});
  expect(off).toEqual(unlaunched);
});

describe("a requested session's launch that fails with its session up (RISA-4787)", () => {
  it("is opened, its record naming the session, so nobody asks for a second", () => {
    launchLeavesSession({ row: true, at: main });
    // An earlier session of the name was interactive: this one, unmarked, takes no mark of its (RISA-5728).
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "backlog-ux.json"), JSON.stringify({ kind: "backlog", interactive: true }));
    const r = createRequest(join(loops, ".requests"), { name: "ux", now: T0 * 1000 });
    expect(ok()).toContain(`session request ${r.id}: opened backlog-ux`);
    expect(record("backlog-ux")).toMatchObject({
      ...{ kind: "backlog", remote: r.remote, interactive: false, managed: true, headless: true },
      ...{ pid: Number(readFileSync(pidFile(), "utf8")), sessionId: SESSION_ID },
    });
  });
});

describe("a removal cut off part way", () => {
  /** rm.sh killed inside git's removal: the record marked, a tracked file gone, the worktree left. */
  const cutOff = () => {
    const mark = new Date(T0 * 1000).toISOString();
    writeFileSync(
      scripts("commands/rm.sh"),
      `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/rm.calls"
node -e 'const fs = require("fs"), f = process.argv[1];
fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), removing: "${mark}" }))' ".loops/.sessions/$1.json"
rm ".loops/$1/.gitignore"
exit 1
`,
    );
  };

  it("an unforced first try isn't marked before rm has made its own checks", async () => {
    writeFileSync(
      scripts("commands/rm.sh"),
      `#!/usr/bin/env bash\ncp ".loops/.sessions/$1.json" "$STUB_STATE/seen.json"\necho dirty >&2\nexit 1\n`,
    );
    toWrite("a");
    ok(undefined, FAILS);
    await removed();
    expect(JSON.parse(readFileSync(join(state, "seen.json"), "utf8")).removing).toBeUndefined();
    expect(record("plan-a").removing).toBeUndefined();
  });

  it("holds no other topic's plan, and a later tick finishes it unforced", async () => {
    cutOff();
    toWrite("a", "b");
    ok(undefined, FAILS);
    await removed();
    expect(calls("rm")).toEqual(["plan-a --no-registry"]);
    expect(listed("plan-a")).toBe(true);

    // The planner that never was takes no slot: b is planned on the next tick.
    ok(undefined, MAKES);
    expect(calls("new")).toEqual(["plan a", "plan b"]);
    expect(openCalls()).toEqual([]);
    expect(calls("rm")).toHaveLength(1);

    writeFileSync(scripts("commands/rm.sh"), stubs["commands/rm.sh"]);
    setClock(T0 + REMOVAL_RETRY_MS / 1000);
    ok(undefined, MAKES);
    await removed();
    expect(calls("rm")).toEqual(["plan-a --no-registry", "plan-a --no-registry"]);
    expect(listed("plan-a")).toBe(false);
    expect(existsSync(join(sessions, "plan-a.json"))).toBe(false);
  });

  it("past the folder, has rm release what is left, then clears git's entry and the record", () => {
    writeFileSync(
      scripts("commands/rm.sh"),
      `#!/usr/bin/env bash\necho "$*" >> "$STUB_STATE/rm.calls"\ncp ".loops/.dispatch.json" "$STUB_STATE/during.json"\necho "no worktree" >&2\nexit 1\n`,
    );
    git(main, "worktree", "add", "-q", "-b", "plan/a", join(loops, "plan-a"), "dev");
    rmSync(join(loops, "plan-a"), { recursive: true });
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "plan-a.json"),
      JSON.stringify({
        kind: "plan",
        topic: "a",
        managed: true,
        auto: true,
        removing: "2026-01-01T00:00:00Z",
      }),
    );
    ok();
    expect(listed("plan-a")).toBe(false);
    expect(existsSync(join(sessions, "plan-a.json"))).toBe(false);
    expect(calls("rm")).toEqual(["plan-a --no-registry"]);
    // Waited on as busy, before that tick's facts are read (RISA-4750).
    const during = JSON.parse(readFileSync(join(state, "during.json"), "utf8"));
    expect(during.busy).toMatchObject({ what: "rm.sh" });
    expect(dstate().busy).toBeUndefined();
  });
});

describe("a failed start's removal that takes long (RISA-4785)", () => {
  /** rm.sh doing FIRST, then waiting for the file `go`, then ending as the fixture's does. */
  const slowRm = (first = "") => {
    writeFileSync(
      scripts("commands/rm.sh"),
      `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/rm.calls"
${first}
until [[ -e "$STUB_STATE/go" || ! -d "$STUB_STATE" ]]; do sleep 0.05; done
git worktree remove --force ".loops/$1" 2>/dev/null
git branch -qD "plan/\${1#plan-}"
rm -f ".loops/.sessions/$1.json"
`,
    );
  };
  const go = () => writeFileSync(join(state, "go"), "");

  it.each([
    ["its checks", ""],
    ["its last steps, the folder and the record gone", 'git worktree remove --force ".loops/$1"; rm -f ".loops/.sessions/$1.json"; echo > "$STUB_STATE/late"'], // prettier-ignore
  ])("holds up no other topic while it is in %s, nor is its own planned again", async (_, first) => {
    slowRm(first);
    toWrite("a", "b");
    ok(undefined, FAILS);
    await until(() => (first ? existsSync(join(state, "late")) : calls("rm").length > 0));
    ok(undefined, MAKES);
    ok(undefined, MAKES);
    expect(calls("new")).toEqual(["plan a", "plan b"]);
    expect(calls("rm")).toHaveLength(1);
    const ends = removed();
    go();
    await ends;
    // b's planner gives its slot back.
    git(main, "worktree", "remove", "--force", join(loops, "plan-b"));
    rmSync(join(sessions, "plan-b.json"));
    toWrite("a");
    ok(undefined, MAKES);
    expect(dstate().removals).toBeUndefined();
    expect(calls("new")).toEqual(["plan a", "plan b", "plan a"]);
  });

  it("is killed past its limit, and one cut off part way is tried again, its topic still held", async () => {
    const mark = new Date(T0 * 1000).toISOString();
    slowRm(`node -e 'const fs = require("fs"), f = process.argv[1];
fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), removing: "${mark}" }))' ".loops/.sessions/$1.json"
echo > "$STUB_STATE/marked"`);
    toWrite("a");
    ok(undefined, FAILS);
    const { pid } = dstate().removals["plan-a"];
    await until(() => existsSync(join(state, "marked")));
    setClock(T0 + REMOVAL_LIMIT_MS / 1000 - 1);
    ok(undefined, MAKES);
    expect(processOf(pid)).not.toBeNull();
    setClock(T0 + REMOVAL_LIMIT_MS / 1000);
    ok(undefined, MAKES);
    await until(() => !groupAlive(pid));
    expect(calls("rm")).toHaveLength(1);
    // Known to be gone by the next tick, which starts it again.
    ok(undefined, MAKES);
    expect(dstate().removals["plan-a"].pid).not.toBe(pid);
    expect(calls("new")).toEqual(["plan a"]);
    go();
    await removed();
    expect(calls("rm")).toEqual(["plan-a --no-registry", "plan-a --no-registry"]);
    expect(listed("plan-a")).toBe(false);
  });
});
