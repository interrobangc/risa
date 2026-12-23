// A report is left to a live tender (agent-roles-tender slice 3): isReport and leftToTender
// (report-hold.ts), and `messages` / `messages --wait` / `messages --done` (message.ts) over a
// temp main checkout, mailbox and sessions folder. The live coordinator and tender are
// sleeping children under records that started with them (as coordinator-mailbox.test.mjs).
// The mailbox is on the file's one hub (hub-mailbox-fixture.ts, direct-messaging-4).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isReport, leftToTender, REPORT_MIN } from "../asks/report-hold.ts";
import { reportMessage } from "../asks/report.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { fileHere, hubMailbox, listHere, mailboxHub } from "../test-support/hub-mailbox-fixture.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
// The CLI's node starts, and the hub children they run, share one compile cache (RISA-4572).
const compileCache = useCompileCache();

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "message-front.ts");
const MESSAGES = pathToFileURL(join(HERE, "../messaging/messages.ts")).href;
const from = { project: "harbor", machine: "test-machine", session: null };
const REPORT = reportMessage({
  kind: "fault",
  what: "the lighthouse lamp flickers",
  evidence: "three logs",
  workaround: "reset it",
  session: "slice-lamp-2",
  project: "harbor",
});

describe("isReport", () => {
  it("is true for reportMessage's output of either kind", () => {
    for (const kind of ["fault", "inefficiency"]) {
      const text = reportMessage({
        kind,
        what: "w",
        evidence: "",
        workaround: "",
        session: "s",
        project: "p",
      });
      expect(isReport(text)).toBe(true);
    }
  });

  it("is false for a plain message and one merely containing the word", () => {
    expect(isReport("the release tag moved to v2")).toBe(false);
    expect(isReport("Report on the tide: Report (fault) from nowhere")).toBe(false);
    expect(isReport("a Report (fault) from someone, quoted")).toBe(false);
    expect(isReport(undefined)).toBe(false);
  });
});

describe("leftToTender", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const at = (min) => ({ text: REPORT, sentAt: new Date(now - min * 60_000).toISOString(), doneAt: null });
  const both = { tender: true, coordinator: true };

  it("holds a report at 29 minutes with both live, not at 31", () => {
    expect(REPORT_MIN).toBe(30);
    expect(leftToTender(at(29), both, now)).toBe(true);
    expect(leftToTender(at(31), both, now)).toBe(false);
  });

  it("holds nothing with no tender, no coordinator, a done report or a plain message", () => {
    expect(leftToTender(at(1), { tender: false, coordinator: true }, now)).toBe(false);
    expect(leftToTender(at(1), { tender: true, coordinator: false }, now)).toBe(false);
    expect(leftToTender({ ...at(1), doneAt: new Date(now).toISOString() }, both, now)).toBe(false);
    expect(leftToTender({ ...at(1), text: "hello" }, both, now)).toBe(false);
  });

  it("takes the window as a parameter", () => {
    expect(leftToTender(at(5), both, now, 10)).toBe(true);
    expect(leftToTender(at(5), both, now, 0)).toBe(false);
  });
});

/** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
beforeAll(async () => {
  hub = await mailboxHub("message-reports-hub-");
  // The first listing fills the compile cache: here, not in a case.
  const warm = tempDir("message-reports-warm-");
  const s = setup(warm);
  await s.send("the release tag moved to v2");
  const r = cli(s, []);
  removeTemp(warm);
  expect(r.status, r.stderr).toBe(0);
});
afterAll(async () => {
  await hub?.drop();
});

/** A temp main checkout (moved to the hub) with its sessions folder and mailbox, and the env every child runs with. */
function setup(root = testTempDir("message-reports-")) {
  const sessions = join(root, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const moved = hubMailbox(root, { ...hub, machine: "test-machine" });
  const box = moved.box;
  const env = childEnv({
    PATH: process.env.PATH,
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_SESSIONS_DIR: sessions,
    RISA_MESSAGES_DIR: box,
    RISA_CONSOLE_DIR: join(root, "console"),
    RISA_MACHINE_NAME: "test-machine",
    ...moved.env,
    ...compileCache(root),
  });
  const write = (name, pid) =>
    writeFileSync(
      join(sessions, `${name}.json`),
      JSON.stringify({ pid, kind: name, started: new Date().toISOString() }),
    );
  // The case's own seeds and reads reach the hub in this process (RISA-4544).
  const send = (text) => fileHere(root, [{ dir: box, message: { from, to: "harbor", text } }], env);
  const delivered = async () => (await listHere(box)).filter((m) => m.deliveredAt).map((m) => m.id);
  return { root, sessions, box, env, write, send, delivered };
}

/** A live process for a record: a sleep in a group of its own, stopped when the test ends. */
function liveProcess() {
  const r = runGroup("bash", ["-c", "sleep 600 </dev/null >/dev/null 2>&1 & echo $!"], {
    encoding: "utf8",
    limit: 600,
    hold: true,
  });
  const pid = Number(String(r.stdout).trim());
  expect(pid).toBeGreaterThan(0);
  return { pid, stop: () => r.stopGroup() };
}

/** A coordinator and a tender live (unless told otherwise), around FN. */
async function withLive(s, fn, { tender = true } = {}) {
  const c = liveProcess();
  const t = tender ? liveProcess() : null;
  try {
    s.write("coordinator", c.pid);
    if (t) s.write("tender", t.pid);
    return await fn();
  } finally {
    c.stop();
    t?.stop();
  }
}

const cli = (s, args, env = {}, limit = 30) =>
  runGroup("node", [CLI, "messages", ...args, "--main", s.root], {
    encoding: "utf8",
    limit,
    env: { ...s.env, RISA_SESSION_NAME: "coordinator", ...env },
  });

describe("messages", () => {
  it("with both live lists a plain message, leaves out a fresh report and counts it", async () => {
    const s = setup();
    await s.send("the release tag moved to v2");
    await s.send(REPORT);
    await withLive(s, async () => {
      const r = cli(s, []);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("the release tag moved to v2");
      expect(r.stdout).not.toContain("lamp flickers");
      expect(r.stdout.trimEnd().split("\n").at(-1)).toBe("1 reports with the tender");
      const j = cli(s, ["--json"]);
      expect(JSON.parse(j.stdout).map((m) => m.id)).toEqual(["m1"]);
      expect(await s.delivered()).toEqual([]);
    });
  });

  it("with no tender record lists both", async () => {
    const s = setup();
    await s.send("the release tag moved to v2");
    await s.send(REPORT);
    await withLive(
      s,
      () => {
        const r = cli(s, []);
        expect(r.stdout).toContain("lamp flickers");
        expect(r.stdout).not.toContain("with the tender");
      },
      { tender: false },
    );
  });

  it("with RISA_REPORT_MIN=0 lists both", async () => {
    const s = setup();
    await s.send("the release tag moved to v2");
    await s.send(REPORT);
    await withLive(s, async () => {
      const r = cli(s, [], { RISA_REPORT_MIN: "0" });
      expect(r.stdout).toContain("the release tag moved to v2");
      expect(r.stdout).toContain("lamp flickers");
      expect(r.stdout).not.toContain("with the tender");
    });
  });

  it("--held --json lists each held report's sender, age, holder and hand-over time, [] with none held", async () => {
    const s = setup();
    await s.send("the release tag moved to v2");
    await s.send(REPORT);
    await withLive(s, async () => {
      const rows = JSON.parse(cli(s, ["--held", "--json"]).stdout);
      expect(rows.map((r) => r.id)).toEqual(["m2"]);
      const [r] = rows;
      expect(Object.keys(r).sort()).toEqual(["ageSec", "from", "handOverAt", "holder", "id", "sentAt"]);
      expect(r.from).toEqual(from);
      expect(r.holder).toBe("tender");
      expect(r.ageSec).toBeGreaterThanOrEqual(0);
      expect(r.ageSec).toBeLessThan(REPORT_MIN * 60);
      expect(Date.parse(r.handOverAt) - Date.parse(r.sentAt)).toBe(REPORT_MIN * 60_000);
      expect(await s.delivered()).toEqual([]);
    });
    expect(JSON.parse(cli(s, ["--held", "--json"]).stdout)).toEqual([]);
  });

  it("--done marks a held report done", async () => {
    const s = setup();
    await s.send(REPORT);
    await withLive(s, async () => {
      const r = cli(s, ["--done", "m1"]);
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe("m1 done");
      expect(await listHere(s.box)).toEqual([]);
      expect(cli(s, []).stdout.trim()).toBe("no messages");
    });
  });
});

describe("messages --wait", () => {
  it("over one fresh report takes it when its short window ends, not before", async () => {
    const s = setup();
    // The window: 4 s from now. No RISA_MESSAGES_POLL_MS: the watch's 15 s read would be too late,
    // so only the window's timer takes it in time.
    const min = 4 / 60;
    await s.send(REPORT);
    const check = `import { listMessages } from ${JSON.stringify(MESSAGES)};
console.log("delivered " + listMessages(process.env.WAIT_BOX).filter((m) => m.deliveredAt).length);`;
    const script = `start=$(date +%s)
node "$WAIT_CLI" messages --wait --main "$WAIT_MAIN" > "$WAIT_OUT" &
w=$!
sleep 1
node --input-type=module -e "$WAIT_CHECK"
cat "$WAIT_OUT"
echo "--"
wait $w
echo "exit $? after $(( $(date +%s) - start ))"
cat "$WAIT_OUT"`;
    await withLive(s, async () => {
      const r = runGroup("bash", ["-c", script], {
        encoding: "utf8",
        limit: 30,
        env: {
          ...s.env,
          RISA_SESSION_NAME: "coordinator",
          RISA_REPORT_MIN: String(min),
          WAIT_CLI: CLI,
          WAIT_MAIN: s.root,
          WAIT_BOX: s.box,
          WAIT_OUT: join(s.root, "wait.out"),
          WAIT_CHECK: check,
        },
      });
      expect(r.stderr).toBe("");
      const [before, after] = r.stdout.split("--\n");
      expect(before.trim()).toBe("delivered 0");
      const m = /^exit 0 after (\d+)$/m.exec(after);
      expect(m).not.toBeNull();
      expect(Number(m[1])).toBeGreaterThanOrEqual(3);
      expect(Number(m[1])).toBeLessThan(12);
      expect(after).toContain("lamp flickers");
      expect(await s.delivered()).toEqual(["m1"]);
    });
  });
});
