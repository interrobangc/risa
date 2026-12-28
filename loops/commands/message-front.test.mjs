// Sending, listing and waiting (message.ts): the CLI on a temp bare repo standing in for the inbox
// store, whose marker puts messages on the hub, and a temp machine config whose repos each read that
// store. Most sends run in this process (`here`: the functions message-front.ts calls, with no Node
// start); the CLI itself runs where a case is about what it prints, waits for or starts. The hub is unreachable, so a send is observed as its signed envelope queued in the machine's
// outbox (under the test's HOME). RISA_MACHINE_NAME, RISA_INBOX_STORE, RISA_MESSAGES_DIR and
// RISA_MACHINE_KEY are each test's; nothing reads ~/.risa or the real .loops.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { cloneName } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { CLAIMS_FILE } from "../scheduling/claim-rules.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { cliTo, namelessTest } from "./message-facts.ts";
import { consoleTo, sendResultHere } from "./message-send.ts";
import { MessageError } from "../messaging/door.ts";
import { callerSession } from "../sessions/door.ts";
import {
  MAX_TEXT,
  backlogMailbox,
  createMessage,
  mailboxDir,
  sessionMailbox,
} from "../messaging/messages.ts";
import { entries, outboxDir } from "../messaging/outbox.ts";
import { processOf } from "../shared/processes.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { DEFAULT_NAMES, commandUsage } from "./usage.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import {
  deliverHere,
  hubMailbox,
  listHere,
  mailboxHub,
  pickupHere,
} from "../test-support/hub-mailbox-fixture.ts";
import { unnoticed } from "../test-support/hub-notice.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";

// The CLI's node starts share one compile cache (RISA-4433).
const compileCache = useCompileCache();

// The cases that read mail from a mailbox run on the file's one hub (hub-mailbox-fixture.ts):
// each such case moves its own checkout to a fresh project on it.
/** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
beforeAll(async () => {
  hub = await mailboxHub("message-hub-");
});
afterAll(async () => {
  await hub?.drop();
});

// Every child's bound, in seconds, scaled for the load: a `messages --wait` that never
// woke once hung the run for 1h30m (RISA-2672).
const LIMIT = Math.ceil(scaledWait(30_000) / 1000);
/**
 * CMD ARGS run to an end within LIMIT; one killed there throws, naming it and its output.
 * @param {string} cmd @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions} [opts]
 */
