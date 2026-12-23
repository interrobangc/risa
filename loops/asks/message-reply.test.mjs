// Replies and the sender's view (direct-messaging slice 8): message.ts reply and sentList,
// and the CLI's exit codes. A temp bare repo stands in for the inbox store; the hub is a
// fake call (op, args) recording what reaches it, but for one case on a real hub (freshHub)
// the CLI sends to and the pickup files from. The projects (sample, other) and machines
// (alpha, beta) are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HubDown, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { HOMES_FILE } from "../fleet/home.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { reply, sentList } from "../commands/message-send.ts";
import { pickup } from "../messaging/pickup.ts";
import {
  backlogMailbox,
  createMessage,
  listMessages,
  ownMailbox,
  sessionMailbox,
} from "../messaging/messages.ts";
import { entries, outboxDir, put } from "../messaging/outbox.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("./message.ts", import.meta.url));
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
  // The caller's mailbox: prd-sample's own folder (message.ts readerOf).
  const box = sessionMailbox(main, "prd-sample", env);
  const cli = (/** @type {string[]} */ args, extra = {}) =>
    runGroup(process.execPath, [CLI, "message", ...args, "--main", main], {
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  return { dir, main, env, box, outbox, calls, answers, opts, cli };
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

/** Files the envelope E in DIR as the pickup does. */
const pickedUp = (/** @type {string} */ dir, /** @type {any} */ e) =>
  createMessage(dir, {
    from: e.from,
    to: e.to,
    text: e.text,
    sentAt: e.sentAt,
    storeId: e.id,
    session: e.session,
    inReplyTo: e.inReplyTo ?? null,
  });

const doneAt = (/** @type {string} */ box, /** @type {string} */ id) =>
  listMessages(box, { done: true }).find((m) => m.id === id)?.doneAt ?? null;

describe("reply", () => {
  it("sends to the original's project and session, linked by inReplyTo, and marks it done", async () => {
    const p = project();
    const m = peerMessage(p.box);
    await reply({ ...p.opts, id: m.id, text: "landed at noon", session: "prd-sample" });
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

  it("answers a console message with a row to project console for the console's sender", async () => {
    const p = project();
    const m = consoleMessage(p.box);
    await reply({ ...p.opts, id: m.id, text: "paused", session: "coordinator" });
    expect(synced(p.calls)).toMatchObject([
      { to: "console", session: "console", inReplyTo: "c-7", text: "paused" },
    ]);
    expect(doneAt(p.box, m.id)).toEqual(expect.any(String));
  });

  it("leaves the original undone when the hub refuses the send", async () => {
    const p = project();
    const m = peerMessage(p.box);
    p.answers["keys.publish"] = () => {
      throw new Error("keys.publish: machine alpha already has a different public key on the hub");
    };
    await expect(reply({ ...p.opts, id: m.id, text: "landed" })).rejects.toThrow(
      /refused this machine's key/,
    );
    expect(doneAt(p.box, m.id)).toBeNull();
  });

  it("a reply whose drain fails past the hub is said, and its retry sends that one reply", async () => {
    const p = project();
    const m = peerMessage(p.box);
    let fail = true;
    p.answers["messages.sync"] = () => {
      if (fail) throw new Error("fictional sync fault");
      return { taken: [] };
    };
    await expect(reply({ ...p.opts, id: m.id, text: "landed" })).rejects.toThrow(/fictional sync fault/);
    expect(doneAt(p.box, m.id)).toEqual(expect.any(String));
    fail = false;
    await reply({ ...p.opts, id: m.id, text: "landed" });
    const ids = new Set(synced(p.calls).map((e) => e.id));
    expect(ids.size).toBe(1);
    expect(entries({ dir: p.outbox })).toHaveLength(1);
  });

  it("takes the bare number the wait printed for its m id, in a reply and in messages --done (RISA-3603)", async () => {
    const p = project();
    const m = peerMessage(p.box);
    expect(m.id).toBe("m1");
    await reply({ ...p.opts, id: "1", text: "landed", session: "prd-sample" });
    expect(synced(p.calls)).toMatchObject([{ to: "other", inReplyTo: "beta-1-abcdef" }]);
    expect(doneAt(p.box, "m1")).toEqual(expect.any(String));
    const n = createMessage(p.box, {
      from: { project: "other", machine: "beta" },
      to: "sample",
      text: "and the next?",
    });
    expect(n.id).toBe("m2");
    const done = runGroup(process.execPath, [CLI, "messages", "--done", n.id.slice(1), "--main", p.main], {
      encoding: "utf8",
      env: p.env,
    });
    expect(done.status).toBe(0);
    expect(doneAt(p.box, n.id)).toEqual(expect.any(String));
    await expect(reply({ ...p.opts, id: "7", text: "landed" })).rejects.toThrow(/no message m7\b/);
  });

  it("refuses a reply to a notice from Risa, leaving it undone", async () => {
    const p = project();
    const m = createMessage(p.box, {
      from: { project: "other", machine: "beta", session: "risa" },
      to: "sample",
      text: "your message was dropped unread",
    });
    await expect(reply({ ...p.opts, id: m.id, text: "thanks" })).rejects.toThrow(/notice from Risa/);
    expect(p.calls).toEqual([]);
    expect(doneAt(p.box, m.id)).toBeNull();
  });

  it("to its own project sends the reply through the hub with inReplyTo", async () => {
    const p = project();
    const m = createMessage(p.box, {
      from: { project: "sample", machine: "alpha", session: "backlog" },
      to: "sample",
      text: "take the fictional fix",
    });
    await reply({ ...p.opts, id: m.id, text: "taken" });
    expect(synced(p.calls)).toMatchObject([
      { to: "sample", session: "backlog", inReplyTo: m.id, text: "taken" },
    ]);
    expect(listMessages(backlogMailbox(p.main))).toEqual([]);
  });
});

describe("a named session's send and its reply", () => {
  it("the tender answers a reply in its own folder, not the project mailbox's message of its id", async () => {
    const p = project();
    const env = { ...p.env, RISA_SESSION_NAME: "tender" };
    const project_ = ownMailbox(p.main, env);
    const own = sessionMailbox(p.main, "tender", env);
    const mail = { from: { project: "other", machine: "beta", session: "coordinator" }, to: "sample" };
    const earlier = createMessage(own, { ...mail, text: "an earlier one" });
    // The tender's report through the CLI: the fixture's hub URL is dead, so it queues in the outbox.
    const report = p.cli(["sample", "a fictional report", "--to", "backlog"], {
      RISA_SESSION_NAME: "tender",
    });
    expect(report.status).toBe(0);
    const [e] = entries({ dir: outboxDir(env) });
    expect(e).toMatchObject({ to: "sample", session: "backlog", from: { session: "tender" } });
    // As the pickup files it in the backlog session's folder; the backlog session answers it.
    const asked = pickedUp(backlogMailbox(p.main), e);
    await reply({
      ...p.opts,
      env: { ...p.env, RISA_SESSION_NAME: "backlog" },
      id: asked.id,
      text: "seen",
      session: "backlog",
    });
    const [back] = synced(p.calls);
    expect(back).toMatchObject({
      to: "sample",
      session: "tender",
      inReplyTo: e.id,
      from: { session: "backlog" },
    });
    // As the pickup files the answer in the tender's own folder: m2.
    const answer = pickedUp(own, back);
    expect(answer.id).toBe("m2");
    // The project mailbox's m1 (the tender reads it too, PROJECT_READERS) clashes with earlier.
    const theirs = createMessage(project_, { ...mail, text: "the project's" });

    await reply({ ...p.opts, env, id: "m2", text: "thanks", session: "tender" });
    expect(synced(p.calls).filter((x) => x.text === "thanks")).toMatchObject([
      { to: "sample", session: "backlog", inReplyTo: back.id },
    ]);
    expect(doneAt(own, "m2")).toEqual(expect.any(String));
    expect(doneAt(project_, theirs.id)).toBeNull();
    // m1 is in both folders: refused, neither done.
    await expect(reply({ ...p.opts, env, id: earlier.id, text: "which?" })).rejects.toThrow(/both/);
    expect(doneAt(project_, theirs.id)).toBeNull();
    expect(doneAt(own, earlier.id)).toBeNull();
  });

  it(
    "over the hub, carries the sender's session as from.session, so the backlog's reply lands in its folder",
    async () => {
      // The hub's database is made on the server while the project's store is written.
      const hubDir = testTempDir("message-reply-hub-");
      const made = freshHub(join(hubDir, "hub"));
      const p = project();
      const fresh = await made;
      const onHub = { RISA_HUB_URL: fresh.url };
      // The pickup on its own connection, closed before the next CLI run (a PGlite hub is one process's).
      const take = async () => {
        const db = await connect(fresh.url);
        try {
          await pickup({
            main: p.main,
            project: "sample",
            env: { ...p.env, ...onHub },
            hub: (op, args) => /** @type {any} */ (OPS)[op](db, args),
            stateDir: join(p.dir, "state"),
            out: () => {},
            liveSessions: () => new Set(["prd-sample"]),
          });
        } finally {
          await db.end();
        }
      };
      try {
        const sent = p.cli(["sample", "take the fictional fix", "--to", "backlog"], onHub);
        expect(sent.stdout).toMatch(/over the hub/);
        expect(sent.status).toBe(0);
        await take();
        const [m] = listMessages(backlogMailbox(p.main));
        expect(m).toMatchObject({ text: "take the fictional fix", from: { session: "prd-sample" } });

        const r = p.cli(["--reply", m.id, "taken"], { ...onHub, RISA_SESSION_NAME: "backlog" });
        expect(r.stdout).toMatch(/over the hub/);
        expect(r.status).toBe(0);
        expect(doneAt(backlogMailbox(p.main), m.id)).toEqual(expect.any(String));
        await take();
        expect(listMessages(p.box)).toMatchObject([
          { session: "prd-sample", inReplyTo: m.storeId, text: "taken", from: { session: "backlog" } },
        ]);
      } finally {
        await fresh.drop();
      }
    },
    scaledWait(60_000),
  );

  it("refuses an id in both of the backlog session's folders, marking neither done", async () => {
    const p = project(false);
    const env = { ...p.env, RISA_SESSION_NAME: "backlog" };
    const mail = { from: { project: "other", machine: "beta", session: "coordinator" }, to: "sample" };
    const a = createMessage(ownMailbox(p.main, env), { ...mail, text: "the project's" });
    const b = createMessage(backlogMailbox(p.main), { ...mail, text: "the backlog's own" });
    expect(a.id).toBe(b.id);
    await expect(reply({ ...p.opts, env, id: a.id, text: "which?" })).rejects.toThrow(
      /the project's.*the backlog's own/,
    );
    expect(doneAt(ownMailbox(p.main, env), a.id)).toBeNull();
    expect(doneAt(backlogMailbox(p.main), b.id)).toBeNull();
  });

  it("with --box answers the named folder's message, linked, and marks only it done", () => {
    const p = project();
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
    // The CLI run: the fixture's hub URL is dead, so the reply queues in the outbox.
    const r = p.cli(["--reply", b.id, "--box", "own", "yes"], { RISA_SESSION_NAME: "backlog" });
    expect(r.stderr).toMatch(/wait in its outbox until it's back\n$/);
    expect(r.status).toBe(0);
    expect(entries({ dir: outboxDir(env) })).toMatchObject([
      { to: "sample", session: "prd-two", inReplyTo: b.id, text: "yes" },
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

  it("gives the hub's rows by state and the outbox's own entries as queued", async () => {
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
    const { rows, hubDown } = await sentList({ ...p.opts, session: "prd-sample" });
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

  it("with the hub down lists the outbox and says so", async () => {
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
    const { rows, hubDown } = await sentList(p.opts);
    expect(hubDown).toBe(true);
    expect(rows.map((r) => [r.id, r.state])).toEqual([["o1", "queued"]]);
    expect(entries({ dir: p.outbox })).toHaveLength(1);
  });
});
