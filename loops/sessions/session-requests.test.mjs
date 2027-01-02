// Named backlog sessions on request (request-store.ts and its neighbours): the store, the pure
// decision and the command, against temporary folders. All text is fictional.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { START_GRACE_MS } from "../dispatch/keep-alive.ts";
import { requestStep } from "../test-support/dispatch-calls.ts";
import { MAX_TEXT, listNotices } from "../attention/door.ts";
import { raiseSeq, readSeq } from "../shared/folder-seq.ts";
import { entries, outboxDir } from "../messaging/outbox.ts";
import { cancelRequest, requestDecision, settleRequest, waitOutcome } from "./request-decision.ts";
import { LOCK_STALE_MS, takeOverStaleLock, withRequestLock } from "./request-lock.ts";
import { fileRequest } from "./request-plan-edit.ts";
import {
  KEEP_SETTLED_MS,
  createRequest,
  openRequest,
  readRequests,
  stampRequest,
  validName,
  RequestsDown,
} from "./request-store.ts";
import { pendingPart, requestLine, requestNotice, retryCommand } from "./request-text.ts";
import { thisMachine } from "../store/live-backend.ts";
import { sessionCommand, waitLoop } from "./session-command.ts";
import { RequestError, isRequestError } from "./request-error.ts";
import { HubDown } from "../store/hub-db.ts";
import { inProcess } from "../test-support/in-process.ts";
import { SESSION_SH, copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { lineWith } from "../test-support/line-with.ts";

const compileCache = useCompileCache();

const HERE = new URL(".", import.meta.url).pathname;
const NOW = Date.parse("2026-11-22T12:00:00Z");
let root, dir;

beforeAll(() => {
  root = realpathSync(tempDir("session-requests-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  dir = join(root, "requests");
  rmSync(dir, { recursive: true, force: true });
});

const req = (id, name, extra = {}) => ({
  id,
  kind: "backlog",
  name,
  session: `backlog-${name}`,
  remote: `backlog - ${name}`,
  model: "opus",
  brief: null,
  from: null,
  requestedAt: new Date(NOW - 60_000).toISOString(),
  state: "pending",
  ...extra,
});
const decide = (facts) =>
  requestDecision({ processes: [], now: NOW, startGraceMs: START_GRACE_MS, ...facts });

/** `session ARGS` in this process; PLACE: the folders it is given. Its exit is the front's (session-front.ts). */
const command = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ place = {}) =>
  inProcess(
    async () => {
      const none = () => [];
      const never = () => {
        throw new Error("not expected here");
      };
      const given = { plans: never, send: never, report: never, topics: none, chat: never };
      const was = process.exitCode;
      process.exitCode = 0;
      try {
        await sessionCommand(args, given);
        return process.exitCode;
      } catch (e) {
        if (!isRequestError(e)) throw e;
        console.error(e.message);
        return 2;
      } finally {
        process.exitCode = was;
      }
    },
    {
      env: {
        ...process.env,
        RISA_REQUESTS_DIR: dir,
        RISA_SESSIONS_DIR: join(root, "no-sessions"),
        ...place,
      },
    },
  );

describe("names", () => {
  it("takes lowercase words and dashes only", () => {
    for (const n of ["reminders", "sort-the-labels", "b2"]) expect(validName(n)).toBe(true);
    for (const n of ["", "Caps", "a b", "-a", "a-", "a--b", "a_b", "a/b", "x".repeat(41)])
      expect(validName(n)).toBe(false);
  });
});

describe("the store", () => {
  it("files requests with fresh ids, copying the brief in", () => {
    const brief = join(root, "brief.md");
    writeFileSync(brief, "Fictional brief.\n");
    const a = createRequest(dir, { name: "one", brief, from: "backlog", now: NOW });
    const b = createRequest(dir, { name: "two", now: NOW });
    expect([a.id, b.id]).toEqual(["r1", "r2"]);
    expect(a).toMatchObject({
      session: "backlog-one",
      remote: "backlog - one",
      model: "opus",
      from: "backlog",
      state: "pending",
    });
    expect(a.brief).not.toBe(brief);
    expect(readFileSync(a.brief, "utf8")).toBe("Fictional brief.\n");
    expect(readRequests(dir).map((r) => r.id)).toEqual(["r1", "r2"]);
  });

  it("files a researcher and a task as backlog-kind sessions with their role, a task on sonnet", () => {
    const brief = join(root, "brief.md");
    writeFileSync(brief, "Fictional steps.\n");
    const researcher = createRequest(dir, { name: "tides", role: "researcher", now: NOW });
    const task = createRequest(dir, { name: "ship-v1-2-3", role: "task", brief, now: NOW });
    const both = { kind: "backlog", state: "pending" };
    expect(researcher).toMatchObject({
      ...both,
      role: "researcher",
      model: "opus",
      session: "researcher-tides",
      remote: "researcher - tides",
    });
    expect(task).toMatchObject({
      ...both,
      role: "task",
      model: "sonnet",
      session: "task-ship-v1-2-3",
      remote: "task - ship-v1-2-3",
    });
    expect(createRequest(dir, { name: "chore", role: "task", brief, model: "opus", now: NOW }).model).toBe(
      "opus",
    );
    const plain = createRequest(dir, { name: "plain", now: NOW });
    expect(plain).toMatchObject({ session: "backlog-plain", remote: "backlog - plain" });
    expect(plain).not.toHaveProperty("role");
  });

  it("refuses an unknown role, and a task with no brief", () => {
    expect(() => createRequest(dir, { name: "ok", role: "hotfix" })).toThrow(/not a role: hotfix/);
    expect(() => createRequest(dir, { name: "ok", role: "task" })).toThrow(/--brief/);
    expect(readRequests(dir)).toEqual([]);
  });

  it("stores a request on another program's model, and refuses one no program runs, storing nothing", () => {
    expect(
      createRequest(dir, { name: "tides", role: "researcher", model: "gpt-test", now: NOW }),
    ).toMatchObject({
      role: "researcher",
      model: "gpt-test",
    });
    expect(() => createRequest(dir, { name: "ebb", model: "warble-3" })).toThrow('"warble-3"');
    expect(readRequests(dir).map((r) => r.name)).toEqual(["tides"]);
  });

  it("refuses a bad name or model", () => {
    expect(() => createRequest(dir, { name: "Bad Name" })).toThrow(/lowercase/);
    expect(() => createRequest(dir, { name: "ok", model: "a b" })).toThrow(/not a model/);
  });

  it("drops a request and its brief a day after it settled, and never reuses its id", () => {
    const brief = join(root, "brief.md");
    writeFileSync(brief, "Fictional brief.\n");
    const a = createRequest(dir, { name: "one", brief, now: NOW });
    settleRequest(dir, a.id, { state: "opened", now: NOW });
    const later = NOW + KEEP_SETTLED_MS + 1000;
    const b = createRequest(dir, { name: "two", now: later });
    expect(b.id).toBe("r2");
    expect(existsSync(a.brief)).toBe(false);
    expect(readRequests(dir).map((r) => r.id)).toEqual(["r2"]);
  });

  it("keeps the mark at the higher id when a lower raise lands last", () => {
    // Two requests filed together: r2's raise finishes first, then r1's lands
    // late (the check-then-rename used to leave .seq at 1 here, and r2 reused).
    const a = createRequest(dir, { name: "one", now: NOW });
    const b = createRequest(dir, { name: "two", now: NOW });
    expect([a.id, b.id]).toEqual(["r1", "r2"]);
    raiseSeq(dir, 1);
    expect(readSeq(dir)).toBe(2);
    for (const r of [a, b]) settleRequest(dir, r.id, { state: "opened", now: NOW });
    expect(createRequest(dir, { name: "three", now: NOW + KEEP_SETTLED_MS + 1000 }).id).toBe("r3");
    expect(readRequests(dir).map((r) => r.id)).toEqual(["r3"]);
  });

  it("carries an old .seq file over", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".seq"), "7\n");
    expect(createRequest(dir, { name: "after-the-old-mark", now: NOW }).id).toBe("r8");
    expect(existsSync(join(dir, ".seq"))).toBe(false);
    expect(readSeq(dir)).toBe(8);
  });

  // Worker threads held at one barrier (Atomics, no sleeps), then all running
  // `task` together: (module, data) => result, data being one of `inputs`.
  const atBarrier = async (/** @type {string} */ task, /** @type {unknown[]} */ inputs) => {
    const go = new Int32Array(new SharedArrayBuffer(4));
    const modules = {
      requests: new URL("./request-store.ts", import.meta.url).href,
      seq: new URL("../shared/folder-seq.ts", import.meta.url).href,
    };
    const code = `
      const { parentPort, workerData } = require("node:worker_threads");
      Promise.all([import(workerData.modules.requests), import(workerData.modules.seq)]).then(([requests, seq]) => {
        parentPort.postMessage("ready");
        Atomics.wait(workerData.go, 0, 0);
        parentPort.postMessage({ result: (${task})({ ...requests, ...seq }, workerData.data) });
      });
    `;
    const workers = inputs.map((data) => new Worker(code, { eval: true, workerData: { modules, go, data } }));
    try {
      const ready = workers.map((w) => new Promise((resolve) => w.once("message", resolve)));
      const results = workers.map(
        (w) =>
          new Promise((resolve, reject) => {
            w.on("error", reject);
            w.on("message", (m) => m?.result !== undefined && resolve(m.result));
          }),
      );
      await Promise.all(ready);
      Atomics.store(go, 0, 1);
      Atomics.notify(go, 0);
      return await Promise.all(results);
    } finally {
      await Promise.all(workers.map((w) => w.terminate()));
    }
  };

  it("never reuses an id or lowers the mark when requests are filed at once", async () => {
    const WORKERS = 8;
    const EACH = 5;
    const inputs = Array.from({ length: WORKERS }, (_, n) => ({ dir, n, each: EACH, now: NOW }));
    const ids = (
      await atBarrier(
        `({ createRequest }, { dir, n, each, now }) =>
          Array.from({ length: each }, (_, i) => createRequest(dir, { name: "w" + n + "-" + i, now }).id)`,
        inputs,
      )
    ).flat();
    const total = WORKERS * EACH;
    expect(new Set(ids).size).toBe(total);
    expect(readSeq(dir)).toBe(total);
    for (const r of readRequests(dir)) settleRequest(dir, r.id, { state: "opened", now: NOW });
    expect(createRequest(dir, { name: "later", now: NOW + KEEP_SETTLED_MS + 1000 }).id).toBe(`r${total + 1}`);
  });

  it("keeps the highest mark when raises in every order run at once", async () => {
    // Each worker raises the same marks in its own order, so lower raises land
    // after higher ones on every thread.
    mkdirSync(dir, { recursive: true });
    const marks = Array.from({ length: 20 }, (_, i) => i + 1);
    const orders = [
      marks,
      [...marks].reverse(),
      ...[3, 7, 11, 13, 17, 19].map((k) => marks.map((_, i) => ((i * k) % 20) + 1)),
    ];
    await atBarrier(
      `({ raiseSeq }, { dir, order }) => { for (const n of order) raiseSeq(dir, n); return true; }`,
      orders.map((order) => ({ dir, order })),
    );
    expect(readSeq(dir)).toBe(20);
    expect(createRequest(dir, { name: "next", now: NOW }).id).toBe("r21");
  });

  it("status lists only the pending ones", () => {
    expect(pendingPart(dir)).toBe("");
    const a = createRequest(dir, { name: "one", now: NOW });
    createRequest(dir, { name: "two", now: NOW });
    settleRequest(dir, a.id, { state: "refused", why: "fictional", now: NOW });
    const part = pendingPart(dir);
    expect(part).toContain("SESSION REQUESTS: 1 pending");
    expect(part).toContain("backlog - two");
    expect(part).not.toContain("backlog - one");
  });
});