const bounded = (cmd, args, opts = {}) => {
  const r = runGroup(cmd, args, { encoding: "utf8", ...opts, limit: LIMIT });
  if (r.error || r.signal)
    throw new Error(
      `${[cmd, ...args].join(" ")}: ${r.error?.message ?? r.signal} (bound ${LIMIT} s)\n` +
        `stdout: ${r.stdout}\nstderr: ${r.stderr}`,
    );
  return r;
};
/** bounded, failing as well on an exit other than 0. @param {string} cmd @param {string[]} args @param {object} [opts] */
const must = (cmd, args, opts = {}) => {
  const r = bounded(cmd, args, opts);
  if (r.status !== 0) throw new Error(`${[cmd, ...args].join(" ")} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
};

/**
 * CALL in this process under the environment ENV alone: its result as `bounded` gives a command's, what it
 * returns as stdout (or its `line`, a `warning` on stderr), and a refusal as the CLI ends one.
 * @param {Record<string, string | undefined>} env
 * @param {() => string | Promise<{ line: string, warning?: string | null }>} call
 */
const here = async (env, call) => {
  const was = { ...process.env };
  const swap = (/** @type {typeof env} */ from, /** @type {typeof env} */ to) => {
    for (const k of Object.keys(from)) if (to[k] === undefined) delete process.env[k];
    for (const [k, v] of Object.entries(to)) if (v !== undefined && from[k] !== v) process.env[k] = v;
  };
  let told = "";
  const spy = vi.spyOn(console, "error").mockImplementation((line) => void (told += `${line}\n`));
  swap(was, env);
  try {
    const sent = await call();
    if (typeof sent === "string") return { status: 0, stdout: `${sent}\n`, stderr: told };
    return { status: 0, stdout: `${sent.line}\n`, stderr: told + (sent.warning ? `${sent.warning}\n` : "") };
  } catch (e) {
    if (!(e instanceof MessageError)) throw e;
    return { status: 1, stdout: "", stderr: `${told}${e.message}\n` };
  } finally {
    swap(env, was);
    spy.mockRestore();
  }
};
/**
 * `message PROJECT TEXT [--to TO] [--session SESSION]` from the checkout MAIN, as message-front.ts sends it.
 * @param {string} main @param {Record<string, string | undefined>} env
 * @param {string} project @param {string} text @param {{ to?: string, session?: string }} [opts]
 */
const sendHere = (main, env, project, text, { to, session } = {}) =>
  here(env, () =>
    sendResultHere({
      main,
      project,
      text,
      session: session ?? (callerSession(main, process.env) || null),
      to: cliTo(project, text, to),
      resolve: to != null,
    }),
  );

const HERE = new URL(".", import.meta.url).pathname;
const CLI = join(HERE, "message-front.ts");
// Nothing listens on port 1.
const DEAD_HUB = "postgres://fleet:secret@127.0.0.1:1/fleet";
// N as a number of its own, never digits inside a word or a temp path (RISA-3642).
const alone = (/** @type {number} */ n) => new RegExp(`(?<![\\w/.-])${n}(?![\\w/.-])`);

/** Each field of ROW with its type. @param {Record<string, unknown>} row */
const typesOf = (row) =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null ? "null" : typeof v]));
const SENT_FIELDS = {
  id: "string",
  to: "string",
  session: "string",
  inReplyTo: "null",
  text: "string",
  sentAt: "string",
  state: "string",
  dropReason: "null",
  note: "null",
  shownAt: "null",
};

/** What v0.39.0's `messages --json` gave for a message carrying every field. */
const LISTED_FIELDS = {
  id: "string",
  storeId: "string",
  from: "object",
  to: "string",
  text: "string",
  sentAt: "string",
  deliveredAt: "null",
  doneAt: "null",
  via: "string",
  console: "object",
  session: "string",
  inReplyTo: "string",
  hubId: "string",
  verified: "boolean",
};

describe("the CLI", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let remote;
  /** @type {string} */ let sender;
  /** @type {string} */ let peer;
  /** @type {Record<string, string | undefined>} */ let env;

  /** A project's main checkout at root/NAME: the fixture's risa.json, renamed, with INBOX when given. */
  const project = (/** @type {string} */ name, inbox) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...fixture, name, ...(inbox ? { inbox } : {}) }));
    return dir;
  };
  const run = (/** @type {string} */ main, /** @type {string[]} */ args, extra = {}) =>
    bounded("node", [CLI, ...args, "--main", main], {
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(main, "risa.json"), ...extra },
    });
  /** A send in this process. */
  const send = (
    /** @type {string} */ main,
    /** @type {string} */ project,
    /** @type {string} */ text,
    opts = {},
    extra = {},
  ) => sendHere(main, { ...env, RISA_CONFIG: join(main, "risa.json"), ...extra }, project, text, opts);
  /** The machine's outbox entries carrying TEXT (the hub is down: every send waits there). */
  const queuedWith = (/** @type {string} */ text) =>
    entries({ dir: outboxDir(env) }).filter((e) => e.text === text);

  beforeAll(() => {
    root = realpathSync(tempDir("message-test-"));
    remote = join(root, "store.git");
    must("git", ["init", "-q", "--bare", "-b", "main", remote]);
    // Every project reads the one inbox store, whose marker puts messages on the hub.
    sender = project("sender", { repo: remote });
    peer = project("plain", { repo: remote });
    // plain's backlog runs here: its checkout has a backlog session record (ended).
    mkdirSync(join(peer, ".loops", ".sessions"), { recursive: true });
    writeFileSync(
      join(peer, ".loops", ".sessions", "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
    );
    project("idle", { repo: remote });
    const machineFile = join(root, "machine.json");
    writeFileSync(
      machineFile,
      JSON.stringify({ repos: [{ path: sender }, { path: peer }, { path: join(root, "idle") }] }),
    );
    env = {
      ...process.env,
      HOME: join(root, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_MACHINE_CONFIG: machineFile,
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MESSAGES_DIR: join(root, "sender-box"),
      RISA_SESSION: "backlog",
      RISA_HUB_URL: DEAD_HUB,
      RISA_MACHINE_KEY: join(root, "mac-a.key"),
      ...compileCache(root),
    };
    const store = storeFor(remote, { env });
    // faraway has no checkout here: the store's file names it.
    store.write("faraway.md", () => "# faraway\n", "fixture faraway", { log: () => {} });
    store.write(MARKER_FILE, () => markerText(["messages"]), "fixture marker", { log: () => {} });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("refuses flags that don't go together, an unknown one and a missing value, each in one line", () => {
    /** Each command line, and what its one line on stderr says. */
    const refused = /** @type {[string[], RegExp][]} */ ([
      [["messages", "--stop", "--wait"], /usage: .*--stop \[--orphans\]/],
      [["messages", "--orphans"], /usage: .*--stop \[--orphans\]/],
      ...["--move", "--done m1", "--json", "--held", "--dry-run"].map((f) => [
        ["messages", "--stop", f],
        /usage: .*--stop \[--orphans\]/,
      ]),
      [["messages", "--dry-run"], /usage: .*--move \[--dry-run\]/],
      ...["--json", "--done m1", "--wait", "--held"].map((f) => [
        ["messages", "--move", f],
        /usage: .*--move \[--dry-run\]/,
      ]),
      [["messages", "--held", "--wait"], /usage: .*--held \[--json\]/],
      [["messages", "--held", "--done", "m1"], /usage: .*--held/],
      [["messages", "--loud"], /unknown option --loud/],
      [["messages", "--done"], /--done needs a value/],
      [["message", "plain", "hi", "--to"], /--to needs a value/],
      [["messages", "extra"], /unexpected extra/],
      [["message", "--thread", "m1", "extra"], /usage: .*--thread <id>/],
      [["message", "--sent", "extra"], /usage: .*--sent \[--json\]/],
      [["message", "--reply", "m1"], /usage: .*--reply <id>/],
      [["message", "--console", "extra"], /usage: .*--console/],
      [["message", "plain"], /usage: .*message <project>/],
    ]);
    // Side by side, eight at a time, from one shell: a node start each.
    const lines = refused.map(
      ([[cmd, ...args]], i) =>
        `(out=$(node "$CLI" ${cmd} --main "$MAIN" ${args.join(" ")} 2>&1 >/dev/null); echo "$? $out") &${i % 8 === 7 ? "\nwait" : ""}`,
    );
    const said = must("bash", ["-c", `${lines.join("\n")}\nwait`], {
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(sender, "risa.json"), CLI, MAIN: sender },
    }).trim();
    const left = said.split("\n");
    expect(left).toHaveLength(refused.length);
    for (const [args, says] of refused) {
      const at = left.findIndex((line) => says.test(line));
      expect([args.join(" "), said, at]).not.toContain(-1);
      expect(left.splice(at, 1)[0]).toMatch(/^1 /);
    }
  });

  it("--stop stops the caller's own wait, and with --orphans the one whose session is gone", async ({
    onTestFinished,
  }) => {
    // Stand-in waits, by their command line; the stop's `ps` lists them alone, never this machine's.
    const bin = join(root, "stop-bin");
    const fake = join(root, "stop", "loops", "commands", "message-front.ts");
    for (const dir of [bin, join(fake, "..")]) mkdirSync(dir, { recursive: true });
    writeFileSync(fake, 'process.stdout.write("ready\\n"); setInterval(() => {}, 1 << 30);\n');
    /** A stand-in wait of the session process OWNER, once it runs. */
    const waiting = async (/** @type {number} */ owner) => {
      const child = spawnGroup(process.execPath, [fake, "messages", "--wait"], {
        env: childEnv({ PATH: process.env.PATH, CLAUDE_PID: String(owner) }),
        stdio: ["ignore", "pipe", "ignore"],
        onFinished: onTestFinished,
      });
      const ended = new Promise((done) => child.on("exit", (_code, signal) => done(signal)));
      await new Promise((ready) => child.stdout?.once("data", ready));
      return { pid: Number(child.pid), ended };
    };
    const [mine, orphan] = await Promise.all([waiting(process.pid), waiting(Number(runGroup("true").pid))]);
    const ps = must("bash", ["-c", "command -v ps"]).trim();
    writeFileSync(
      join(bin, "ps"),
      `#!/bin/bash\n[[ $1 == -axo ]] || exec ${ps} "$@"\n${ps} -o "$2" -p ${mine.pid},${orphan.pid} || true\n`,
      { mode: 0o755 },
    );
    const stop = (/** @type {string[]} */ flags, extra = {}) =>
      run(sender, ["messages", "--stop", ...flags], { PATH: `${bin}:${process.env.PATH}`, ...extra });

    const orphans = stop(["--orphans"], { CLAUDE_PID: "", RISA_SESSION_NAME: "" });
    expect([orphans.status, orphans.stderr]).toEqual([0, ""]);
    expect(await orphan.ended).toBe("SIGTERM");
    expect(orphans.stdout).toContain(`stopped ${orphan.pid}`);
    expect(orphans.stdout).not.toContain(`stopped ${mine.pid}`);

    const own = stop([], { CLAUDE_PID: String(process.pid), RISA_SESSION_NAME: "" });
    expect([own.status, own.stderr]).toEqual([0, ""]);
    expect(await mine.ended).toBe("SIGTERM");
    expect(own.stdout).toContain(`stopped ${mine.pid}`);
  });

  it("--move with --dry-run says what it would move, and without it that it can't, the hub down", () => {
    const main = project("moving", { repo: remote });
    const box = join(main, ".loops", ".messages");
    createMessage(box, { from: { project: "plain", machine: "mac-b" }, to: "moving", text: "one", now: 1 });
    const move = (/** @type {string[]} */ ...flags) =>
      run(main, ["messages", "--move", ...flags], { RISA_MESSAGES_DIR: "" });
    const [dry, real] = [move("--dry-run"), move()];
    expect(dry.stdout).toContain("would move 1 open messages");
    expect(real.stdout).not.toContain("would move");
    for (const r of [dry, real]) {
      expect(r.status, r.stderr).toBe(1);
      expect(r.stdout).toContain("not moved: the hub is down");
    }
    expect(readdirSync(box).filter((f) => f.endsWith(".json"))).toEqual(["m1.json"]);
    expect(existsSync(join(box, ".on-hub"))).toBe(false);
  });

  it("gives --sent --json with the fields of the last release", async () => {
    expect((await send(sender, "plain", "the dough has risen")).status).toBe(0);
    const rows = JSON.parse(run(sender, ["message", "--sent", "--json"]).stdout);
    const row = rows.find((/** @type {any} */ r) => r.text === "the dough has risen");
    expect(typesOf(row)).toEqual(SENT_FIELDS);
  });

  it("gives --json with the fields of the last release", () => {
    const box = join(root, "listed-box");
    const from = { project: "plain", machine: "mac-b", session: "backlog" };
    const signed = { id: "c1", to: "backlog", sentAt: "2026-11-30T09:00:00Z", sig: "00" };
    const rest = { via: "console", console: signed, session: "prd-t1", inReplyTo: "p1" };
    const message = { from, to: "sender", text: "All fields", storeId: "s1", hubId: "h1", ...rest };
    createMessage(box, { ...message, verified: true });
    const r = run(sender, ["messages", "--json"], { RISA_MESSAGES_DIR: box });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).map(typesOf)).toEqual([LISTED_FIELDS]);
  });

  it("a send to a peer on this machine is one envelope for it in the outbox, its session the --to", () => {
    const r = run(sender, ["message", "plain", "the fixture api moved to v2", "--to", "coordinator"]);
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("queued to plain");
    expect(queuedWith("the fixture api moved to v2")).toMatchObject([
      {
        to: "plain",
        session: "coordinator",
        from: { project: "sender", machine: "mac-a", session: "backlog" },
      },
    ]);
    expect(existsSync(join(root, "sender-box"))).toBe(false);
  });

  it("a send to a project with no checkout here is one envelope for it, the line naming no lead with no lease in use", async () => {
    const r = await send(sender, "faraway", "tell me when the fix ships");
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("queued to faraway");
    expect(r.stdout).toContain("(lead: none yet)");
    expect(queuedWith("tell me when the fix ships")).toMatchObject([
      { to: "faraway", from: { project: "sender", machine: "mac-a" } },
    ]);
  });

  it("a peer with a checkout here but no backlog session here gets an envelope, no lead yet", async () => {
    const r = await send(sender, "idle", "is this read anywhere");
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("queued to idle");
    expect(r.stdout).toContain("(lead: none yet)");
    expect(queuedWith("is this read anywhere")).toMatchObject([{ to: "idle" }]);
  });

  it("refuses an unknown project, naming the known ones but not itself", () => {
    const r = run(sender, ["message", "nobody", "hello"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no project nobody");
    expect(r.stderr).toContain("plain");
    expect(r.stderr.match(/\(known: ([^)]*)\)/)?.[1].split(", ")).not.toContain("sender");
    expect(queuedWith("hello")).toEqual([]);
  });

  it("a send to its own project, its backlog here, is an envelope naming the sending session", async () => {
    const own = project("own", { repo: remote });
    mkdirSync(join(own, ".loops", ".sessions"), { recursive: true });
    writeFileSync(
      join(own, ".loops", ".sessions", "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
    );
    const machineFile = join(root, "machine-own.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: own }, { path: peer }] }));
    const r = await send(
      own,
      "own",
      "the triage found two duplicates",
      { session: "inbox" },
      { RISA_MACHINE_CONFIG: machineFile, RISA_MESSAGES_DIR: join(root, "own-box") },
    );
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("queued to own");
    expect(queuedWith("the triage found two duplicates")).toMatchObject([
      { to: "own", from: { project: "own", machine: "mac-a", session: "inbox" } },
    ]);
  });

  it("refuses when a store is needed and there is none, naming inbox to-repo", async () => {
    const lone = project("lone", null);
    const other = project("other", null);
    const machineFile = join(root, "machine-nostore.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: lone }, { path: other }] }));
    const r = await send(
      lone,
      "faraway",
      "hello",
      {},
      { RISA_MACHINE_CONFIG: machineFile, RISA_INBOX_STORE: join(root, "no-clones") },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("inbox to-repo");
  });

  it(
    "--wait, started before a message is filed, exits with it and marks it delivered; --done hides it",
    async () => {
      // The peer's own mailbox is its main checkout's (no RISA_MESSAGES_DIR); the pickup files
      // mail there, as these do.
      // A HOME of its own: the dead hub's sends above leave a hub-down note under the file's HOME.
      const moved = hubMailbox(peer, { ...hub, machine: "mac-a" });
      moved.env = { ...moved.env, HOME: join(root, "hub-home"), RISA_MESSAGES_DIR: "" };
      const asPeer = {
        RISA_CONFIG: join(peer, "risa.json"),
        RISA_MESSAGES_DIR: "",
        RISA_MESSAGES_POLL_MS: "50",
        ...moved.env,
      };
      // Sent through the hub, then filed in plain's mailbox as this machine's pickup does.
      const file = async (/** @type {string} */ text) => {
        await deliverHere(
          peer,
          mailboxDir(peer),
          { from: { project: "sender", machine: "mac-a", session: "backlog" }, to: "plain", text },
          { ...env, ...moved.env },
        );
        return (await listHere(mailboxDir(peer))).find((m) => m.text === text);
      };
      // The waiter is plain's backlog session, live (this test's process): a wait whose
      // session's record is ended stops (RISA-2744, RISA-2788). The ended record comes back after.
      const record = join(peer, ".loops", ".sessions", "backlog.json");
      const ended = readFileSync(record, "utf8");
      const started = new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();
      writeFileSync(record, JSON.stringify({ pid: process.pid, kind: "backlog", started }));
      onTestFinished(() => writeFileSync(record, ended));
      // What is waiting already: a first --wait takes it at once.
      await file("the fixture api moved to v2");
      const first = run(peer, ["messages", "--wait"], asPeer);
      expect(first.status).toBe(0);
      expect(first.stdout).toContain("m1  sender@mac-a");

      const waiter = spawnGroup("node", [CLI, "messages", "--wait", "--main", peer], {
        env: { ...env, ...asPeer },
        limit: LIMIT,
      });
      let out = "";
      waiter.stdout.on("data", (d) => (out += d));
      const exited = new Promise((res) => waiter.on("exit", res));
      await new Promise((res) => setTimeout(res, 300));
      expect(out).toBe("");
      expect((await file("answer when you can"))?.id).toBe("m2");
      const timeout = new Promise((res) => setTimeout(() => res("timed out"), scaledWait(15_000)));
      const code = await Promise.race([exited, timeout]);
      if (code === "timed out") waiter.stopGroup();
      expect(code).toBe(0);
      expect(out).toContain("m2  sender@mac-a");
      expect(out).toContain("answer when you can");
      expect(out).not.toContain("m1 ");
      const m2 = (await listHere(mailboxDir(peer))).find((m) => m.id === "m2");
      expect(m2?.deliveredAt).toBeTruthy();

      const done = run(peer, ["messages", "--done", "m2"], asPeer);
      expect(done.stdout.trim()).toBe("m2 done");
      const list = run(peer, ["messages", "--json"], asPeer);
      expect(JSON.parse(list.stdout).map((m) => m.id)).toEqual(["m1"]);
      expect(run(peer, ["messages", "--done", "m2"], asPeer).stderr).toContain("no undone message m2");
    },
    scaledWait(60_000),
  );
});

// RISA-1670: m262, risa's two-part message to caretook, reached its reader as part 2 only.
// The store's history shows both parts queued (each under MAX_TEXT) and both picked up by
// the home, so neither a refused long text nor a lost write on the sending side was the
// cause; these pin the sending side and the listing for a multi-part message.
describe("a multi-part message to another project (RISA-1670)", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let remote;
  /** @type {string} */ let sender;
  /** @type {string} */ let peer;
  /** @type {Record<string, string | undefined>} */ let env;

  const project = (/** @type {string} */ name, inbox) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...fixture, name, ...(inbox ? { inbox } : {}) }));
    return dir;
  };
  const run = (/** @type {string} */ main, /** @type {string[]} */ args, extra = {}) =>
    bounded("node", [CLI, ...args, "--main", main], {
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(main, "risa.json"), ...extra },
    });
  /** A send from sender in this process, to the coordinator. */
  const send = (/** @type {string} */ project, /** @type {string} */ text) =>
    sendHere(sender, { ...env, RISA_CONFIG: join(sender, "risa.json") }, project, text, {
      to: "coordinator",
    });
  const asPeer = (/** @type {Record<string, string>} */ moved) => ({
    RISA_CONFIG: join(peer, "risa.json"),
    RISA_MESSAGES_DIR: "",
    ...moved,
  });
  /** The texts of the machine's outbox entries to TO (the hub is down: every send waits there). */
  const queuedTo = (/** @type {string} */ to) =>
    entries({ dir: outboxDir(env) })
      .filter((e) => e.to === to)
      .map((e) => e.text);

  beforeAll(() => {
    root = realpathSync(tempDir("message-parts-"));
    remote = join(root, "store.git");
    must("git", ["init", "-q", "--bare", "-b", "main", remote]);
    sender = project("sender", { repo: remote });
    peer = project("plain", { repo: remote });
    mkdirSync(join(peer, ".loops", ".sessions"), { recursive: true });
    writeFileSync(
      join(peer, ".loops", ".sessions", "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
    );
    const machineFile = join(root, "machine.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: sender }, { path: peer }] }));
    env = {
      ...process.env,
      HOME: join(root, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_MACHINE_CONFIG: machineFile,
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MESSAGES_DIR: join(root, "sender-box"),
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_SESSION: "backlog",
      RISA_HUB_URL: DEAD_HUB,
      RISA_MACHINE_KEY: join(root, "mac-a.key"),
      ...compileCache(root),
    };
    const store = storeFor(remote, { env });
    // faraway has no checkout here: the store's file names it.
    store.write("faraway.md", () => "# faraway\n", "fixture faraway", { log: () => {} });
    store.write(MARKER_FILE, () => markerText(["messages"]), "fixture marker", { log: () => {} });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("a two-paragraph text is sent whole and shows both paragraphs in the listing and in --wait", async () => {
    const text =
      "part 1 of 2: the fixture api moved to v2.\n\npart 2 of 2: the sample client follows next week.";
    const sent = await send("plain", text);
    expect(unnoticed(sent.stderr)).toBe("");
    expect(sent.status).toBe(0);
    expect(queuedTo("plain")).toEqual([text]);
    // plain's mailbox is on the hub; its pickup files the text there as it came off the hub.
    const moved = hubMailbox(peer, { ...hub, machine: "mac-a" });
    moved.env = { ...moved.env, HOME: join(root, "hub-home"), RISA_MESSAGES_DIR: "" };
    await deliverHere(
      peer,
      mailboxDir(peer),
      { from: { project: "sender", machine: "mac-a", session: "backlog" }, to: "plain", text },
      { ...env, ...moved.env },
    );
    const listed = run(peer, ["messages"], asPeer(moved.env));
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain("part 1 of 2: the fixture api moved to v2.");
    expect(listed.stdout).toContain("part 2 of 2: the sample client follows next week.");
    // The waiter's session (RISA_SESSION backlog) needs a record: a named wait with none
    // stops once its bound passes (RISA-3321). This test's process stands in, live.
    mkdirSync(env.RISA_SESSIONS_DIR, { recursive: true });
    writeFileSync(
      join(env.RISA_SESSIONS_DIR, "backlog.json"),
      JSON.stringify({ pid: process.pid, kind: "backlog" }),
    );
    const waited = run(peer, ["messages", "--wait"], asPeer(moved.env));
    expect(waited.status).toBe(0);
    expect(waited.stdout).toContain("part 1 of 2: the fixture api moved to v2.");
    expect(waited.stdout).toContain("part 2 of 2: the sample client follows next week.");
  });

  it("two sends back to back leave both in the outbox, neither lost", async () => {
    expect((await send("plain", "local part 1 of 2")).status).toBe(0);
    expect((await send("plain", "local part 2 of 2")).status).toBe(0);
    expect(
      queuedTo("plain")
        .filter((t) => t.startsWith("local part"))
        .sort(),
    ).toEqual(["local part 1 of 2", "local part 2 of 2"]);
  });

  it("a text over MAX_TEXT exits non-zero naming its length and the limit, sending nothing", async () => {
    const long = "x".repeat(MAX_TEXT + 1);
    for (const to of ["plain", "faraway"]) {
      const before = queuedTo(to).length;
      const r = await send(to, long);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(alone(MAX_TEXT + 1));
      expect(r.stderr).toMatch(alone(MAX_TEXT));
      expect(queuedTo(to)).toHaveLength(before);
    }
  });
});

describe("message --console to a session (console-direct)", () => {
  const SIG = "ab".repeat(32);
  const signed = (/** @type {string} */ to, id = `c-${to}`) =>
    JSON.stringify({
      id,
      to,
      text: `a fictional note for ${to}`,
      sentAt: "2026-11-30T10:00:00.000Z",
      sig: SIG,
    });
  const self = processOf(process.pid);
  const LIVE = { pid: process.pid, started: new Date(self?.startedMs ?? Date.now()).toISOString() };

  /**
   * The stores the cases copy, by MARKER: each written once, in a bare repo with a fetched
   * clone (RISA-4433: a case's own write was ten git calls).
   * @type {Map<string, { dir: string, remote: string }>}
   */
  const templates = new Map();
  afterAll(() => templates.forEach((t) => rmSync(t.dir, { recursive: true, force: true })));
  /** MARKER's store copied into DIR (store.git), its clone into DIR/clones as the copy's: its URL. */
  const copyStore = (/** @type {string} */ marker, /** @type {string} */ dir) => {
    let t = templates.get(marker);
    if (!t) {
      const at = realpathSync(tempDir("message-console-store-"));
      const remote = join(at, "store.git");
      must("git", ["init", "-q", "--bare", "-b", "main", remote]);
      const env = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com" };
      Object.assign(env, { GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" });
      storeFor(remote, { env: { ...env, RISA_INBOX_STORE: join(at, "clones") } }).write(
        MARKER_FILE,
        () => marker,
        "fixture marker",
        { log: () => {} },
      );
      templates.set(marker, (t = { dir: at, remote }));
    }
    const remote = join(dir, "store.git");
    cpSync(t.remote, remote, { recursive: true });
    const clone = join(dir, "clones", cloneName(remote));
    cpSync(join(t.dir, "clones", cloneName(t.remote)), clone, { recursive: true });
    const config = join(clone, "config");
    writeFileSync(config, readFileSync(config, "utf8").replaceAll(t.remote, remote));
    return remote;
  };

  /**
   * A project "studio" with `inbox` on a store of its own, on mac-a, with records
   * prd-alpha (live, unless PRD is false) and plan-alpha (ended); MARKER in the store
   * (messages on the hub, unless given), the hub unreachable. With ONHUB its mailboxes are on
   * the file's hub (hubMailbox, no RISA_MESSAGES_DIR): `pickup` files what was sent there.
   */
  const studio = (marker = markerText(["messages"]), { prd = true, onHub = false } = {}) => {
    const dir = realpathSync(tempDir("message-console-"));
    const remote = copyStore(marker, dir);
    const main = join(dir, "studio");
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(main, "risa.json"),
      JSON.stringify({ ...fixture, name: "studio", inbox: { repo: remote } }),
    );
    if (prd)
      writeFileSync(
        join(sessions, "prd-alpha.json"),
        JSON.stringify({ ...LIVE, kind: "orchestrator", topic: "alpha" }),
      );
    writeFileSync(
      join(sessions, "plan-alpha.json"),
      JSON.stringify({
        pid: 1,
        kind: "planner",
        topic: "alpha",
        started: "2026-11-28T08:00:00Z",
        ended: "2026-11-28T09:00:00Z",
        exit: 0,
      }),
    );
    const machineFile = join(dir, "machine.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: main }] }));
    const moved = onHub ? hubMailbox(main, { ...hub, machine: "mac-a" }) : null;
    const env = {
      ...process.env,
      HOME: join(dir, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_CONFIG: join(main, "risa.json"),
      RISA_MACHINE_CONFIG: machineFile,
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(dir, "clones"),
      RISA_MESSAGES_DIR: moved ? "" : join(dir, "box"),
      RISA_SESSIONS_DIR: join(dir, "elsewhere-sessions"),
      RISA_HUB_URL: DEAD_HUB,
      ...compileCache(dir),
      ...moved?.env,
    };
    const store = storeFor(remote, { env });
    /** One pickup of the mail sent to main's mailboxes: filed, so listHere lists it. */
    const pickup = () => pickupHere(main, env);
    /** INPUT filed by the CLI, on its stdin. */
    const cli = (/** @type {string} */ input) =>
      bounded(process.execPath, [CLI, "message", "--console", "--main", main], {
        input,
        encoding: "utf8",
        env,
      });
    /** The same in this process. */
    const run = (/** @type {string} */ input) => here(env, () => consoleTo(main, input));
    /** The machine's outbox entries: what is queued for the hub. */
    const outbox = () => entries({ dir: outboxDir(env) });
    return { dir, main, env, store, cli, run, outbox, pickup };
  };

  it("files a live session's message once in its own mailbox", async () => {
    const s = studio(undefined, { onHub: true });
    const r = s.cli(signed("prd-alpha"));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^sent console message c-prd-alpha to the hub for prd-alpha$/);
    await s.pickup();
    const box = sessionMailbox(s.main, "prd-alpha", s.env);
    expect(await listHere(box)).toMatchObject([
      {
        id: "m1",
        session: "prd-alpha",
        via: "console",
        console: { id: "c-prd-alpha", to: "prd-alpha", sig: SIG },
        from: { project: "studio", machine: "mac-a", session: "console" },
      },
    ]);
    const again = await s.run(signed("prd-alpha"));
    expect(again.status).toBe(0);
    // The hub holds one row per console id: a second send adds none (the listing below).
    expect(again.stdout).toContain("c-prd-alpha");
    await s.pickup();
    expect(await listHere(box)).toHaveLength(1);
    // Nothing in the project's own mailbox (the coordinator's).
    expect(await listHere(mailboxDir(s.main))).toEqual([]);
  });

  it("refuses an ended session, naming it, and queues it while another machine claims its topic", async () => {
    const s = studio();
    const r = await s.run(signed("plan-alpha"));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("plan-alpha");
    expect(r.stderr).toContain("not filed");
    expect(s.outbox()).toEqual([]);
    const at = new Date().toISOString();
    s.store.write(
      CLAIMS_FILE,
      () =>
        JSON.stringify({
          v: 1,
          claims: [
            {
              project: "studio",
              topic: "alpha",
              machine: "mac-b",
              account: null,
              at,
              renewedAt: at,
              state: "running",
            },
          ],
        }),
      "fleet: claim studio/alpha",
      { log: () => {} },
    );
    const q = await s.run(signed("plan-alpha"));
    expect(unnoticed(q.stderr)).toBe("");
    expect(q.status).toBe(0);
    expect(q.stdout).toContain("queued console message c-plan-alpha for plan-alpha");
    expect(s.outbox()).toMatchObject([{ session: "plan-alpha", via: "console" }]);
  });

  it("refuses a slice with no record while its prd is live here, naming the prd", async () => {
    const s = studio();
    const r = await s.run(signed("slice-alpha-2"));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("prd-alpha");
    expect(s.outbox()).toEqual([]);
  });

  /** Writes CLAIMS (a claims file's text) to S's store. */
  const claims = (/** @type {any} */ s, /** @type {string} */ text) =>
    s.store.write(CLAIMS_FILE, () => text, "fleet: claim studio/alpha", { log: () => {} });
  const alphaOnB = () => {
    const at = new Date().toISOString();
    return JSON.stringify({
      v: 1,
      claims: [
        {
          project: "studio",
          topic: "alpha",
          machine: "mac-b",
          account: null,
          at,
          renewedAt: at,
          state: "running",
        },
      ],
    });
  };

  it("refuses a recordless name whose topic no machine runs, and says so when the claims can't be read (RISA-2389)", async () => {
    const s = studio(undefined, { prd: false });
    const r = await s.run(signed("slice-alpha-3"));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("not filed:");
    expect(r.stderr).toContain("alpha");
    expect(s.outbox()).toEqual([]);
    claims(s, "{ not json");
    const b = await s.run(signed("slice-alpha-3"));
    expect(b.status).toBe(1);
    expect(b.stderr).toContain("the fleet claims can't be read");
    expect(s.outbox()).toEqual([]);
  });

  it("queues a name with no record here as one outbox envelope carrying session, via and console", async () => {
    // No prd-alpha here: the topic runs on another machine.
    const s = studio(undefined, { prd: false });
    claims(s, alphaOnB());
    const r = await s.run(signed("slice-alpha-3"));
    expect(r.stderr).not.toContain("not filed");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("queued console message c-slice-alpha-3 for slice-alpha-3");
    expect(r.stdout).toContain("outbox");
    expect(s.outbox()).toMatchObject([
      {
        to: "studio",
        text: "a fictional note for slice-alpha-3",
        from: { project: "studio", machine: "mac-a", session: "console" },
        session: "slice-alpha-3",
        via: "console",
        console: {
          id: "c-slice-alpha-3",
          to: "slice-alpha-3",
          text: "a fictional note for slice-alpha-3",
          sig: SIG,
        },
      },
    ]);
  });

  it("files backlog in the backlog session's own folder, never the coordinator's mailbox (RISA-2383)", async () => {
    const s = studio(undefined, { onHub: true });
    const r = await s.run(signed("backlog"));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^sent console message c-backlog to the hub for backlog$/);
    await s.pickup();
    expect(await listHere(backlogMailbox(s.main))).toMatchObject([
      { via: "console", console: { to: "backlog" } },
    ]);
    expect(await listHere(mailboxDir(s.main))).toEqual([]);
  });

  it("files coordinator in the project mailbox the coordinator reads, live or not (RISA-2383)", async () => {
    const s = studio(undefined, { onHub: true });
    writeFileSync(
      join(s.main, ".loops", ".sessions", "coordinator.json"),
      JSON.stringify({ ...LIVE, kind: "coordinator" }),
    );
    const r = await s.run(signed("coordinator"));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^sent console message c-coordinator to the hub for coordinator$/);
    await s.pickup();
    expect(await listHere(mailboxDir(s.main))).toMatchObject([
      { via: "console", console: { to: "coordinator" } },
    ]);
    expect(await listHere(join(s.main, ".loops", ".messages-to", "coordinator"))).toEqual([]);
    // Ended, it still files there: the backlog session reads that mailbox with no coordinator live.
    const ended = studio(undefined, { onHub: true });
    writeFileSync(
      join(ended.main, ".loops", ".sessions", "coordinator.json"),
      JSON.stringify({
        pid: 1,
        kind: "coordinator",
        started: "2026-11-28T08:00:00Z",
        ended: "2026-11-28T09:00:00Z",
        exit: 0,
      }),
    );
    const e = await ended.run(signed("coordinator"));
    expect(e.status).toBe(0);
    await ended.pickup();
    expect(await listHere(mailboxDir(ended.main))).toHaveLength(1);
    // The hub took it: the outbox keeps the sent row, nothing waits to be sent.
    expect(ended.outbox().filter((e) => !e.keep)).toEqual([]);
  });

  it("refuses a name that isn't a session's, naming the rule", async () => {
    const s = studio();
    const refused = [s.cli(signed("prd alpha", "c-bad"))];
    for (const to of ["prd/alpha", "../x", ""]) refused.push(await s.run(signed(to, "c-bad")));
    for (const r of refused) {
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("to must be a session's name");
    }
    expect(s.outbox()).toEqual([]);
    expect(existsSync(join(s.dir, "box"))).toBe(false);
  });

  it("queues a name with no record here for the hub when there is no inbox store", async () => {
    const s = studio();
    const lone = join(s.dir, "lone");
    mkdirSync(lone, { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(lone, "risa.json"), JSON.stringify({ ...fixture, name: "lone" }));
    writeFileSync(join(s.dir, "machine-lone.json"), JSON.stringify({ repos: [{ path: lone }] }));
    const env = {
      ...s.env,
      RISA_CONFIG: join(lone, "risa.json"),
      RISA_MACHINE_CONFIG: join(s.dir, "machine-lone.json"),
      RISA_INBOX_STORE: join(s.dir, "lone-clones"),
    };
    // A name with no topic: one with a topic no machine claims is refused (RISA-2389).
    const r = await here(env, () => consoleTo(lone, signed("hotfix-zeta")));
    expect(r.status).toBe(0);
    expect(entries({ dir: outboxDir(env) }).filter((e) => e.to === "lone")).toMatchObject([
      { session: "hotfix-zeta", via: "console", sig: expect.any(String) },
    ]);
  });

  describe("a send's own git calls (RISA-2598)", () => {
    /**
     * A send of TEXT to studio, studio's own store route, with `git` on PATH a stub that logs
     * each call: its result and the git calls it made (one line each).
     * @param {ReturnType<typeof studio>} s @param {string} text
     */
    const counted = (s, text) => {
      const bin = join(s.dir, "bin");
      const log = join(s.dir, `git-${Math.random().toString(36).slice(2)}.log`);
      if (!existsSync(join(bin, "git"))) {
        const real = must("sh", ["-c", "command -v git"]).trim();
        mkdirSync(bin, { recursive: true });
        writeFileSync(
          join(bin, "git"),
          `#!/bin/sh\nprintf '%s\\n' "$*" >> "$RISA_TEST_GIT_LOG"\nexec ${real} "$@"\n`,
          { mode: 0o755 },
        );
      }
      const preload = join(bin, "node-count.mjs");
      if (!existsSync(preload))
        writeFileSync(
          preload,
          'import { appendFileSync } from "node:fs";\n' +
            'appendFileSync(process.env.RISA_TEST_GIT_LOG, `node ${process.argv.slice(1).join(" ")}\\n`);\n',
        );
      writeFileSync(log, "");
      const r = bounded(process.execPath, [CLI, "message", "studio", text, "--main", s.main], {
        encoding: "utf8",
        env: {
          ...s.env,
          PATH: `${bin}:${s.env.PATH}`,
          NODE_OPTIONS: `${s.env.NODE_OPTIONS ?? ""} --import ${pathToFileURL(preload).href}`.trim(),
          RISA_TEST_GIT_LOG: log,
          RISA_SESSION: "backlog",
          RISA_SESSION_NAME: "",
        },
      });
      const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
      // The send's own process logs itself first; each node line after it is a child (the hub calls).
      const nodes = lines.filter((c) => c.startsWith("node "));
      return {
        r,
        calls: lines.filter((c) => !c.startsWith("node ")),
        children: nodes.slice(1),
      };
    };
    const fetches = (/** @type {string[]} */ calls) => calls.filter((c) => / fetch /.test(c)).length;

    it("a hub send by the last fetched copy fetches nothing and reads the store in three calls", () => {
      const s = studio(undefined, { prd: false });
      const { r, calls, children } = counted(s, "a fictional note through the hub");
      expect(r.status).toBe(0);
      expect(s.outbox()).toMatchObject([{ to: "studio", text: "a fictional note through the hub" }]);
      // Before: a fetch and ten reads (the files, the marker, peersOf's again).
      expect(fetches(calls)).toBe(0);
      expect(calls.length).toBeLessThanOrEqual(3);
      // The drain asked the (dead) hub in the send's own Node: no hub-ops child (RISA-4461).
      // Twelve children before (a fetch, ten reads, the hub call), three now.
      expect(r.stdout).toContain("the hub isn't answering");
      expect(children).toEqual([]);
      expect(calls.length + children.length).toBeLessThanOrEqual(3);
    });

    it("a cutover the last fetched copy predates still reaches the hub", () => {
      const s = studio(markerText(["claims"]), { prd: false });
      // The cutover reaches the store through another clone: the send's copy predates it.
      storeFor(s.store.repo, { env: { ...s.env, RISA_INBOX_STORE: join(s.dir, "cutover") } }).write(
        MARKER_FILE,
        () => markerText(["messages"]),
        "fixture marker",
        { log: () => {} },
      );
      const later = counted(s, "a fictional note after the cutover");
      expect(later.r.status).toBe(0);
      expect(s.outbox()).toMatchObject([{ to: "studio", text: "a fictional note after the cutover" }]);
      // The drain asked the hub, in the send's own Node (RISA-4461), and so did the read of who leads, for
      // the send's line: no child.
      expect(later.r.stdout).toContain("the hub isn't answering");
      expect(later.children).toEqual([]);
    });
  });
});

describe("message --to (direct-messaging)", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let remote;
  /** @type {string} */ let sample;
  /** @type {Record<string, string | undefined>} */ let env;

  const run = (/** @type {string[]} */ args, extra = {}) =>
    bounded("node", [CLI, ...args, "--main", sample], {
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(sample, "risa.json"), ...extra },
    });
  /** A send from sample to PROJECT in this process, addressed to TO. */
  const send = (
    /** @type {string} */ project,
    /** @type {string} */ text,
    /** @type {string | undefined} */ to,
    extra = {},
  ) => sendHere(sample, { ...env, RISA_CONFIG: join(sample, "risa.json"), ...extra }, project, text, { to });
  /** The machine's outbox entries carrying TEXT (the hub is down: every send waits there). */
  const queuedWith = (/** @type {string} */ text) =>
    entries({ dir: outboxDir(env) }).filter((e) => e.text === text);

  beforeAll(() => {
    root = realpathSync(tempDir("message-to-test-"));
    remote = join(root, "store.git");
    must("git", ["init", "-q", "--bare", "-b", "main", remote]);
    // Its config name is `sample`, its store name `sample-store` (its inbox file's stem).
    sample = join(root, "sample");
    mkdirSync(join(sample, ".loops", ".sessions"), { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(sample, "risa.json"),
      JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, file: "sample-store.md" } }),
    );
    // Its registry names the topics alpha and t1 (no session of either runs).
    mkdirSync(join(sample, "plans"), { recursive: true });
    writeFileSync(
      join(sample, "plans", "backlog.md"),
      [
        "# Backlog",
        "",
        "## PRDs",
        "",
        "| PRD | Flags | After | Hot files | Doc and notes |",
        "| --- | --- | --- | --- | --- |",
        "| `alpha` | — | — | — | — |",
        "| `t1` | — | — | — | — |",
        "",
      ].join("\n"),
    );
    // Its backlog runs here: a backlog session record (ended).
    writeFileSync(
      join(sample, ".loops", ".sessions", "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
    );
    const machineFile = join(root, "machine.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: sample }] }));
    env = {
      ...process.env,
      HOME: join(root, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_MACHINE_CONFIG: machineFile,
      RISA_MACHINE_NAME: "alpha",
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MESSAGES_DIR: "",
      RISA_SESSION: "coordinator",
      RISA_SESSION_NAME: "coordinator",
      RISA_HUB_URL: DEAD_HUB,
      RISA_MACHINE_KEY: join(root, "alpha.key"),
      ...compileCache(root),
    };
    const store = storeFor(remote, { env });
    // other has no checkout here: the store's file names it.
    store.write("other.md", () => "# other\n", "fixture other", { log: () => {} });
    store.write(MARKER_FILE, () => markerText(["messages"]), "fixture marker", { log: () => {} });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("a coordinator's --to backlog is addressed to the backlog session (RISA-1564)", async () => {
    const r = await send("sample", "the wave landed", "backlog");
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(queuedWith("the wave landed")).toMatchObject([{ to: "sample-store", session: "backlog" }]);
  });

  it("--to coordinator and a session name are each the envelope's session", async () => {
    expect((await send("sample", "for the coordinator", "coordinator")).status).toBe(0);
    expect((await send("sample", "for the prd", "prd-alpha")).status).toBe(0);
    expect(queuedWith("for the coordinator")).toMatchObject([{ session: "coordinator" }]);
    expect(queuedWith("for the prd")).toMatchObject([{ session: "prd-alpha" }]);
  });

  it("a project named by its config name is sent to its store name (RISA-1815)", () => {
    const r = run(["message", "sample", "checkpoints due"]);
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(queuedWith("checkpoints due")).toMatchObject([
      { to: "sample-store", from: { project: "sample-store" } },
    ]);
  });

  it("a --to send over many records runs one ps (RISA-3430)", () => {
    const dir = join(root, "many-sessions");
    const bin = join(root, "ps-stub");
    const calls = join(root, "ps-calls");
    mkdirSync(dir, { recursive: true });
    mkdirSync(bin, { recursive: true });
    for (const [i, pid] of [process.pid, process.ppid, 1, 99_991, 99_992].entries())
      writeFileSync(join(dir, `slice-many-${i}.json`), JSON.stringify({ pid, kind: "slice" }));
    writeFileSync(join(bin, "ps"), `#!/bin/sh\necho "$@" >> "${calls}"\nexec /bin/ps "$@"\n`, {
      mode: 0o755,
    });
    const r = run(["message", "sample", "one probe", "--to", "prd-alpha"], {
      PATH: `${bin}:${env.PATH}`,
      RISA_SESSIONS_DIR: dir,
    });
    expect(r.status).toBe(0);
    expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("a send to another machine carries the addressed name in session", async () => {
    const r = await send("other", "is the fixture ready", "prd-beta");
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(queuedWith("is the fixture ready")).toMatchObject([{ to: "other", session: "prd-beta" }]);
  });

  it("orchestrator:<topic> and a bare registry topic reach prd-<topic>; an unknown name is refused (RISA-2662, RISA-2667)", async () => {
    for (const to of ["orchestrator:t1", "t1"]) {
      const r = await send("sample", `asked via ${to}`, to);
      // Sent, and said to wait: no prd-t1 is live (RISA-3289).
      expect(unnoticed(r.stderr)).toContain("no session prd-t1 is live here");
      expect(r.status).toBe(0);
    }
    for (const to of ["orchestrator:t1", "t1"])
      expect(queuedWith(`asked via ${to}`)).toMatchObject([{ session: "prd-t1" }]);
    const r = await send("sample", "for nobody", "nobody");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("orchestrator:<topic>");
    expect(r.stdout).not.toContain("queued");
    expect(queuedWith("for nobody")).toEqual([]);
  });

  it("a slice live only on another machine (its topic claimed there) is accepted (RISA-2727)", async () => {
    const before = await send("sample", "for the far slice", "slice-gamma-3");
    expect(before.status).not.toBe(0);
    const at = new Date().toISOString();
    storeFor(remote, { env }).write(
      CLAIMS_FILE,
      () =>
        JSON.stringify({
          v: 1,
          claims: [
            {
              project: "sample-store",
              topic: "gamma",
              machine: "beta",
              account: null,
              at,
              renewedAt: at,
              state: "running",
            },
          ],
        }),
      "fleet: claim sample-store/gamma",
      { log: () => {} },
    );
    const r = await send("sample", "for the far slice", "slice-gamma-3");
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(queuedWith("for the far slice")).toMatchObject([{ session: "slice-gamma-3" }]);
  });

  it("a headless slice whose session has ended is refused naming its restart, the message kept; a live one is sent (RISA-3016)", async () => {
    const sessions = join(sample, ".loops", ".sessions");
    const me = processOf(process.pid);
    if (!me) throw new Error("no ps reading of the test's own process");
    const slice = (/** @type {Record<string, unknown>} */ extra) => ({
      pid: process.pid,
      kind: "slice",
      topic: "t1",
      headless: "true",
      started: new Date(me.startedMs).toISOString(),
      ...extra,
    });
    writeFileSync(
      join(sessions, "slice-t1-4.json"),
      JSON.stringify(slice({ ended: new Date().toISOString() })),
    );
    writeFileSync(join(sessions, "slice-t1-5.json"), JSON.stringify(slice({})));
    // sample's mailboxes are on the hub for this case: the kept message is a row there.
    const moved = hubMailbox(sample, { ...hub, machine: "alpha" });
    moved.env = { ...moved.env, HOME: join(root, "hub-home"), RISA_MESSAGES_DIR: "" };
    onTestFinished(() => rmSync(moved.box, { recursive: true, force: true }));
    const ended = await send("sample", "fix the lint", "slice-t1-4", moved.env);
    expect(ended.status).not.toBe(0);
    expect(ended.stdout).not.toContain("sent");
    expect(ended.stderr).toContain("slice t1 4 --restart");
    // The refusal keeps it in the ended slice's mailbox, read once it restarts; nothing is sent.
    await pickupHere(sample, { ...env, ...moved.env });
    expect((await listHere(sessionMailbox(sample, "slice-t1-4", {}))).map((m) => m.text)).toEqual([
      "fix the lint",
    ]);
    expect(queuedWith("fix the lint")).toEqual([]);
    const live = await send("sample", "fix the format", "slice-t1-5");
    expect(unnoticed(live.stderr)).toBe("");
    expect(live.status).toBe(0);
    expect(queuedWith("fix the format")).toMatchObject([{ session: "slice-t1-5" }]);
  });

  it("a live headless slice whose heartbeat is idle is sent to, and stderr says nothing reads it until woken; one at work or with no heartbeat isn't (RISA-3762)", async () => {
    const sessions = join(sample, ".loops", ".sessions");
    const me = processOf(process.pid);
    if (!me) throw new Error("no ps reading of the test's own process");
    writeFileSync(
      join(sessions, "slice-t1-5.json"),
      JSON.stringify({
        pid: process.pid,
        kind: "slice",
        topic: "t1",
        headless: "true",
        started: new Date(me.startedMs).toISOString(),
      }),
    );
    const beats = join(sample, ".loops", ".heartbeat", "slice-t1-5");
    mkdirSync(beats, { recursive: true });
    onTestFinished(() => rmSync(beats, { recursive: true, force: true }));
    const at = new Date(Date.now() - 60_000).toISOString();
    const beat = (/** @type {Record<string, unknown>} */ extra) =>
      writeFileSync(
        join(beats, "session.json"),
        JSON.stringify({ pid: process.pid, firstAt: at, busyAt: at, stoppedAt: at, running: {}, ...extra }),
      );

    beat({});
    const idle = await send("sample", "the lint again", "slice-t1-5");
    expect(idle.status).toBe(0);
    expect(queuedWith("the lint again")).toMatchObject([{ session: "slice-t1-5" }]);
    expect(idle.stderr).toContain("slice-t1-5 is idle");
    expect(idle.stderr).toContain("slice t1 5 --restart");

    beat({ running: { call1: { tool: "Bash", command: "pnpm test", at } } });
    const busy = await send("sample", "the format again", "slice-t1-5");
    expect(unnoticed(busy.stderr)).toBe("");
    expect(busy.status).toBe(0);
    expect(queuedWith("the format again")).toMatchObject([{ session: "slice-t1-5" }]);

    rmSync(join(beats, "session.json"));
    const none = await send("sample", "the types again", "slice-t1-5");
    expect(unnoticed(none.stderr)).toBe("");
    expect(none.status).toBe(0);
  });

  it("names a fleet claims read error, never 'no live session' (RISA-2727)", async () => {
    const store = storeFor(remote, { env });
    const kept = store.read(CLAIMS_FILE);
    store.write(CLAIMS_FILE, () => "not json\n", "fleet: a broken claims file", { log: () => {} });
    try {
      const r = await send("sample", "while claims are broken", "slice-delta-2");
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("fleet claims can't be read");
      expect(queuedWith("while claims are broken")).toEqual([]);
    } finally {
      store.write(CLAIMS_FILE, () => kept ?? "", "fleet: claims back", { log: () => {} });
    }
  });

  it("names a registry read error, never 'no topic' (RISA-2727)", async () => {
    const registry = join(sample, "plans", "backlog.md");
    const text = readFileSync(registry, "utf8");
    rmSync(registry);
    mkdirSync(registry);
    try {
      const r = await send("sample", "while unreadable", "t1");
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("EISDIR");
    } finally {
      rmSync(registry, { recursive: true });
      writeFileSync(registry, text);
    }
  });

  it("refuses console and risa as --to, sending nothing", async () => {
    for (const to of ["console", "risa"]) {
      const r = await send("sample", "not for a project", to);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(to);
    }
    expect(queuedWith("not for a project")).toEqual([]);
  });

  it("the message help names --to and the text limit", () => {
    const help = commandUsage(DEFAULT_NAMES, "message");
    expect(help).toContain("--to");
    expect(help).toMatch(alone(MAX_TEXT));
  });
});

describe("namelessTest (RISA-2728)", () => {
  it("a caller with no session never takes project mail, whoever is live", () => {
    expect(namelessTest("")?.()).toBe(false);
    expect(namelessTest("hotfix-x")).toBeNull();
  });
});
