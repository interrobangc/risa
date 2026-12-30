// `pnpm prd bye` (bye-front.ts, sessions/bye.ts) against a
// throwaway repo (with a bare origin) with the scripts copied in, a stub
// claude (RISA_CLAUDE_BIN, named claude-stub so no walk up finds a real
// claude) and temporary sessions, asks, notices and lease folders. Nothing here
// touches the real main checkout, origin or asks queue, and the only processes
// it signals are ones it started.
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createAsk, createNotice, dismissAsk, getAsk } from "../attention/door.ts";
import { leadOf, putLead, writeRecord } from "../sessions/door.ts";
import "../test-support/config-fixture.mjs";
import { leadRow } from "../test-support/lead-fixture.ts";
import { standIn } from "../test-support/stand-in.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { SESSION_SH, copyLoops } from "../test-support/test-loops-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { alive, removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";
import { saysUnsaved } from "./bye-facts.ts";

// RISA-994: a busy machine slows every spawned node and shell, so the waits
// below scale with load (unchanged at a load of 15 or under).
vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

// The copied scripts' node starts share one compile cache (RISA-4433).
const compileCache = useCompileCache();

const git = (cwd, ...a) => {
  const r = runShort("git", ["-C", cwd, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

it("reads a plan as unsaved only when its status says so", () => {
  expect(saysUnsaved({ status: 1, stdout: "unsaved: plan\n" })).toBe(true);
  for (const r of [
    { status: 0, stdout: "saved\n" },
    { status: 0, stdout: "in the repo\n" },
    { status: 1, stdout: "" },
    { status: 2, stdout: "unsaved: plan\n" },
  ])
    expect(saysUnsaved(r)).toBe(false);
});

// The stub claude: waits for its record (STUB_RECORDED, a file bye() makes once it has
// written it) or, under session.sh, records itself (when STUB_NAME is set; with its dir, as
// session.sh records one, so `prd end` counts only the claude-stubs in this test's
// repo, never another test file's session under the same name), writes its pid, takes a
// lease as itself (STUB_LEASE) and starts a background job (STUB_JOB), which lives as long
// as the stub, however slow the run (RISA-4642), then runs
// bye in STUB_CWD in the background and waits for it, so a TERM lands at once.
// STUB_RM removes STUB_CWD's worktree once the stub is in it, as `rm` leaves an
// orchestrator's shell (RISA-1200).
const STUB = `#!/usr/bin/env bash
mkdir -p "$STUB_STATE"
echo "$$" > "$STUB_STATE/pid"
if [[ -n \${STUB_RECORDED:-} ]]; then until [[ -e $STUB_RECORDED || ! -d $STUB_STATE ]]; do sleep 0.02; done
elif [[ -n \${STUB_NAME:-} ]]; then node "$SESSIONS_MJS" set "$STUB_NAME" pid=$$ kind="$STUB_KIND" topic="\${STUB_TOPIC:-}" started="$(date -u +%Y-%m-%dT%H:%M:%SZ)" dir="$STUB_CWD"; fi
if [[ -n \${STUB_LEASE:-} ]]; then
  mkdir -p "$RISA_LEASE_ROOT/check/1"
  printf 'kind=check\\nworktree=%s\\ncheck=stub\\npid=%s\\ncmd=claude-stub\\nstarted=1\\n' "$STUB_LEASE" "$$" > "$RISA_LEASE_ROOT/check/1/name"
fi
[[ -z \${STUB_JOB:-} ]] || { bash -c 'while kill -0 "$0"; do sleep 1; done' $$ & }
trap 'touch "$STUB_STATE/ended"; exit 143' TERM
cd "$STUB_CWD"
[[ -z \${STUB_RM:-} ]] || git -C "$STUB_MAIN" worktree remove --force "$STUB_CWD"
"$NODE" "$FRONT" bye \${STUB_ARGS:-} > "$STUB_STATE/out" 2>&1 &
wait $!
echo "$?" > "$STUB_STATE/code"
`;

let runs = 0;
let root, main, origin, loops, state, stub, env, leaseRoot, asksDir, noticesDir;
const scripts = (f) => join(main, "loops", f);

/**
 * Runs the stub to its end: the bye output, its exit code (null when the session was ended) and whether it was ended.
 * With VIA (session.sh's args: the name, its options, `--`, claude's), session.sh starts the stub as its claude.
 */
function bye(extra = {}, via = null) {
  // end-session.sh's TERM-to-KILL wait: 5 s, scaled, so a stub slow to run its TERM trap isn't killed first.
  const endWait = String(Math.round(scaledWait(5_000) / 1000));
  const [cmd, args] = via ? ["bash", [scripts("sessions/session.sh"), ...via]] : [stub, []];
  // The stub's record, written here: a node start less in each run (RISA-4642).
  const recorded = extra.STUB_NAME && !via ? join(root, `recorded-${++runs}`) : "";
  const opts = {
    cwd: main,
    env: { ...env, RISA_END_WAIT: endWait, STUB_RECORDED: recorded, ...extra },
    stdio: "ignore",
  };
  const child = spawn(cmd, args, opts); // raw-child: its record names the stub's own pid
  if (recorded) {
    writeRecord(env.RISA_SESSIONS_DIR, extra.STUB_NAME, {
      pid: child.pid,
      kind: extra.STUB_KIND,
      ...(extra.STUB_ROLE ? { role: extra.STUB_ROLE } : {}),
      ...(extra.STUB_LEAD_REQUEST ? { leadRequest: extra.STUB_LEAD_REQUEST } : {}),
      topic: extra.STUB_TOPIC ?? "",
      started: new Date().toISOString(),
      dir: extra.STUB_CWD ?? main,
    });
    writeFileSync(recorded, "");
  }
  return new Promise((resolve) =>
    child.on("close", () => {
      const read = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), "utf8") : null);
      resolve({ out: read("out") ?? "", code: read("code")?.trim() ?? null, ended: read("ended") !== null });
    }),
  );
}
const until = async (what, ms = 10_000) => {
  const end = Date.now() + scaledWait(ms);
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
};

beforeAll(() => {
  root = realpathSync(tempDir("bye-test-"));
  main = join(root, "repo");
  origin = join(root, "origin.git");
  loops = join(main, ".loops");
  state = join(root, "state");
  leaseRoot = join(root, "lease");
  asksDir = join(root, "asks");
  noticesDir = join(root, "notices");
  const bin = join(root, "bin");
  mkdirSync(bin);
  stub = join(bin, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  git(root, "init", "-q", "-b", "dev", main);
  git(root, "init", "-q", "--bare", origin);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  mkdirSync(join(main, "loops"), { recursive: true });
  // With session.sh's entry points, for the runs it starts.
  copyLoops(main, {
    roots: [
      "loops/commands/cli.ts",
      "loops/commands/bye-front.ts",
      "loops/commands/message-pickup.ts",
      ...SESSION_SH.roots,
    ],
    extra: ["sessions/end-session.sh", ...SESSION_SH.extra],
  });
  // The PRD registry's readers, which bye reads for a prd session whose worktree is gone.
  mkdirSync(join(main, "backlog"), { recursive: true });
  copyBacklog(main, { cli: false });
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/backlog.md"), "# Backlog\n");
  writeFileSync(join(main, "notes.md"), "mine\n");
  writeFileSync(join(main, ".gitignore"), ".loops/\n.env.loop\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "--no-verify", "-m", "chore: init");
  git(main, "remote", "add", "origin", origin);
  git(main, "push", "-q", "origin", "dev");
  env = {
    ...process.env,
    ...compileCache(root),
    TRUNK: "dev",
    RISA_CLAUDE_BIN: stub,
    RISA_SESSIONS_DIR: join(loops, ".sessions"),
    RISA_ASKS_DIR: asksDir,
    RISA_NOTICES_DIR: noticesDir,
    RISA_LEASE_ROOT: leaseRoot,
    RISA_SESSION: "",
    STUB_STATE: state,
    STUB_CWD: main,
    STUB_MAIN: main,
    FRONT: scripts("commands/cli.ts"),
    NODE: process.execPath,
    SESSIONS_MJS: scripts("sessions/sessions.ts"),
  };
}, scaledWait(60_000));
afterAll(() => removeTemp(root));
beforeEach(() => {
  for (const d of [state, leaseRoot, asksDir, noticesDir, join(loops, ".sessions")])
    rmSync(d, { recursive: true, force: true });
});

describe("pnpm prd bye", () => {
  it("a clean session prints its hand-off line, releases its leases and ends", async () => {
    createNotice(noticesDir, {
      text: "landed x: sync at your next wave boundary",
      session: "prd-x",
      topic: "w",
    });
    // Beside its own lease, one of its worktree's whose holder has ended.
    const { pid: dead } = runShort("true", []);
    mkdirSync(join(leaseRoot, "check/2"), { recursive: true });
    writeFileSync(
      join(leaseRoot, "check/2/name"),
      `kind=check\nworktree=w\ncheck=pnpm check\npid=${dead}\ncmd=true\nstarted=1\n`,
    );
    const r = await bye({ STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w", STUB_LEASE: "w" });
    expect(r.ended, r.out).toBe(true);
    expect(r.code).toBeNull();
    expect(r.out).toContain("Notices for w to read first (none blocks):");
    expect(r.out).toContain("bye: prd-w (prd) is clean: nothing open; released 2 leases.");
    expect(r.out).toContain("Hand-off: the session ends now; say nothing after this.");
    expect(r.out).toMatch(/Ending prd-w \(pid \d+, from its record\)\./);
    expect(existsSync(join(leaseRoot, "check/1"))).toBe(false);
    expect(existsSync(join(leaseRoot, "check/2"))).toBe(false);
  });

  it("closes a lead for good first, and ends nothing while the hub can't be told (RISA-1427)", async () => {
    const hub = await freshHub(join(root, "hub"));
    // The hub's client and its migrations, which the copy's own code loads.
    const linked = ["node_modules", "db"].map((name) => join(main, name));
    for (const to of linked) symlinkSync(join(import.meta.dirname, "../..", to.slice(main.length)), to);
    try {
      const at = { env: { ...env, RISA_HUB_URL: hub.url } };
      expect(putLead(leadRow("fixture", "tides"), at)).toBe(true);
      const lead = {
        ...{ STUB_NAME: "lead-tides", STUB_KIND: "backlog", STUB_ROLE: "lead" },
        STUB_LEAD_REQUEST: "r1",
      };
      // In a home of its own, where the outage is remembered.
      const gone = { HOME: join(root, "down-home"), RISA_HUB_URL: "postgres://u:p@127.0.0.1:1/none" };
      const down = await bye({ ...lead, ...gone });
      expect([down.ended, down.code], down.out).toEqual([false, "1"]);
      expect(leadOf("fixture", "tides", at)).not.toBeNull();
      const r = await bye({ ...lead, RISA_HUB_URL: hub.url });
      expect(r.ended, r.out).toBe(true);
      expect(leadOf("fixture", "tides", at)).toBeNull();
      expect(r.out).not.toContain("opened again");
    } finally {
      for (const to of linked) rmSync(to);
      await hub.drop();
    }
  });

  it("--dry-run on a clean session releases and ends nothing", async () => {
    const r = await bye({
      STUB_NAME: "prd-w",
      STUB_KIND: "prd",
      STUB_TOPIC: "w",
      STUB_LEASE: "w",
      STUB_ARGS: "--dry-run",
    });
    expect(r.ended).toBe(false);
    expect(r.code).toBe("0");
    expect(r.out).toContain("bye: prd-w (prd) is clean: nothing open (dry run: nothing released or ended).");
    expect(existsSync(join(leaseRoot, "check/1/name"))).toBe(true);
  });

  // RISA-4608: the daemon restarts a background session's claude under a new pid.
  it("finds a session restarted under a new pid by its session id: its role, its hand-off and its end", async () => {
    const ID = "0d5c1f6e-7a2b-4c3d-9e8f-112233445566";
    const sessionsDir = join(loops, ".sessions");
    const file = join(sessionsDir, "coordinator.json");
    const stale = { pid: 1, kind: "coordinator", sessionId: ID, dir: main, started: "2026-11-29T10:00:00Z" };
    writeRecord(sessionsDir, "coordinator", stale);
    const restarted = { STUB_NAME: "", CLAUDE_CODE_SESSION_ID: ID };
    const dry = await bye({ ...restarted, STUB_ARGS: "--hand-off --dry-run" });
    expect(dry.code, dry.out).toBe("0");
    expect(dry.out).toContain("bye: coordinator (coordinator) is clean");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(stale);
    const r = await bye(restarted);
    expect(r.ended, r.out).toBe(true);
    expect(r.out).toMatch(/Ending coordinator \(pid \d+, from its record\)\./);
    const after = JSON.parse(readFileSync(file, "utf8"));
    expect(after.pid).toBe(Number(readFileSync(join(state, "pid"), "utf8")));
    expect(after.bye).toBeTruthy();
  });

  it("lists each open thing and closes nothing; once they're cleared a second run reads clean", async () => {
    const wt = join(loops, "w");
    git(main, "worktree", "add", "-q", "-b", "prd/w", wt, "dev");
    writeFileSync(join(wt, "done.md"), "work\n");
    git(wt, "add", "done.md");
    git(wt, "commit", "-q", "--no-verify", "-m", "feat(w): done");
    writeFileSync(join(wt, "draft.md"), "half done\n");
    // A check another process runs for the worktree, live until it is ended below.
    const holder = standIn();
    mkdirSync(join(leaseRoot, "check/2"), { recursive: true });
    writeFileSync(
      join(leaseRoot, "check/2/name"),
      `kind=check\nworktree=w\ncheck=pnpm check\npid=${holder.pid}\ncmd=cat\nstarted=1\n`,
    );
    const ask = createAsk(asksDir, {
      kind: "question",
      topic: "w",
      text: "Which tier?",
      session: "prd-w",
      options: ["a", "b"],
    });
    createAsk(asksDir, {
      kind: "question",
      topic: "w",
      text: "Someone else's",
      session: "prd-x",
      options: ["a", "b"],
    });
    const head = git(wt, "rev-parse", "HEAD");

    const session = { STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w", STUB_CWD: wt };
    const r = await bye({ ...session, STUB_JOB: "1" });
    expect(r.ended).toBe(false);
    expect(r.code).toBe("3");
    expect(r.out).toContain("bye: prd-w (prd) has 6 open things; nothing was closed:");
    expect(r.out).toContain(`uncommitted work: 1 file in ${wt} (draft.md)`);
    expect(r.out).toContain("unpushed commits: 1 commit on prd/w on no remote and not in the trunk");
    expect(r.out).toContain(`a worktree still out: ${wt}`);
    expect(r.out).toContain(`a check lease held: w: pnpm check (pid ${holder.pid})`);
    expect(r.out).toMatch(/a background job running: pid \d+: bash -c while kill -0 /);
    expect(r.out).toContain(`an open question it filed: ${ask.id}: Which tier?`);
    expect(r.out).not.toContain("Someone else's");
    // Nothing was discarded or released.
    expect(readFileSync(join(wt, "draft.md"), "utf8")).toBe("half done\n");
    expect(git(wt, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(join(leaseRoot, "check/2/name"))).toBe(true);
    expect(getAsk(asksDir, ask.id).doneAt).toBeNull();

    // Clear them: drop the worktree with its work and its branch, let the check end, dismiss the ask.
    git(main, "worktree", "remove", "--force", wt);
    git(main, "branch", "-q", "-D", "prd/w");
    process.kill(holder.pid, "SIGKILL");
    await until(() => !alive(holder.pid));
    dismissAsk(asksDir, ask.id);
    rmSync(state, { recursive: true, force: true });
    // Its close (the leases released, the session ended) is the clean session's case, above.
    const again = await bye({ ...session, STUB_CWD: main, STUB_ARGS: "--dry-run" });
    expect(again.code, again.out).toBe("0");
    expect(again.out).toContain("bye: prd-w (prd) is clean: nothing open (dry run");
  });

  // RISA-1558: a reused pid running the same command isn't the holder whose start time the lease recorded.
  it("counts a check lease held only by its holder at its recorded start time", async () => {
    const holder = standIn();
    const real = runShort("ps", ["-p", String(holder.pid), "-o", "lstart="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    })
      .stdout.trim()
      .split(/\s+/)
      .join(" ");
    const lease = (pstart) => {
      mkdirSync(join(leaseRoot, "check/2"), { recursive: true });
      writeFileSync(
        join(leaseRoot, "check/2/name"),
        `kind=check\nworktree=w\ncheck=pnpm check\npid=${holder.pid}\ncmd=cat\npstart=${pstart}\nstarted=1\n`,
      );
    };
    const session = { STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w", STUB_ARGS: "--dry-run" };
    lease(real);
    const held = await bye(session);
    expect(held.out).toContain(`a check lease held: w: pnpm check (pid ${holder.pid})`);
    rmSync(state, { recursive: true, force: true });
    lease("Mon Jan  1 00:00:00 2001");
    const reused = await bye({ ...session, STUB_ARGS: "" });
    expect(reused.out).toContain("bye: prd-w (prd) is clean: nothing open; released 1 lease.");
    expect(existsSync(join(leaseRoot, "check/2"))).toBe(false);
  });

  // RISA-1200: `rm` removed the orchestrator's worktree under its shell; bye reads the
  // role from the session and the verdict from the branch and the PRD registry.
  describe("from a prd session whose worktree is gone", () => {
    const registry = (flags) =>
      writeFileSync(
        join(main, "plans/backlog.md"),
        `# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| \`g\` | ${flags} | — | — | — |\n`,
      );
    const removed = (topic) => {
      const wt = join(loops, topic);
      git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, wt, "dev");
      writeFileSync(join(wt, `${topic}.ts`), "code\n");
      git(wt, "add", ".");
      git(wt, "commit", "-q", "--no-verify", "-m", `feat(${topic}): code`);
      return wt;
    };

    it("reads clean with its branch merged and its row done, and ends", async () => {
      const wt = removed("g");
      git(main, "merge", "-q", "--no-ff", "-m", "feat(g): land", "prd/g");
      const session = { STUB_NAME: "prd-g", STUB_KIND: "prd", STUB_TOPIC: "g", STUB_CWD: wt, STUB_RM: "1" };
      try {
        // A landed branch whose row isn't done is open.
        registry("—");
        const open = await bye({ ...session, STUB_ARGS: "--dry-run" });
        expect(existsSync(wt)).toBe(false);
        expect(open.code, open.out).toBe("3");
        expect(open.out).toContain("a landed PRD whose row isn't done: g in the PRD registry");

        git(main, "worktree", "add", "-q", wt, "prd/g");
        registry("done");
        rmSync(state, { recursive: true, force: true });
        const r = await bye(session);
        expect(r.out).toContain("bye: prd-g (prd) is clean: nothing open.");
        expect(r.out).toContain("Hand-off: the session ends now; say nothing after this.");
        expect(r.ended, r.out).toBe(true);
      } finally {
        git(main, "checkout", "--", "plans/backlog.md");
        git(main, "reset", "-q", "--hard", "HEAD~1");
        git(main, "branch", "-q", "-D", "prd/g");
      }
    });

    it("lists a branch with code still unlanded; an unrecorded one takes its role from the gone folder", async () => {
      const wt = removed("h");
      try {
        const r = await bye({ STUB_CWD: wt, STUB_RM: "1", STUB_ARGS: "--dry-run" });
        expect(existsSync(wt)).toBe(false);
        expect(r.code, r.out).toBe("3");
        expect(r.out).toContain("bye: prd-h (prd) has 1 open thing; nothing was closed:");
        expect(r.out).toContain(
          "a branch not merged into the trunk: prd/h (1 commit never landed) (land it (pnpm prd land h), or hand it off)",
        );
      } finally {
        git(main, "branch", "-q", "-D", "prd/h");
      }
    });
  });

  it("--handed records a worktree handed off in the session's record; later runs leave it out", async () => {
    const wt = join(loops, "w-5");
    git(main, "worktree", "add", "-q", "-b", "slice/w/5", wt, "dev");
    try {
      const session = { STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w" };
      const open = await bye({ ...session, STUB_ARGS: "--dry-run" });
      expect(open.code, open.out).toBe("3");
      expect(open.out).toContain(`a worktree still out: ${wt}`);

      rmSync(state, { recursive: true, force: true });
      const handed = await bye({ ...session, STUB_ARGS: `--json --handed ${wt}` });
      expect(handed.code, handed.out).toBe("0");
      const rec = JSON.parse(readFileSync(join(loops, ".sessions/prd-w.json"), "utf8"));
      expect(rec.handedOff).toEqual([wt]);

      rmSync(state, { recursive: true, force: true });
      const again = await bye({ ...session, STUB_ARGS: "--dry-run" });
      expect(again.code, again.out).toBe("0");
      expect(again.out).toContain(`is clean: nothing open; handed off: ${wt} (dry run`);
    } finally {
      git(main, "worktree", "remove", "--force", wt);
      git(main, "branch", "-q", "-D", "slice/w/5");
    }
  });

  it("a new session under the name drops the last one's hand-off; a continued one keeps it (RISA-1635)", async () => {
    const wt = join(loops, "w-6");
    git(main, "worktree", "add", "-q", "-b", "slice/w/6", wt, "dev");
    try {
      const session = { STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w", STUB_ARGS: "--dry-run" };
      const handOff = () => writeRecord(join(loops, ".sessions"), "prd-w", { kind: "prd", handedOff: [wt] });
      handOff();
      const fresh = await bye(session, ["prd-w", "--", "a prompt"]);
      expect(fresh.code, fresh.out).toBe("3");
      expect(fresh.out).toContain(`a worktree still out: ${wt}`);

      handOff();
      rmSync(state, { recursive: true, force: true });
      const continued = await bye(session, ["prd-w", "--", "--continue", "carry on"]);
      expect(continued.code, continued.out).toBe("0");
      expect(continued.out).toContain(`is clean: nothing open; handed off: ${wt} (dry run`);
    } finally {
      git(main, "worktree", "remove", "--force", wt);
      git(main, "branch", "-q", "-D", "slice/w/6");
    }
  });

  it("a slice reports only: it never ends the claude it runs under, and its stack is open", async () => {
    const wt = join(loops, "w-1");
    git(main, "worktree", "add", "-q", "-b", "slice/w/1", wt, "dev");
    const session = { STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w", STUB_CWD: wt };
    const r = await bye(session);
    expect(r.ended).toBe(false);
    expect(r.code).toBe("0");
    expect(r.out).toContain("bye: w-1 (slice) is clean: nothing open.");
    expect(r.out).toContain("send your hand-off message now");

    writeFileSync(join(wt, ".env.loop"), "SLOT=3\n"); // (ignored, as in the repo)
    rmSync(state, { recursive: true, force: true });
    const up = await bye(session);
    expect(up.code).toBe("3");
    expect(up.out).toContain(`a stack still up: ${wt} (pnpm prd stack down)`);
    expect(up.ended).toBe(false);
    git(main, "worktree", "remove", "--force", wt);
  });

  it("a backlog session counts only the backlog files in the main checkout", async () => {
    const session = { STUB_NAME: "backlog", STUB_KIND: "backlog" };
    writeFileSync(join(main, "notes.md"), "the user's own edit\n");
    const r = await bye({ ...session, STUB_ARGS: "--dry-run" });
    expect(r.code).toBe("0");
    expect(r.out).toContain("bye: backlog (backlog) is clean");
    writeFileSync(join(main, "plans/backlog.md"), "# Backlog\n\n- half written\n");
    rmSync(state, { recursive: true, force: true });
    const dirty = await bye({ ...session, STUB_ARGS: "--dry-run" });
    expect(dirty.code).toBe("3");
    expect(dirty.out).toContain(`uncommitted work: 1 file in ${main} (plans/backlog.md)`);
    git(main, "checkout", "--", "plans/backlog.md", "notes.md");
  });

  it("a backlog session counts a project's own backlog path, and no file at the default one (RISA-4799)", async () => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    config.paths.backlog = "work/tasks.md";
    const own = join(root, "own-paths.json");
    writeFileSync(own, JSON.stringify(config));
    const session = { STUB_NAME: "backlog", STUB_KIND: "backlog", RISA_CONFIG: own, STUB_ARGS: "--dry-run" };
    writeFileSync(join(main, "plans/backlog.md"), "# not the backlog here\n");
    const clean = await bye(session);
    expect(clean.code, clean.out).toBe("0");
    mkdirSync(join(main, "work"));
    writeFileSync(join(main, "work/tasks.md"), "# Backlog\n");
    rmSync(state, { recursive: true, force: true });
    const dirty = await bye(session);
    expect(dirty.code, dirty.out).toBe("3");
    expect(dirty.out).toContain("(work/tasks.md)");
    rmSync(join(main, "work"), { recursive: true });
    git(main, "checkout", "--", "plans/backlog.md");
  });
});