describe("a plan-edit task (RISA-3098)", () => {
  const plan = [
    "# Fictional plan",
    "",
    "## Slice 1: the lanterns",
    "",
    "Stack: no · Tests: unit",
    "",
    "## Slice 11: the tide tables",
    "",
    "Stack: no · Model: opus",
    "",
    "Build: the harbour's tide table, read aloud.",
    "",
  ].join("\n");
  const task = (line) => {
    const brief = join(root, "plan-edit.md");
    writeFileSync(brief, `Steps:\n\n- ${line}\n- Save it: risa backlog plans save tides.\n`);
    return fileRequest(dir, { name: "tides-slice11", role: "task", brief }, (t) =>
      t === "tides" ? plan : null,
    );
  };

  it("files nothing for an edit the plan already holds, and says so", () => {
    for (const line of [
      "Plan edit: tides slice 11, Model: opus",
      "Plan edit: tides slice 11 adds: `the harbour's tide table`",
    ]) {
      const r = task(line);
      expect(r.held, line).toContain("tides");
      expect(r.request).toBeUndefined();
    }
    expect(readRequests(dir)).toEqual([]);
  });

  it("refuses the command's --interactive on a task before it reads the plan (RISA-5728)", async () => {
    const brief = join(root, "marked-task.md");
    writeFileSync(brief, "Plan edit: tides slice 11, Model: opus\n");
    vi.stubEnv("RISA_REQUESTS_DIR", dir);
    const never = () => {
      throw new Error("read");
    };
    await expect(
      sessionCommand(["request", "task", "tides", "--interactive", "--brief", brief], {
        plans: never,
        send: never,
        topics: never,
      }),
    ).rejects.toThrow(/no --interactive/);
    vi.unstubAllEnvs();
  });

  it("files the task as before for an edit the plan lacks, or one it can't read", () => {
    for (const line of [
      "Plan edit: tides slice 1, Model: opus",
      "Plan edit: tides slice 11, Model: sonnet",
      "Plan edit: tides slice 1 adds: the harbour's tide table",
      "Plan edit: reefs slice 11, Model: opus",
      "Set slice 11's model to opus.",
    ])
      expect(task(line).request, line).toMatchObject({ role: "task", state: "pending" });
    expect(readRequests(dir)).toHaveLength(5);
  });

  it("files the task when the plan can't be read, with one line naming the failure", () => {
    const brief = join(root, "plan-edit.md");
    writeFileSync(brief, "Steps:\n\n- Plan edit: tides slice 11, Model: opus\n");
    const lines = [];
    const r = fileRequest(
      dir,
      { name: "tides-slice11", role: "task", brief },
      () => {
        throw new Error("the planning store is unreachable");
      },
      (line) => lines.push(line),
    );
    expect(r.request).toMatchObject({ role: "task", state: "pending" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("tides");
    expect(lines[0]).toContain("the planning store is unreachable");
  });
});

describe("the notice", () => {
  it("words the notice both ways", () => {
    expect(requestNotice(req("r1", "a", { from: "backlog" }), { opened: true })).toEqual(
      lineWith("r1 (for backlog)", "`backlog - a`"),
    );
    expect(requestNotice(req("r1", "a"), { opened: false, why: "fictional" })).toEqual(
      lineWith("r1", "`backlog - a`", "not opened", "fictional"),
    );
  });

  it("keeps a notice with long names and a long error within the board, with its id and outcome", () => {
    const name = "x".repeat(40);
    const from = `backlog-${"y".repeat(40)}`;
    const why = `its tab didn't open (${"fictional opener error ".repeat(12)})`;
    const refused = requestNotice(req("r12", name, { from }), { opened: false, why });
    expect(refused.length).toBeLessThanOrEqual(MAX_TEXT);
    expect(refused).toMatch(
      /^request r12 \(for backlog-y+…?\): `backlog - x+…?` not opened: its tab didn't open/,
    );
    expect(refused).toMatch(/…$/);
    const opened = requestNotice(req("r12", name, { from }), { opened: true });
    expect(opened.length).toBeLessThanOrEqual(MAX_TEXT);
    expect(opened).toMatch(/^request r12 \(for backlog-y+…?\): opened `backlog - x+…?`$/);
    // Even a requester's name past the board alone leaves the id and the outcome.
    const huge = requestNotice(req("r12", name, { from: "z".repeat(400) }), {
      opened: false,
      why: "\n".repeat(3) + why,
    });
    expect(huge.length).toBeLessThanOrEqual(MAX_TEXT);
    expect(huge).toMatch(/^request r12 \(for z+…\): `backlog - x+…?` not opened: its tab/);
  });
});

describe("the open line", () => {
  const sh = (/** @type {string} */ s) => (s.startsWith("--") ? s : `'${s}'`);
  const line = (extra) =>
    requestLine({
      request: req("r1", "tides", extra),
      main: "/m",
      wrapper: "/t/loops/sessions/session.sh",
      sh,
    });

  it("opens a record with no role as a plain backlog session, its brief falling back to none", () => {
    expect(line({ brief: "/b.md" })).toBe(
      `cd '/m' && prompt="$('/t/loops/prompt.sh' backlog --name 'tides' --brief '/b.md' || '/t/loops/prompt.sh' backlog --name 'tides')" && exec '/t/loops/sessions/session.sh' backlog-tides --kind backlog --managed --headless -- --model 'opus' --remote-control 'backlog - tides' "$prompt"`,
    );
  });

  it("opens it on this release by its name alone, and on an older one, which knows no mark, as that one can (RISA-5728)", () => {
    const bin = testTempDir("open-backlog-");
    const wrapper = join(bin, "session.sh");
    /** Runs the line on a release whose session.sh takes OPTIONS and whose prompt fails on REFUSES: the wrapper's arguments. */
    const opened = (/** @type {string} */ options, /** @type {string} */ refuses, extra = {}) => {
      const capture = `#!/usr/bin/env bash\n# ${options}\nprintf '%s\\n' "$@"\n`;
      const prompt = `#!/usr/bin/env bash\n[[ " $* " != *" ${refuses} "* ]] || exit 2\necho "prompt: $*"\n`;
      writeFileSync(wrapper, capture, { mode: 0o755 });
      writeFileSync(join(bin, "prompt.sh"), prompt, { mode: 0o755 });
      const request = req("r1", "tides", { brief: "/b.md", ...extra });
      const r = runGroup("bash", ["-c", requestLine({ request, main: bin, wrapper, sh })], {
        encoding: "utf8",
      });
      return r.status === 0 ? r.stdout.trimEnd().split("\n") : null;
    };
    const args = (/** @type {string} */ prompt, /** @type {string[]} */ ...mark) => [
      ...["backlog-tides", "--kind", "backlog", ...mark, "--managed", "--headless", "--"],
      ...["--model", "opus", "--remote-control", "backlog - tides", `prompt: ${prompt}`],
    ];
    const now = "--role --interactive";
    expect(opened(now, "nothing")).toEqual(args("backlog --name tides --brief /b.md"));
    expect(opened(now, "--brief")).toEqual(args("backlog --name tides"));
    // A named prompt that fails opens nothing: never one with the main session's prompt.
    expect(opened(now, "--name")).toBeNull();
    const marked = { interactive: true };
    expect(opened(now, "--brief", marked)).toEqual(
      args("backlog --name tides --interactive", "--interactive"),
    );
    expect(opened(now, "--interactive", marked)).toBeNull();
    const older = "--role";
    expect(opened(older, "--name")).toEqual(args("backlog --brief /b.md"));
    expect(opened(older, "--brief")).toEqual(args("backlog"));
    expect(opened(older, "--name", marked)).toBeNull();
  });

  it("passes a researcher's role to the wrapper and renders its prompt, the brief optional", () => {
    const opened = line({ role: "researcher" });
    expect(opened).toContain("backlog-tides --kind backlog --role researcher --managed --headless --");
    expect(opened).toContain(`prompt="$('/t/loops/prompt.sh' researcher 'tides')"`);
    expect(line({ role: "researcher", brief: "/b.md" })).toContain(
      `prompt="$('/t/loops/prompt.sh' researcher 'tides' --brief '/b.md' || '/t/loops/prompt.sh' researcher 'tides')"`,
    );
  });

  it("passes the mark to the wrapper and the prompt, for a marked request alone (RISA-5728)", () => {
    for (const role of ["researcher", undefined]) {
      const opened = line({ role, interactive: true });
      expect(opened).toMatch(/--interactive --managed/);
      expect(opened).toMatch(/prompt\.sh' (researcher|backlog --name) 'tides' --interactive/);
      expect(line({ role })).not.toContain("--interactive");
    }
  });

  it("names the program of another program's model, renders its prompt for it, and gives no Remote Control name", () => {
    const opened = line({ role: "researcher", model: "gpt-test" });
    expect(opened).toContain("--managed --headless --cli codex -- --model 'gpt-test' \"$prompt\"");
    expect(opened).toContain("RISA_AGENT_CLI=codex '/t/loops/prompt.sh' researcher 'tides'");
    expect(opened).not.toContain("--remote-control");
  });

  it("tells the wrapper a model named in the request was asked for, the role's usual one too, and no other", () => {
    const usual = createRequest(dir, { name: "eddy", role: "researcher", now: NOW });
    const named = createRequest(dir, { name: "swell", role: "researcher", model: usual.model, now: NOW });
    expect(named.model).toBe(usual.model);
    expect(line({ role: "researcher", modelAsked: named.modelAsked })).toContain(
      "--managed --model-by asked --headless",
    );
    expect(line({ role: "researcher", modelAsked: usual.modelAsked })).not.toContain("--model-by");
  });

  it("renders a task's prompt from its brief alone: no brief-less fallback", () => {
    const opened = line({ role: "task", model: "sonnet", brief: "/b.md" });
    expect(opened).toContain("--kind backlog --role task --managed --headless -- --model 'sonnet'");
    expect(opened).toContain(`prompt="$('/t/loops/prompt.sh' task 'tides' --brief '/b.md')"`);
  });

  it("opens nothing when the prompt fails, and passes the rendered prompt when it renders", () => {
    // Stub scripts: the wrapper keeps its last argument (the prompt); the prompt prints, then exits CODE.
    const bin = join(root, "open-line");
    mkdirSync(bin, { recursive: true });
    const marker = join(bin, "opened");
    const wrapper = join(bin, "session.sh");
    writeFileSync(wrapper, `#!/usr/bin/env bash\nprintf '%s' "\${@: -1}" > '${marker}'\n`);
    chmodSync(wrapper, 0o755);
    const prompt = (/** @type {number} */ code) => {
      writeFileSync(join(bin, "prompt.sh"), `#!/usr/bin/env bash\necho "the steps"\nexit ${code}\n`);
      chmodSync(join(bin, "prompt.sh"), 0o755);
    };
    const open = () => {
      const request = req("r1", "tides", { role: "task", model: "sonnet", brief: "/b.md" });
      return runGroup("bash", ["-c", requestLine({ request, main: bin, wrapper, sh })], { encoding: "utf8" });
    };
    prompt(1);
    expect(open().status).not.toBe(0);
    expect(existsSync(marker)).toBe(false);
    prompt(0);
    expect(open().status).toBe(0);
    expect(readFileSync(marker, "utf8")).toBe("the steps");
  });
});

describe("the command", () => {
  // Started as itself where its arguments, its exit and what the front hands it are looked at.
  const started = (...args) =>
    spawnSync("node", [join(HERE, "../commands/session-front.ts"), ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        RISA_REQUESTS_DIR: dir,
        RISA_SESSIONS_DIR: join(root, "no-sessions"),
      },
    });

  it("files a good name, prints its id, and lists it as JSON", async () => {
    const r = started("request", "backlog", "reminders", "--for", "triage", "--model", "sonnet");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("r1");
    const [listed] = JSON.parse((await command(["requests", "--json"])).stdout);
    expect(listed).toMatchObject({
      id: "r1",
      session: "backlog-reminders",
      model: "sonnet",
      state: "pending",
    });
    expect((await command(["requests"])).stdout).toContain("r1  pending  backlog - reminders");
  });

  it("files a brief", async () => {
    const brief = join(root, "cli-brief.md");
    writeFileSync(brief, "Fictional brief.\n");
    expect((await command(["request", "backlog", "one", "--for", "card", "--brief", brief])).status).toBe(0);
    expect(readFileSync(readRequests(dir)[0].brief, "utf8")).toBe("Fictional brief.\n");
  });

  it("refuses a bad name, an unreadable or empty brief, another kind and bad options, filing nothing", async () => {
    const empty = join(root, "empty.md");
    writeFileSync(empty, "  \n");
    mkdirSync(dir, { recursive: true });
    for (const args of [
      ["request", "backlog", "Bad Name"],
      ["request", "backlog", "ok", "--for", "card", "--brief", join(root, "missing.md")],
      ["request", "backlog", "ok", "--for", "card", "--brief", empty],
      ["request", "hotfix", "ok"],
      ["request", "task", "ok"],
      ["request", "backlog", "ok", "--nope", "x"],
      ["request", "backlog"],
      ["nonsense"],
    ]) {
      const r = await command(args);
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.stderr, args.join(" ")).not.toBe("");
    }
    expect(readRequests(dir)).toEqual([]);
  });

  it("files the mark and what a backlog session is for; one with no reason is refused, naming the researcher (RISA-5728)", async () => {
    expect((await command(["request", "researcher", "tides", "--interactive"])).status).toBe(0);
    expect((await command(["request", "backlog", "lists", "--for", "items"])).status).toBe(0);
    const [marked, plain] = readRequests(dir);
    expect(marked).toMatchObject({ name: "tides", interactive: true });
    expect(plain).toMatchObject({ name: "lists", for: "items" });
    expect(plain).not.toHaveProperty("interactive");
    expect((await command(["requests"])).stdout).toContain("researcher - tides (interactive)");
    const bare = await command(["request", "backlog", "why"]);
    expect(bare.status).toBe(2);
    for (const word of ["triage", "items", "card", "prd", "session request researcher why"])
      expect(bare.stderr).toContain(word.replace("prd", "prd"));
    const brief = join(root, "marked-steps.md");
    writeFileSync(brief, "Fictional steps.\n");
    for (const args of [
      ["backlog", "x", "--for", "fun"],
      ["researcher", "x", "--for", "card"],
      ["task", "x", "--brief", brief, "--interactive"],
    ])
      expect((await command(["request", ...args])).status, args.join(" ")).toBe(2);
    expect(readRequests(dir)).toHaveLength(2);
  });

  it("files a researcher and a task by role", async () => {
    const brief = join(root, "cli-steps.md");
    writeFileSync(brief, "Fictional steps.\n");
    expect((await command(["request", "researcher", "tides"])).status).toBe(0);
    expect(started("request", "task", "ship-v1", "--brief", brief).status).toBe(0);
    expect(readRequests(dir).map((r) => [r.session, r.role, r.model])).toEqual([
      ["researcher-tides", "researcher", "opus"],
      ["task-ship-v1", "task", "sonnet"],
    ]);
  });

  it("files no lead it refuses: with no hub to keep it, no brief, or the mark", async () => {
    const brief = join(root, "lead-brief.md");
    writeFileSync(brief, "Fictional area.\n");
    for (const args of [["--brief", brief], [], ["--brief", brief, "--interactive"]]) {
      const r = await command(["request", "lead", "tides", ...args]);
      expect([r.status, r.stderr], args.join(" ")).toEqual([2, expect.stringMatching(/\S/)]);
    }
    expect(readRequests(dir)).toEqual([]);
  });

  it("refuses an unknown role with the usage", async () => {
    const r = started("request", "scribe", "ok");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("pnpm prd:");
    expect(r.stderr).toContain("request backlog|researcher|lead|task <name>");
  });

  it("lists a settled request's failed notice", async () => {
    const r = createRequest(dir, { name: "quiet", now: Date.now() });
    settleRequest(dir, r.id, { state: "opened", noticeFailed: "a fictional board error" });
    expect((await command(["requests"])).stdout).toContain(
      `${r.id}  opened  backlog - quiet  from -, ${r.requestedAt} (its notice failed: a fictional board error)`,
    );
  });

  it("says nothing is pending", async () => {
    expect(JSON.parse((await command(["requests", "--json"])).stdout)).toEqual([]);
    const said = await command(["requests"]);
    expect([said.status, said.stdout]).toEqual([0, expect.stringMatching(/^\S.*\n$/)]);
  });

  it("lists an older file (no openingAt, retried or confirmedAt) as before, and a failed one with its why", async () => {
    mkdirSync(dir, { recursive: true });
    const old = req("r1", "older", { state: "opened", doneAt: new Date().toISOString() });
    writeFileSync(join(dir, "r1.json"), JSON.stringify(old));
    const f = createRequest(dir, { name: "dud", now: Date.now() });
    settleRequest(dir, f.id, { state: "failed", why: "no record found" });
    const out = (await command(["requests"])).stdout;
    expect(out).toContain(`r1  opened  backlog - older  from -, ${old.requestedAt}\n`);
    expect(out).toContain(`${f.id}  failed  backlog - dud  from -, ${f.requestedAt}: no record found`);
  });
});

describe("session wait", () => {
  const sessions = () => join(root, "wait-sessions");
  const wait = (...args) => command(["wait", ...args], { RISA_SESSIONS_DIR: sessions() });
  const started = (...args) =>
    runGroup("node", [join(HERE, "../commands/session-front.ts"), "wait", ...args], {
      encoding: "utf8",
      env: { ...process.env, RISA_REQUESTS_DIR: dir, RISA_SESSIONS_DIR: sessions() },
      limit: 30,
    });
  /** A record of a live process (a sleeping child) under NAME, started now. */
  const liveRecord = (name) => {
    const child = spawnGroup("sleep", ["30"], { stdio: "ignore", limit: 60 });
    mkdirSync(sessions(), { recursive: true });
    const record = {
      pid: child.pid,
      kind: "backlog",
      started: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    };
    writeFileSync(join(sessions(), `${name}.json`), JSON.stringify(record));
  };
  beforeEach(() => rmSync(sessions(), { recursive: true, force: true }));

  // An older file (no openingAt) isn't watched: its session's record confirms it.
  it("confirms an older file by a live record started at or after its doneAt", async () => {
    const r = createRequest(dir, { name: "up" });
    settleRequest(dir, r.id, { state: "opened" });
    liveRecord("backlog-up");
    const w = await wait(r.id, "--timeout", "5");
    expect([w.status, w.stdout.trim()]).toEqual([0, "confirmed"]);
  });

  it("confirms an older file by a record that ended with exit 0, not by one from before its doneAt", async () => {
    const r = createRequest(dir, { name: "done" });
    settleRequest(dir, r.id, { state: "opened", now: Date.now() + 60_000 });
    mkdirSync(sessions(), { recursive: true });
    const ended = (started) => ({ pid: 1, started, ended: started, exit: 0 });
    writeFileSync(join(sessions(), "backlog-done.json"), JSON.stringify(ended(new Date().toISOString())));
    expect((await wait(r.id, "--timeout", "0")).status).toBe(2);
    writeFileSync(
      join(sessions(), "backlog-done.json"),
      JSON.stringify(ended(new Date(Date.now() + 120_000).toISOString())),
    );
    expect((await wait(r.id, "--timeout", "0")).status).toBe(0);
  });

  it("fails an older file whose session's record ended with a failure", async () => {
    const r = createRequest(dir, { name: "crash" });
    settleRequest(dir, r.id, { state: "opened" });
    mkdirSync(sessions(), { recursive: true });
    const at = new Date(Date.now() + 60_000).toISOString();
    writeFileSync(
      join(sessions(), "backlog-crash.json"),
      JSON.stringify({ pid: 1, started: at, ended: at, exit: 3 }),
    );
    const w = await wait(r.id);
    expect([w.status, w.stdout.trim()]).toEqual([1, lineWith(/^failed: backlog-crash\b.*\bexit 3\b/)]);
  });

  it("exits 1 with the why for a refused or a failed request", async () => {
    for (const state of /** @type {const} */ (["refused", "failed"])) {
      const r = createRequest(dir, { name: `no-${state}` });
      settleRequest(dir, r.id, { state, why: `a fictional ${state} reason` });
      const w = await wait(r.id);
      expect([w.status, w.stdout.trim()]).toEqual([1, `${state}: a fictional ${state} reason`]);
    }
  });

  it("waits while pending and exits 2 at its timeout", () => {
    const r = createRequest(dir, { name: "later" });
    const w = started(r.id, "--timeout", "1");
    expect([w.status, w.stdout.trim()]).toEqual([2, "waiting"]);
  });
});

describe("session wait rides out a dropped hub connection (RISA-4282)", () => {
  const confirmed = { id: "r7", name: "steady", state: "opened", confirmedAt: "2026-01-01T00:00:00Z" };
  const pending = { id: "r7", name: "steady", state: "pending" };
  // A clock the loop's own sleeps move: no real waiting.
  const clock = () => {
    let t = 1_000_000;
    return { now: () => t, sleep: async (ms) => void (t += ms), at: () => t };
  };
  const dropped = [
    new HubDown("the hub at postgres://hub dropped the connection: write ECONNRESET"),
    new RequestsDown("steady's requests can't be read", {
      cause: new HubDown("the hub at postgres://hub doesn't answer: CONNECT_TIMEOUT hub:5432"),
    }),
    new HubDown("the hub at postgres://hub doesn't answer: connect ECONNREFUSED 127.0.0.1:5432"),
  ];

  it.each(dropped.map((e) => [e.name, e]))("a %s once, then the session live, confirms it", async (_, e) => {
    const c = clock();
    let reads = 0;
    const logs = [];
    const read = () => {
      if (reads++ === 0) throw e;
      return { request: confirmed, record: null, live: false };
    };
    const out = await waitLoop(read, "r7", {
      end: c.now() + 60_000,
      poll: 1000,
      ...c,
      log: (l) => logs.push(l),
    });
    expect([out.code, reads, logs.length]).toEqual([0, 2, 1]);
  });

  it("connection errors until the deadline end it at the deadline, still waiting", async () => {
    const c = clock();
    const end = c.now() + 10_000;
    let reads = 0;
    const read = () => {
      reads++;
      throw dropped[0];
    };
    const out = await waitLoop(read, "r7", { end, poll: 1000, ...c, log: () => {} });
    expect([out.code, c.at(), reads]).toEqual([2, end, 11]);
  });

  it("any other error ends it at once, thrown", async () => {
    const c = clock();
    const start = c.now();
    for (const e of [new Error('relation "requests" does not exist'), new RequestError("no hub row")]) {
      let reads = 0;
      const read = () => {
        reads++;
        throw e;
      };
      await expect(waitLoop(read, "r7", { end: start + 60_000, ...c, log: () => {} })).rejects.toBe(e);
      expect([reads, c.at()]).toEqual([1, start]);
    }
  });

  it("a pending request keeps waiting through a later drop until it settles", async () => {
    const c = clock();
    const seq = [pending, dropped[1], pending, confirmed];
    const read = () => {
      const x = seq.shift();
      if (x instanceof Error) throw x;
      return { request: x, record: null, live: false };
    };
    const out = await waitLoop(read, "r7", { end: c.now() + 60_000, ...c, log: () => {} });
    expect([out.code, seq.length]).toEqual([0, 0]);
  });
});

describe("a request asked of the coordinator (RISA-5728)", () => {
  it("waits, is listed so, and opens with its brief and mark whole", () => {
    const brief = join(root, "asked.md");
    writeFileSync(brief, "Fictional brief.\n");
    const asked = {
      name: "tides",
      role: "researcher",
      brief,
      interactive: true,
      from: "backlog",
      asked: true,
    };
    const r = createRequest(dir, { ...asked, now: NOW });
    expect(r).toMatchObject({ state: "asked", askedAt: r.requestedAt });
    expect(decide({ requests: readRequests(dir) }).action).toBe("none");
    expect(waitOutcome(r, null, false)).toBeNull();
    expect(pendingPart(dir)).toMatch(/researcher - tides \(interactive\).*waiting for the coordinator/);
    // It outlives a day's prune: nothing settled it.
    createRequest(dir, { name: "later", now: NOW + KEEP_SETTLED_MS + 1000 });
    const opened = openRequest(dir, r.id);
    expect(opened).toMatchObject({ state: "pending", interactive: true, askedAt: r.askedAt });
    expect(readFileSync(opened.brief, "utf8")).toBe("Fictional brief.\n");
    expect(() => openRequest(dir, r.id)).toThrow(/is pending/);
    expect(() => openRequest(dir, "r99")).toThrow(RequestError);
  });

  it("is withdrawn as a pending one is", () => {
    const r = createRequest(dir, { name: "ebb", asked: true, now: NOW });
    expect(cancelRequest(dir, r.id, undefined, NOW).state).toBe("cancelled");
  });
});

describe("withdrawing a request (RISA-3766)", () => {
  it("settles a pending request cancelled, so the dispatcher passes it and opens the next", () => {
    const a = fileRequest(dir, { name: "pin-old", now: NOW }).request;
    const b = fileRequest(dir, { name: "pin-new", now: NOW }).request;
    cancelRequest(dir, a.id, "superseded by a newer pin", NOW);
    const [read] = readRequests(dir).filter((r) => r.id === a.id);
    expect(read).toMatchObject({ state: "cancelled", why: "superseded by a newer pin" });
    expect(Date.parse(read.doneAt)).toBe(NOW);
    expect(decide({ requests: [read] }).action).toBe("none");
    const d = decide({ requests: readRequests(dir) });
    expect([d.action, d.request?.id]).toEqual(["open", b.id]);
    expect(waitOutcome(read, null, false)?.code).toBe(1);
    expect(pendingPart(dir)).not.toContain("backlog - pin-old");
  });

  it("refuses an unknown, a settled or a stamped request, leaving its file alone", () => {
    expect(() => cancelRequest(dir, "r9", undefined, NOW)).toThrow(RequestError);
    for (const state of /** @type {const} */ (["opened", "refused"])) {
      const r = createRequest(dir, { name: `done-${state}`, now: NOW });
      settleRequest(dir, r.id, { state, now: NOW });
      const before = readFileSync(join(dir, `${r.id}.json`), "utf8");
      expect(() => cancelRequest(dir, r.id, undefined, NOW)).toThrow(RequestError);
      expect(readFileSync(join(dir, `${r.id}.json`), "utf8")).toBe(before);
    }
    const s = createRequest(dir, { name: "opening", now: NOW });
    stampRequest(dir, s.id, NOW);
    const before = readFileSync(join(dir, `${s.id}.json`), "utf8");
    expect(() => cancelRequest(dir, s.id, undefined, NOW)).toThrow(RequestError);
    expect(readFileSync(join(dir, `${s.id}.json`), "utf8")).toBe(before);
  });

  it("prunes a cancelled request a day after, and lists a recent one", async () => {
    const old = createRequest(dir, { name: "old", now: NOW });
    cancelRequest(dir, old.id, undefined, NOW);
    createRequest(dir, { name: "later", now: NOW + KEEP_SETTLED_MS + 1000 });
    expect(readRequests(dir).map((r) => r.id)).not.toContain(old.id);
    const recent = createRequest(dir, { name: "recent", now: Date.now() });
    cancelRequest(dir, recent.id);
    const listed = await command(["requests"]);
    expect(listed.stdout).toContain(`${recent.id}  cancelled  backlog - recent`);
  });

  it("withdraws by command, and refuses a missing or bad id with the usage", async () => {
    const r = createRequest(dir, { name: "by-hand", now: Date.now() });
    const ok = await command(["cancel", r.id, "--why", "superseded"]);
    expect([ok.status, ok.stdout.trim()]).toEqual([0, `${r.id} cancelled`]);
    expect(readRequests(dir)[0]).toMatchObject({ state: "cancelled", why: "superseded" });
    for (const args of [[], ["7"], ["r1", "--nope"]]) {
      const bad = await command(["cancel", ...args]);
      expect(bad.status, args.join(" ")).toBe(2);
      expect(bad.stderr).toContain("session cancel <rN>");
    }
  });
});

describe("a cancel racing the dispatcher's stamp (RISA-3790)", () => {
  const stored = (d, id) => JSON.parse(readFileSync(join(d, `${id}.json`), "utf8"));
  const locks = (d) => readdirSync(d).filter((f) => f.endsWith(".lock"));

  it("refuses a stamp over a request cancelled after the dispatcher read it pending", () => {
    const r = createRequest(dir, { name: "raced", now: NOW });
    expect(
      readRequests(dir)
        .filter((x) => x.state === "pending")
        .map((x) => x.id),
    ).toEqual([r.id]);
    cancelRequest(dir, r.id, "superseded", NOW);
    expect(() => stampRequest(dir, r.id, NOW)).toThrow(RequestError);
    const after = stored(dir, r.id);
    expect(after.state).toBe("cancelled");
    expect(after.openingAt).toBeUndefined();
    expect(readRequests(dir).filter((x) => x.state === "pending")).toEqual([]);
    expect(locks(dir)).toEqual([]);
  });

  it("stamps a crashed stamp again (pending with an old openingAt), so the dispatcher still opens it", () => {
    const r = createRequest(dir, { name: "crashed-stamp", now: NOW });
    stampRequest(dir, r.id, NOW - 60_000);
    // The dispatcher died before the opener settled it: still pending, stamped.
    const [read] = readRequests(dir).filter((x) => x.id === r.id);
    expect(read).toMatchObject({ state: "pending", openingAt: new Date(NOW - 60_000).toISOString() });
    expect(decide({ requests: [read] })).toMatchObject({ action: "open", request: { id: r.id } });
    const next = stampRequest(dir, r.id, NOW);
    expect(next.openingAt).toBe(new Date(NOW).toISOString());
    expect(stored(dir, r.id)).toMatchObject({ state: "pending", openingAt: new Date(NOW).toISOString() });
    expect(locks(dir)).toEqual([]);
  });

  it("leaves no lock after a stamp, a cancel or a refused cancel, and readRequests passes a lock file by", () => {
    const a = createRequest(dir, { name: "stamped", now: NOW });
    stampRequest(dir, a.id, NOW);
    expect(locks(dir)).toEqual([]);
    expect(() => cancelRequest(dir, a.id, undefined, NOW)).toThrow(RequestError);
    expect(locks(dir)).toEqual([]);
    const b = createRequest(dir, { name: "withdrawn", now: NOW });
    cancelRequest(dir, b.id, undefined, NOW);
    expect(locks(dir)).toEqual([]);
    writeFileSync(join(dir, "r99.lock"), "");
    expect(readRequests(dir).map((x) => x.id)).toEqual([a.id, b.id]);
  });

  it("waits out a live lock without writing, settles once it is released, and takes over a stale one", () => {
    const d = testTempDir("request-lock-");
    const r = createRequest(d, { name: "held", now: NOW });
    const before = readFileSync(join(d, `${r.id}.json`), "utf8");
    const lock = join(d, `${r.id}.lock`);
    writeFileSync(lock, "");
    expect(() => cancelRequest(d, r.id, undefined, NOW)).toThrow(RequestError);
    expect(readFileSync(join(d, `${r.id}.json`), "utf8")).toBe(before);
    rmSync(lock);
    cancelRequest(d, r.id, undefined, NOW);
    expect(stored(d, r.id).state).toBe("cancelled");
    const s = createRequest(d, { name: "crashed", now: NOW });
    writeFileSync(join(d, `${s.id}.lock`), "");
    const old = (Date.now() - LOCK_STALE_MS - 1000) / 1000;
    utimesSync(join(d, `${s.id}.lock`), old, old);
    expect(withRequestLock(d, s.id, () => "ran")).toBe("ran");
    cancelRequest(d, s.id, undefined, NOW);
    expect(stored(d, s.id).state).toBe("cancelled");
    expect(locks(d)).toEqual([]);
  });

  // RISA-3798: a stale lock is taken over under `<id>.lock.takeover`, one process at a time.
  // The cross-process test below does not force the race on a stale takeover; the
  // afterStale tests (RISA-3800) do.
  const makeStale = (file) => {
    writeFileSync(file, "");
    const old = (Date.now() - LOCK_STALE_MS - 1000) / 1000;
    utimesSync(file, old, old);
  };
  const lockFiles = (d) => readdirSync(d).filter((f) => f.includes(".lock"));

  it("leaves a stale lock alone while another process holds its takeover lock, then gives up busy", () => {
    const d = testTempDir("request-lock-");
    const lock = join(d, "r1.lock");
    makeStale(lock);
    writeFileSync(`${lock}.takeover`, "");
    let ran = false;
    expect(() => withRequestLock(d, "r1", () => (ran = true))).toThrow(RequestError);
    expect(ran).toBe(false);
    expect(existsSync(lock)).toBe(true);
  });

  it("removes a crashed taker's stale takeover lock and the stale lock, runs once, leaves neither", () => {
    const d = testTempDir("request-lock-");
    const lock = join(d, "r1.lock");
    makeStale(lock);
    makeStale(`${lock}.takeover`);
    let runs = 0;
    expect(withRequestLock(d, "r1", () => ++runs)).toBe(1);
    expect(lockFiles(d)).toEqual([]);
  });

  // RISA-3800: a stale takeover is moved aside by rename and checked by inode and mtime before it is
  // dropped (Linux reuses a freed inode at once, so the replacement may get the stale one's).
  it("never drops a live takeover that replaced the stale one after it was read: links it back and waits", () => {
    const d = testTempDir("request-lock-");
    const lock = join(d, "r1.lock");
    const takeover = `${lock}.takeover`;
    makeStale(lock);
    makeStale(takeover);
    const afterStale = () => {
      rmSync(takeover);
      writeFileSync(takeover, "live");
    };
    expect(takeOverStaleLock(lock, { afterStale })).toBe(false);
    expect(readFileSync(takeover, "utf8")).toBe("live");
    expect(existsSync(lock)).toBe(true);
    expect(lockFiles(d).sort()).toEqual(["r1.lock", "r1.lock.takeover"]);
  });

  it("retries when a rival already removed the stale takeover, and the next lock runs once", () => {
    const d = testTempDir("request-lock-");
    const lock = join(d, "r1.lock");
    makeStale(lock);
    makeStale(`${lock}.takeover`);
    expect(takeOverStaleLock(lock, { afterStale: () => rmSync(`${lock}.takeover`) })).toBe(true);
    let runs = 0;
    expect(withRequestLock(d, "r1", () => ++runs)).toBe(1);
    expect(lockFiles(d)).toEqual([]);
  });

  it("lets one of two interleaved takers drop a stale takeover; the other leaves the rival's takeover and fresh lock", () => {
    const d = testTempDir("request-lock-");
    const lock = join(d, "r1.lock");
    const takeover = `${lock}.takeover`;
    makeStale(lock);
    makeStale(takeover);
    let second;
    const afterStale = () => {
      // The second taker drops the stale takeover, then takes the takeover for itself
      // while a third process's fresh lock replaces the stale one.
      second = takeOverStaleLock(lock);
      writeFileSync(takeover, "second", { flag: "wx" });
      rmSync(lock);
      writeFileSync(lock, "fresh", { flag: "wx" });
    };
    const first = takeOverStaleLock(lock, { afterStale });
    expect([first, second]).toEqual([false, true]);
    expect(readFileSync(takeover, "utf8")).toBe("second");
    expect(readFileSync(lock, "utf8")).toBe("fresh");
    expect(lockFiles(d).sort()).toEqual(["r1.lock", "r1.lock.takeover"]);
  });

  it("re-reads the lock under the takeover lock: one refreshed since it was read stale stays, and is waited for", () => {
    const d = testTempDir("request-lock-");
    const lock = join(d, "r1.lock");
    // Read stale by this process, then replaced by another's fresh lock before the takeover.
    writeFileSync(lock, "");
    expect(takeOverStaleLock(lock)).toBe(true);
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(`${lock}.takeover`)).toBe(false);
    expect(() => withRequestLock(d, "r1", () => "ran")).toThrow(RequestError);
    expect(existsSync(lock)).toBe(true);
  });

  // RISA-3801: an aside a taker killed between its rename and its check left is swept by the
  // next takeover, only once its pid is dead.
  const deadPid = () => {
    const r = runGroup("true");
    expect(r.status).toBe(0);
    return r.pid;
  };

  it("sweeps a killed taker's aside under the takeover lock, leaving no lock files", () => {
    const d = testTempDir("request-lock-");
    const lock = join(d, "r1.lock");
    makeStale(lock);
    makeStale(`${lock}.takeover.stale.${deadPid()}.ab12cd34`);
    expect(takeOverStaleLock(lock)).toBe(true);
    expect(lockFiles(d)).toEqual([]);
  });

  it("keeps a live process's aside and a look-alike name, and survives a rival sweeping first", () => {
    const d = testTempDir("request-lock-");
    const lock = join(d, "r1.lock");
    const live = `r1.lock.takeover.stale.${process.pid}.ab12cd34`;
    const dead = `${lock}.takeover.stale.${deadPid()}.ab12cd34`;
    makeStale(lock);
    makeStale(join(d, live));
    makeStale(join(d, "r1.lock.takeover.keep"));
    makeStale(dead);
    expect(takeOverStaleLock(lock, { afterSweepList: () => rmSync(dead) })).toBe(true);
    expect(lockFiles(d).sort()).toEqual(["r1.lock.takeover.keep", live]);
  });

  it("never runs two holders together across processes on one stale lock", () => {
    const d = testTempDir("request-lock-");
    const lock = join(d, "r1.lock");
    const log = join(d, "log");
    writeFileSync(log, "");
    // The child's holder fails if the log ends on the parent's open `in`; the parent's, on any line at all.
    const child = () =>
      runGroup(
        "node",
        [
          "--input-type=module",
          "-e",
          `import { appendFileSync, readFileSync } from "node:fs";
           const { withRequestLock } = await import(process.env.REQUESTS_MODULE);
           const { isRequestError } = await import(process.env.ERROR_MODULE);
           const [dir, log] = process.argv.slice(1);
           try {
             withRequestLock(dir, "r1", () => {
               const last = readFileSync(log, "utf8").split("\\n").filter(Boolean).at(-1);
               if (last?.endsWith(" in")) throw new Error("child overlaps " + last);
               appendFileSync(log, "child in\\n");
               appendFileSync(log, "child out\\n");
             });
             console.log("ran");
           } catch (e) {
             if (!isRequestError(e)) throw e;
             console.log("busy");
           }`,
          d,
          log,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            REQUESTS_MODULE: join(HERE, "request-lock.ts"),
            ERROR_MODULE: join(HERE, "request-error.ts"),
          },
        },
      );
    makeStale(lock);
    const inside = withRequestLock(d, "r1", () => {
      expect(readFileSync(log, "utf8")).toBe("");
      writeFileSync(log, "parent in\n", { flag: "a" });
      const r = child();
      writeFileSync(log, "parent out\n", { flag: "a" });
      return r;
    });
    expect(inside.status, inside.stderr).toBe(0);
    expect(inside.stdout.trim()).toBe("busy");
    makeStale(lock);
    const after = child();
    expect(after.status, after.stderr).toBe(0);
    expect(after.stdout.trim()).toBe("ran");
    expect(readFileSync(log, "utf8")).toBe("parent in\nparent out\nchild in\nchild out\n");
    expect(lockFiles(d)).toEqual([]);
  });
});

