// Replies and the sender's view (direct-messaging slice 8): message.mjs reply and sentList,
// and the CLI's exit codes. A temp bare repo stands in for the inbox store; the hub is a
// fake call (op, args) recording what reaches it. The projects (sample, other) and machines
// (alpha, beta) are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { HubDown } from "./store/hub-db.mjs";
import { HOMES_FILE } from "./home.mjs";
import { MARKER_FILE, markerText } from "./store/live-backend.mjs";
import { reply, sentList } from "./message.mjs";
import { backlogMailbox, createMessage, listMessages, ownMailbox, sessionMailbox } from "./messages.mjs";
import { entries, put } from "./outbox.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("./message.mjs", import.meta.url));
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

/**
 * Project sample on machine alpha, its own backlog's home here and other's on beta, with
 * messages on the hub when HUB is true. Returns its env, folders and a fake hub.
 */
function project(hub = true) {
  const dir = testTempDir("message-reply-");
  const remote = join(dir, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const main = join(dir, "sample");
  mkdirSync(main, { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote } }),
  );
  const machineFile = join(dir, "machine.json");
  writeFileSync(machineFile, JSON.stringify({ repos: [{ path: main }] }));
  const env = {
    ...process.env,
    ...IDENTITY,
    HOME: join(dir, "home"),
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: machineFile,
    RISA_MACHINE_NAME: "alpha",
    RISA_INBOX_STORE: join(dir, "clones"),
    RISA_MESSAGES_DIR: join(dir, "box"),
    // A real session's env: the launchers set its name, never RISA_SESSION.
    RISA_SESSION: "",
    RISA_SESSION_NAME: "prd-sample",
    RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
    RISA_MACHINE_KEY: join(dir, "alpha.key"),
  };
  const store = storeFor(remote, { env });
  const homes = {
    sample: { machine: "alpha", since: "2026-12-01T10:00:00Z" },
    other: { machine: "beta", since: "2026-12-01T10:00:00Z" },
  };
  store.write(HOMES_FILE, () => `${JSON.stringify(homes)}\n`, "homes", { log: () => {} });
  if (hub) store.write(MARKER_FILE, () => markerText(["messages"]), "marker", { log: () => {} });
  /** @type {{ op: string, args: any }[]} */
  const calls = [];
  /** @type {Record<string, (args: any) => any>} */
  const answers = {
    "keys.publish": () => ({ published: true }),
    "messages.sync": () => ({ taken: [] }),
  };
  const call = (/** @type {string} */ op, /** @type {any} */ args) => {
    calls.push({ op, args });
    const answer = answers[op];
    if (!answer) throw new Error(`fake hub: no ${op}`);
    return answer(args);
  };
  const outbox = join(dir, "outbox");
  const opts = { main, env, hub: call, log: () => {}, outbox, stateDir: join(dir, "state") };
  // The caller's mailbox: prd-sample's own folder (message.mjs readerOf).
  const box = sessionMailbox(main, "prd-sample", env);
  const cli = (/** @type {string[]} */ args, extra = {}) =>
    runGroup(process.execPath, [CLI, "message", ...args, "--main", main], {
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  return { main, env, box, outbox, calls, answers, opts, cli };
}

const synced = (/** @type {{ op: string, args: any }[]} */ calls) =>
  calls.filter((c) => c.op === "messages.sync").flatMap((c) => c.args.entries);

const peerMessage = (/** @type {string} */ box) =>
  createMessage(box, {
    from: { project: "other", machine: "beta", session: "coordinator" },
    to: "sample",
    text: "is the fictional wave landed?",
    storeId: "beta-1-abcdef",
  });

const consoleMessage = (/** @type {string} */ box) =>
  createMessage(box, {
    from: { project: "sample", machine: "alpha", session: "console" },
    to: "sample",
    text: "pause the fictional wave",
    via: "console",
    console: { id: "c-7", to: "coordinator", sentAt: "2026-12-06T10:00:00Z", sig: "0".repeat(64) },
  });

const doneAt = (/** @type {string} */ box, /** @type {string} */ id) =>
  listMessages(box, { done: true }).find((m) => m.id === id)?.doneAt ?? null;

describe("reply", () => {
  it("sends to the original's project and session, linked by inReplyTo, and marks it done", () => {
    const p = project();
    const m = peerMessage(p.box);
    reply({ ...p.opts, id: m.id, text: "landed at noon", session: "prd-sample" });
    const [sent] = synced(p.calls);
    expect(sent).toMatchObject({
      to: "other",
      session: "coordinator",
      inReplyTo: "beta-1-abcdef",
      text: "landed at noon",
      from: { project: "sample", machine: "alpha", session: "prd-sample" },
    });
    expect(sent.sig).toEqual(expect.any(String));
    expect(doneAt(p.box, m.id)).toEqual(expect.any(String));
  });

  it("answers a console message with a row to project console for the console's sender", () => {
    const p = project();
    const m = consoleMessage(p.box);
    reply({ ...p.opts, id: m.id, text: "paused", session: "coordinator" });
    expect(synced(p.calls)).toMatchObject([
      { to: "console", session: "console", inReplyTo: "c-7", text: "paused" },
    ]);
    expect(doneAt(p.box, m.id)).toEqual(expect.any(String));
  });

  it("leaves the original undone when the hub refuses the send", () => {
    const p = project();
    const m = peerMessage(p.box);
    p.answers["keys.publish"] = () => {
      throw new Error("keys.publish: machine alpha already has a different public key on the hub");
    };
    expect(() => reply({ ...p.opts, id: m.id, text: "landed" })).toThrow(/refused this machine's key/);
    expect(doneAt(p.box, m.id)).toBeNull();
  });

  it("a reply whose drain fails past the hub is said, and its retry sends that one reply", () => {
    const p = project();
    const m = peerMessage(p.box);
    let fail = true;
    p.answers["messages.sync"] = () => {
      if (fail) throw new Error("fictional sync fault");
      return { taken: [] };
    };
    expect(() => reply({ ...p.opts, id: m.id, text: "landed" })).toThrow(/fictional sync fault/);
    expect(doneAt(p.box, m.id)).toEqual(expect.any(String));
    fail = false;
    reply({ ...p.opts, id: m.id, text: "landed" });
    const ids = new Set(synced(p.calls).map((e) => e.id));
    expect(ids.size).toBe(1);
    expect(entries({ dir: p.outbox })).toHaveLength(1);
  });

  it("refuses a reply to a notice from Risa, leaving it undone", () => {
    const p = project();
    const m = createMessage(p.box, {
      from: { project: "other", machine: "beta", session: "risa" },
      to: "sample",
      text: "your message was dropped unread",
    });
    expect(() => reply({ ...p.opts, id: m.id, text: "thanks" })).toThrow(/notice from Risa/);
    expect(p.calls).toEqual([]);
    expect(doneAt(p.box, m.id)).toBeNull();
  });

  it("on a local route files the reply with inReplyTo", () => {
    const p = project(false);
    const m = createMessage(p.box, {
      from: { project: "sample", machine: "alpha", session: "backlog" },
      to: "sample",
      text: "take the fictional fix",
    });
    reply({ ...p.opts, id: m.id, text: "taken" });
    expect(listMessages(backlogMailbox(p.main))).toMatchObject([
      { to: "sample", session: "backlog", inReplyTo: m.id, text: "taken" },
    ]);
  });
});

describe("a named session's send and its reply", () => {
  it("the tender answers a reply in its own folder, not the project mailbox's message of its id", () => {
    const p = project(false);
    const tender = { RISA_SESSION_NAME: "tender" };
    const env = { ...p.env, ...tender };
    const project_ = ownMailbox(p.main, env);
    const own = sessionMailbox(p.main, "tender", env);
    const mail = { from: { project: "other", machine: "beta", session: "coordinator" }, to: "sample" };
    const earlier = createMessage(own, { ...mail, text: "an earlier one" });
    expect(p.cli(["sample", "a fictional report", "--to", "backlog"], tender).status).toBe(0);
    const [m] = listMessages(backlogMailbox(p.main));
    expect(m.from.session).toBe("tender");
    expect(p.cli(["--reply", m.id, "seen"], { RISA_SESSION_NAME: "backlog" }).status).toBe(0);
    const answer = listMessages(own).find((x) => x.inReplyTo === m.id);
    expect(answer?.id).toBe("m2");
    // The project mailbox's m1 (the tender reads it too, PROJECT_READERS) clashes with earlier.
    const theirs = createMessage(project_, { ...mail, text: "the project's" });

    const r = p.cli(["--reply", "m2", "thanks"], tender);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(doneAt(own, "m2")).toEqual(expect.any(String));
    expect(doneAt(project_, theirs.id)).toBeNull();
    // m1 is in both folders: refused, neither done.
    const both = p.cli(["--reply", earlier.id, "which?"], tender);
    expect(both.status).not.toBe(0);
    expect(both.stderr).toMatch(/both/);
    expect(doneAt(project_, theirs.id)).toBeNull();
    expect(doneAt(own, earlier.id)).toBeNull();
  });

  it("carries the session as from.session, so the backlog's reply comes back to its folder", () => {
    const p = project(false);
    const sent = p.cli(["sample", "take the fictional fix", "--to", "backlog"]);
    expect(sent.stderr).toBe("");
    expect(sent.status).toBe(0);
    const [m] = listMessages(backlogMailbox(p.main));
    expect(m.from.session).toBe("prd-sample");
    const r = p.cli(["--reply", m.id, "taken"], { RISA_SESSION_NAME: "backlog" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(listMessages(p.box)).toMatchObject([
      { session: "prd-sample", inReplyTo: m.id, text: "taken", from: { session: "backlog" } },
    ]);
    expect(doneAt(backlogMailbox(p.main), m.id)).toEqual(expect.any(String));
  });

  it("refuses an id in both of the backlog session's folders, marking neither done", () => {
    const p = project(false);
    const env = { ...p.env, RISA_SESSION_NAME: "backlog" };
    const mail = { from: { project: "other", machine: "beta", session: "coordinator" }, to: "sample" };
    const a = createMessage(ownMailbox(p.main, env), { ...mail, text: "the project's" });
    const b = createMessage(backlogMailbox(p.main), { ...mail, text: "the backlog's own" });
    expect(a.id).toBe(b.id);
    expect(() => reply({ ...p.opts, env, id: a.id, text: "which?" })).toThrow(
      /the project's.*the backlog's own/,
    );
    expect(doneAt(ownMailbox(p.main, env), a.id)).toBeNull();
    expect(doneAt(backlogMailbox(p.main), b.id)).toBeNull();
  });

  it("with --box answers the named folder's message, linked, and marks only it done", () => {
    const p = project(false);
    const env = { ...p.env, RISA_SESSION_NAME: "backlog" };
    const mail = { to: "sample", text: "a fictional ask" };
    const a = createMessage(ownMailbox(p.main, env), {
      ...mail,
      from: { project: "sample", machine: "alpha", session: "prd-one" },
    });
    const b = createMessage(backlogMailbox(p.main), {
      ...mail,
      from: { project: "sample", machine: "alpha", session: "prd-two" },
    });
    const r = p.cli(["--reply", b.id, "--box", "own", "yes"], { RISA_SESSION_NAME: "backlog" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(listMessages(sessionMailbox(p.main, "prd-two", env))).toMatchObject([
      { inReplyTo: b.id, text: "yes" },
    ]);
    expect(doneAt(backlogMailbox(p.main), b.id)).toEqual(expect.any(String));
    expect(doneAt(ownMailbox(p.main, env), a.id)).toBeNull();
  });
});

describe("the CLI's refusals", () => {
  it("a refused reply exits non-zero and leaves the original undone", () => {
    const p = project(false);
    const m = createMessage(p.box, {
      from: { project: "sample", machine: "alpha", session: "backlog" },
      to: "sample",
      text: "take the fictional fix",
    });
    const r = p.cli(["--reply", m.id, "x".repeat(2001)]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/at most 2000/);
    expect(doneAt(p.box, m.id)).toBeNull();
  });

  it("before the cutover refuses a console reply and --sent, naming the cutover", () => {
    const p = project(false);
    const m = consoleMessage(p.box);
    const r = p.cli(["--reply", m.id, "paused"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/cutover/);
    expect(doneAt(p.box, m.id)).toBeNull();
    const s = p.cli(["--sent", "--json"]);
    expect(s.status).not.toBe(0);
    expect(s.stderr).toMatch(/cutover/);
  });
});

describe("sentList", () => {
  const row = (/** @type {string} */ id, /** @type {string} */ state, dropReason = null) => ({
    record: {
      id,
      from: { project: "sample", machine: "alpha", session: "prd-sample" },
      to: "other",
      text: id,
      sentAt: "2026-12-06T10:00:00Z",
    },
    seq: 1,
    state,
    dropReason,
  });

  it("gives the hub's rows by state and the outbox's own entries as queued", () => {
    const p = project();
    p.answers["messages.sent"] = () => ({
      rows: [
        row("h1", "queued"),
        row("h2", "delivered"),
        row("h3", "read"),
        row("h4", "dropped", "bad signature"),
      ],
    });
    const own = {
      id: "o1",
      from: { project: "sample", machine: "alpha", session: "prd-sample" },
      to: "other",
      text: "o1",
      sentAt: new Date().toISOString(),
    };
    put(own, { dir: p.outbox });
    put({ ...row("h1", "queued").record }, { dir: p.outbox });
    put({ ...own, id: "o2", from: { ...own.from, session: "backlog" } }, { dir: p.outbox });
    const { rows, hubDown } = sentList({ ...p.opts, session: "prd-sample" });
    expect(hubDown).toBe(false);
    expect(p.calls.find((c) => c.op === "messages.sent")?.args).toEqual({
      project: "sample",
      session: "prd-sample",
    });
    expect(rows.map((r) => [r.id, r.state])).toEqual([
      ["h1", "queued"],
      ["h2", "delivered"],
      ["h3", "read"],
      ["h4", "dropped"],
      ["o1", "queued"],
    ]);
    expect(rows[3].dropReason).toBe("bad signature");
  });

  it("with the hub down lists the outbox and says so", () => {
    const p = project();
    p.answers["messages.sent"] = () => {
      throw new HubDown("connection refused");
    };
    put(
      {
        id: "o1",
        from: { project: "sample", machine: "alpha", session: null },
        to: "other",
        text: "o1",
        sentAt: new Date().toISOString(),
      },
      { dir: p.outbox },
    );
    const { rows, hubDown } = sentList(p.opts);
    expect(hubDown).toBe(true);
    expect(rows.map((r) => [r.id, r.state])).toEqual([["o1", "queued"]]);
    expect(entries({ dir: p.outbox })).toHaveLength(1);
  });
});