describe("session.sh's role (through the wrapper)", () => {
  // A throwaway tool repo (these scripts copied in) with a stub claude: the
  // record is what the wrapper writes before claude starts.
  let tool, env;
  beforeAll(() => {
    tool = join(root, "tool");
    mkdirSync(join(tool, "loops"), { recursive: true });
    const init = runGroup("git", ["init", "-q", "-b", "dev", tool], { encoding: "utf8" });
    if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
    writeFileSync(join(tool, "risa.json"), readFileSync(FIXTURE_CONFIG, "utf8"));
    copyLoops(tool, SESSION_SH);
    const stub = join(root, "claude-stub");
    writeFileSync(stub, "#!/usr/bin/env bash\nexit 0\n");
    chmodSync(stub, 0o755);
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: tool, claudeConfigDir: join(root, "acct") }] }));
    env = { ...process.env, ...compileCache(root), RISA_MACHINE_CONFIG: machine, RISA_CLAUDE_BIN: stub };
    for (const k of [
      "RISA_CONFIG",
      "RISA_CONFIG_FOUND",
      "RISA_MAIN",
      "RISA_SESSIONS_DIR",
      "CLAUDE_CONFIG_DIR",
    ])
      delete env[k];
  });
  const run = (/** @type {string[]} */ opts) =>
    runGroup("bash", [join(tool, "loops/sessions/session.sh"), "backlog-tides", ...opts, "--", "a prompt"], {
      cwd: tool,
      encoding: "utf8",
      env,
    });
  const rec = () => JSON.parse(readFileSync(join(tool, ".loops/.sessions/backlog-tides.json"), "utf8"));

  it("records the role and the mark each start gives, never an earlier one's, and refuses the mark on a task or another kind (RISA-5728)", () => {
    const first = run(["--role", "researcher", "--interactive"]);
    expect(first.status, first.stderr).toBe(0);
    expect(rec()).toMatchObject({ kind: "backlog", role: "researcher", interactive: true });
    expect(run(["--role", "researcher"]).status).toBe(0);
    expect(rec()).toMatchObject({ role: "researcher", interactive: false });
    expect(run([]).status).toBe(0);
    expect(rec().role).toBeUndefined();
    expect(run(["--role", "task", "--interactive"]).status).not.toBe(0);
    expect(run(["--kind", "inbox", "--interactive"]).status).not.toBe(0);
  });

  it("refuses an unknown role, and a role on another kind", () => {
    expect(run(["--role", "scribe"]).status).not.toBe(0);
    expect(run(["--kind", "inbox", "--role", "task"]).status).not.toBe(0);
  });
});

describe("the coordinator's mailbox (RISA-2230)", () => {
  /** A main checkout with the fixture's config and a backlog record (the own route is local), its folders, and an env for send. */
  const project = (/** @type {string} */ name) => {
    const main = join(root, name);
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(join(main, ".git"), { recursive: true });
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(main, "risa.json"),
      JSON.stringify({ ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name: "sample" }),
    );
    writeFileSync(
      join(sessions, "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-22T09:00:00Z", exit: 0 }),
    );
    writeFileSync(join(root, `${name}.machine.json`), JSON.stringify({ repos: [{ path: main }] }));
    writeFileSync(join(root, `${name}.ps`), "");
    const p = {
      main,
      sessions,
      state: join(main, ".loops", ".dispatch.json"),
      requests: join(main, ".loops", ".requests"),
      notices: join(main, ".loops", ".notices"),
    };
    const env = {
      ...process.env,
      HOME: join(root, `${name}-home`),
      RISA_CONFIG: join(main, "risa.json"),
      RISA_MACHINE_CONFIG: join(root, `${name}.machine.json`),
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(root, `${name}-clones`),
      RISA_MESSAGES_DIR: join(root, `${name}-box`),
      RISA_PROCESS_FILE: join(root, `${name}.ps`),
      RISA_SESSION_NAME: "",
      // Nothing listens on port 1: every send queues in HOME's outbox.
      RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
      RISA_MACHINE_KEY: join(root, `${name}.key`),
    };
    // The signed envelopes the sends queued in HOME's outbox (the hub is dead), oldest first.
    const box = () => entries({ dir: outboxDir(env) }).sort((a, b) => a.sentAt.localeCompare(b.sentAt));
    return { p, env, box };
  };
  const refuse = (/** @type {any} */ p, /** @type {any} */ env) =>
    requestStep(
      p,
      /** @type {any} */ ({
        facts: { now: NOW, work: { on: false, why: "tidepool's work is off" } },
        records: [],
      }),
      {
        dryRun: false,
        env,
        out: () => {},
        starting: [],
      },
    );

  it("tells a refused request of the coordinator's to its mailbox, naming the id, the why and the retry; another's to none", () => {
    const { p, env, box } = project("told");
    const r = createRequest(p.requests, { name: "tides", from: "coordinator", now: NOW });
    expect(refuse(p, env)).toBe(true);
    const sent = box();
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain(r.id);
    expect(sent[0].text).toContain("tidepool's work is off");
    expect(sent[0].text).toContain("session request backlog tides");
    expect(listNotices(p.notices, { now: NOW })).toHaveLength(1);
    createRequest(p.requests, { name: "ebb", from: "backlog", now: NOW });
    expect(refuse(p, env)).toBe(true);
    expect(box()).toHaveLength(1);
  });

  it("passes over a request cancelled between the tick's read and its stamp: no opener, no settle", () => {
    const { p, env } = project("raced");
    const r = createRequest(p.requests, { name: "tides", now: NOW });
    const lines = [];
    // The decision reads the limit after the requests: the cancel lands there, after the read.
    const racing = Object.defineProperty({ ...env }, "RISA_MAX_BACKLOG_SESSIONS", {
      get: () => {
        cancelRequest(p.requests, r.id, "superseded", NOW);
        return "4";
      },
      enumerable: true,
    });
    const acted = requestStep(
      p,
      /** @type {any} */ ({ facts: { now: NOW, work: { on: true, why: "" } }, records: [] }),
      { dryRun: false, env: racing, out: (l) => lines.push(l), starting: [] },
    );
    expect(acted).toBe(false);
    const after = JSON.parse(readFileSync(join(p.requests, `${r.id}.json`), "utf8"));
    expect(after.state).toBe("cancelled");
    expect(after.openingAt).toBeUndefined();
    expect(lines.some((l) => l.includes(r.id) && l.includes("cancelled"))).toBe(true);
    expect(listNotices(p.notices, { now: NOW })).toHaveLength(0);
  });

  // RISA-4453: a request for the session already running it was refused, and its wait exited 1.
  it("serves a request whose session is already live: opens nothing, tells no refusal, and its wait exits 0", async () => {
    const { p, env, box } = project("served");
    const r = createRequest(p.requests, { name: "tides", from: "coordinator", now: NOW });
    const record = {
      ...{ pid: 1, kind: "backlog", interactive: false },
      started: new Date(NOW - 3_600_000).toISOString(),
    };
    const acted = requestStep(
      p,
      /** @type {any} */ ({
        facts: { now: NOW, work: { on: true, why: "" } },
        records: [{ name: "backlog-tides", record, live: true }],
      }),
      // The gathered record is a fixture with no file or process behind it: the fresh read agrees it is live.
      { dryRun: false, env, out: () => {}, starting: [], recheck: () => "live" },
    );
    expect(acted).toBe(true);
    expect(box()).toHaveLength(0);
    const place = { RISA_REQUESTS_DIR: p.requests, RISA_SESSIONS_DIR: p.sessions };
    const w = await command(["wait", r.id, "--timeout", "0"], place);
    expect(w.status).toBe(0);
  });

  it("notes a failed send on the request", () => {
    const { p, env, box } = project("unsent");
    rmSync(join(p.main, "risa.json"));
    const r = createRequest(p.requests, { name: "tides", from: "coordinator", now: NOW });
    refuse(p, { ...env, RISA_CONFIG: "" });
    expect(box()).toHaveLength(0);
    const stored = JSON.parse(readFileSync(join(p.requests, `${r.id}.json`), "utf8"));
    expect(stored).toMatchObject({ state: "refused" });
    expect(stored.tellFailed).toBeTruthy();
  });
});

it("a lead's effort and machine are kept with its request, and refused where they mean nothing (RISA-6379)", () => {
  const dir = testTempDir("lead-asked-");
  const lead = { name: "tides", role: "lead", model: "gpt-test", effort: "high", here: true };
  const r = createRequest(dir, lead);
  expect(r).toMatchObject({ effort: "high", here: thisMachine(process.env) });
  expect(retryCommand(r)).toMatch(/--model gpt-test --effort high --here$/);
  for (const odd of [
    { ...lead, effort: "huge" },
    { ...lead, model: "opus" },
    { ...lead, model: null },
    { ...lead, role: "researcher", here: false },
    { ...lead, role: "researcher", effort: null },
  ])
    expect(() => createRequest(dir, odd), JSON.stringify(odd)).toThrow(RequestError);
});
