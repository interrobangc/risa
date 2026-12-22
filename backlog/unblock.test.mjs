// The unblock pass (backlog-blocked slice 2): waitState over made-up items and digests,
// then `backlog unblock` through the CLI on a throwaway repo whose config names a temp
// bare repo as its inbox store, holding a fixture digest for another project (RC). The
// store's clones, the mailbox and the machine name are the test's; nothing reads ~/.risa.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../loops/store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { DIGEST_V } from "../loops/fleet/fleet-digest.ts";
import { entries, outboxDir } from "../loops/asks/outbox.ts";
import { answerAsk, createAsk } from "../loops/asks/asks.ts";
import { createMessage, markDone } from "../loops/asks/messages.ts";
import { removeTemp, runGroup, tempDir } from "../loops/test-support/test-temp.mjs";
import * as fmt from "./items.ts";
import { pick } from "../loops/dispatch/dispatch-pick.ts";
import { crossProject, messagesById, unblockPlan, waitState } from "./unblock.ts";
import { FORM } from "./test-form.mjs";

/** A fixture digest for project RC: open rows LIST, COUNTS, highest id MAX. */
const digest = ({ list = [], counts = null, max = 20, cut = [], prefix = "RC" } = {}) => {
  /** @type {Record<string, number>} */
  const c = counts ?? {};
  if (!counts) for (const r of list) c[r.status] = (c[r.status] ?? 0) + 1;
  return { v: DIGEST_V, project: "rc", items: { prefix, max, counts: c, list }, cut };
};

const OPEN = [
  { id: "RC-11", status: "landed", title: "The console's queue" },
  { id: "RC-12", status: "in-progress", title: "The console's pager" },
];

describe("waitState", () => {
  const own = [
    { id: "B-1", status: "landed" },
    { id: "B-2", status: "live" },
    { id: "B-3", status: "dropped" },
    { id: "B-4", status: "triaged" },
    { id: "B-5", status: "staging" },
  ];
  const ctx = { own, digests: { rc: digest({ list: OPEN }) }, prefix: "B-" };

  it("an own item: landed, staging and live are met, dropped is dropped, triaged is open", () => {
    expect(waitState("B-1", ctx)).toEqual({ state: "met", seen: "landed" });
    expect(waitState("B-2", ctx)).toEqual({ state: "met", seen: "live" });
    expect(waitState("B-5", ctx)).toEqual({ state: "met", seen: "staging" });
    expect(waitState("B-3", ctx)).toEqual({ state: "dropped", seen: "dropped" });
    expect(waitState("B-4", ctx)).toEqual({ state: "open", seen: "triaged" });
  });

  it("an own item archived as landed is met (own holds the archive), a missing one unknown", () => {
    const archived = { ...ctx, own: [...own, { id: "B-9", status: "landed" }] };
    expect(waitState("B-9", archived)).toEqual({ state: "met", seen: "landed" });
    expect(waitState("B-99", ctx)).toEqual({ state: "unknown", seen: null });
  });

  it("another project's open row: landed is met, in-progress open", () => {
    expect(waitState("RC-11", ctx)).toEqual({ state: "met", seen: "landed" });
    expect(waitState("RC-12", ctx)).toEqual({ state: "open", seen: "in-progress" });
  });

  it("absent from a full list at or below max is met as finished, and its note says finished", () => {
    expect(waitState("RC-7", ctx)).toEqual({ state: "met", seen: "finished" });
    expect(waitState("RC-20", ctx)).toEqual({ state: "met", seen: "finished" });
    const [r] = unblockPlan([{ id: "B-4", status: "blocked", waits: "RC-7" }], ctx).items;
    expect(r.note).toBe("unblocked: RC-7 finished in its project");
    expect(r.note).not.toMatch(/landed/);
  });

  it("above max, an emptied or shortened list, or no digest for the prefix is unknown", () => {
    const unknown = { state: "unknown", seen: null };
    expect(waitState("RC-21", ctx)).toEqual(unknown);
    const emptied = digest({ list: [], counts: { landed: 1, "in-progress": 1 }, cut: ["items"] });
    expect(waitState("RC-7", { ...ctx, digests: { rc: emptied } })).toEqual(unknown);
    const short = digest({ list: OPEN.slice(0, 1), counts: { landed: 1, "in-progress": 1 } });
    expect(waitState("RC-7", { ...ctx, digests: { rc: short } })).toEqual(unknown);
    expect(waitState("XY-3", ctx)).toEqual(unknown);
    expect(waitState("RC-7", { ...ctx, digests: {} })).toEqual(unknown);
    expect(waitState("RC-7", { ...ctx, digests: null })).toEqual(unknown);
  });

  it("a digest without prefix or max is unknown", () => {
    const noMax = digest({ list: OPEN });
    delete (/** @type {any} */ (noMax.items).max);
    expect(waitState("RC-11", { ...ctx, digests: { rc: noMax } })).toEqual({ state: "unknown", seen: null });
    const noPrefix = digest({ list: OPEN });
    delete (/** @type {any} */ (noPrefix.items).prefix);
    expect(waitState("RC-11", { ...ctx, digests: { rc: noPrefix } })).toEqual({
      state: "unknown",
      seen: null,
    });
  });

  it("a digest with only its titles cut still resolves, and a prefix with its dash matches", () => {
    const cut = digest({ list: OPEN.map(({ title: _t, ...r }) => r), cut: ["items"], prefix: "RC-" });
    expect(waitState("RC-11", { ...ctx, digests: { rc: cut } })).toEqual({ state: "met", seen: "landed" });
    expect(waitState("RC-7", { ...ctx, digests: { rc: cut } })).toEqual({ state: "met", seen: "finished" });
  });

  it("unblockPlan flips the met and dropped blocked items, each with its note", () => {
    const items = [
      { id: "B-6", status: "blocked", waits: "B-1" },
      { id: "B-7", status: "blocked", waits: "B-3" },
      { id: "B-8", status: "blocked", waits: "RC-12" },
      { id: "B-4", status: "triaged" },
    ];
    const plan = unblockPlan(items, ctx);
    expect(plan.items.map((r) => [r.id, r.state])).toEqual([
      ["B-6", "met"],
      ["B-7", "dropped"],
      ["B-8", "open"],
    ]);
    expect(plan.flips.map((f) => [f.id, f.note])).toEqual([
      ["B-6", "unblocked: B-1 landed"],
      ["B-7", "unblocked: B-3 was dropped"],
    ]);
  });

  it("a wait on an ask or a message is no other project's; one neither reader knows stays unknown", () => {
    expect(crossProject("m1188", "B")).toBe(false);
    expect(crossProject("a216", "B-")).toBe(false);
    const items = [
      { id: "B-6", status: "blocked", waits: "m1188" },
      { id: "B-7", status: "blocked", waits: "a216" },
    ];
    for (const c of [ctx, { ...ctx, asks: { a1: { answeredAt: "2026-11-28T09:00:00Z" } }, messages: {} }]) {
      const plan = unblockPlan(items, c);
      expect(plan.items.map((r) => [r.id, r.state])).toEqual([
        ["B-6", "unknown"],
        ["B-7", "unknown"],
      ]);
      expect(plan.flips).toEqual([]);
    }
  });

  it("an answered, defaulted or settled ask is met; a dismissed or archived unanswered one dropped; else open", () => {
    const asks = {
      a1: { kind: "question", answeredAt: "2026-11-28T09:00:00Z", answer: "Yes" },
      a2: { kind: "question", answeredAt: "2026-11-28T09:00:00Z", defaulted: true },
      a3: { kind: "question", answeredAt: "2026-11-28T09:00:00Z", settled: true },
      a4: { kind: "question", doneAt: "2026-11-28T09:00:00Z" },
      a5: { kind: "question", archived: true },
      a6: { kind: "question" },
    };
    const c = { ...ctx, asks };
    expect(waitState("a1", c)).toEqual({ state: "met", seen: "answered" });
    expect(waitState("A2", c)).toEqual({ state: "met", seen: "defaulted" });
    expect(waitState("a3", c)).toEqual({ state: "met", seen: "decided" });
    expect(waitState("a4", c)).toEqual({ state: "dropped", seen: "dismissed" });
    expect(waitState("a5", c)).toEqual({ state: "dropped", seen: "archived" });
    expect(waitState("a6", c)).toEqual({ state: "open", seen: "open" });
    expect(waitState("a7", c)).toEqual({ state: "unknown", seen: null });
  });

  it("a done message is met, an undone one open, an unknown one unknown", () => {
    const messages = { m3: { id: "m3", doneAt: "2026-11-28T09:00:00Z" }, m4: { id: "m4", doneAt: null } };
    const c = { ...ctx, messages };
    expect(waitState("m3", c)).toEqual({ state: "met", seen: "done" });
    expect(waitState("m4", c)).toEqual({ state: "open", seen: "open" });
    expect(waitState("m5", c)).toEqual({ state: "unknown", seen: null });
  });

  it("an m<n> both mailboxes list is unknown; one listed by one mailbox reads its state (RISA-4462)", () => {
    const backlogBox = [
      { id: "m1", doneAt: "2026-11-28T09:00:00Z" },
      { id: "m2", doneAt: "2026-11-28T09:00:00Z" },
    ];
    const ownBox = [
      { id: "m1", doneAt: null },
      { id: "m3", doneAt: null },
    ];
    for (const boxes of [
      [backlogBox, ownBox],
      [ownBox, backlogBox],
    ]) {
      const c = { ...ctx, messages: messagesById(boxes, ["m1", "m2", "m3"]) };
      expect(waitState("m1", c)).toEqual({ state: "unknown", seen: null });
      expect(waitState("m2", c)).toEqual({ state: "met", seen: "done" });
      expect(waitState("m3", c)).toEqual({ state: "open", seen: "open" });
    }
    expect(Object.keys(messagesById([backlogBox, ownBox], ["m2"]))).toEqual(["m2"]);
  });

  it("unblockPlan lifts the items waiting on an answered ask and a done message, and only those", () => {
    const c = {
      ...ctx,
      asks: { a1: { answeredAt: "2026-11-28T09:00:00Z" }, a2: {} },
      messages: { m3: { doneAt: "2026-11-28T09:00:00Z" }, m4: { doneAt: null } },
    };
    const items = [
      { id: "B-6", status: "blocked", waits: "a1" },
      { id: "B-7", status: "blocked", waits: "m3" },
      { id: "B-8", status: "blocked", waits: "a2" },
      { id: "B-9", status: "blocked", waits: "m4" },
    ];
    const plan = unblockPlan(items, c);
    expect(plan.items.map((r) => [r.id, r.state, r.flip])).toEqual([
      ["B-6", "met", true],
      ["B-7", "met", true],
      ["B-8", "open", false],
      ["B-9", "open", false],
    ]);
    expect(plan.flips.map((f) => f.id)).toEqual(["B-6", "B-7"]);
    expect(plan.flips.every((f) => typeof f.note === "string")).toBe(true);
  });

  const answeredAt = "2026-11-28T09:00:00Z";
  it.each([
    ["dismissed", { doneAt: answeredAt }, "inbox"],
    ["archived unanswered", { archived: true }, "inbox"],
    ["parked", { answeredAt, answer: "Park for a later wave and design it then" }, "inbox"],
    ["parked by its default", { answeredAt, defaulted: true, answer: "Not now" }, "inbox"],
    ["doubtful", { answeredAt, answer: "Build the first half, the rest later" }, "inbox"],
    ["answered", { answeredAt, answer: "Yes, build it" }, "triaged"],
    ["defaulted", { answeredAt, defaulted: true, answer: "Yes" }, "triaged"],
    ["decided", { answeredAt, settled: true, answer: "Yes" }, "triaged"],
  ])("an ask %s sends its item to the right state (RISA-4570)", (_what, ask, to) => {
    const items = [{ id: "B-6", status: "blocked", waits: "a1", prd: "alpha" }];
    const [flip] = unblockPlan(items, { ...ctx, asks: { a1: ask } }).flips;
    expect(flip.to).toBe(to);
    if (to === "inbox" && ask.answer) expect(flip.note).toContain(ask.answer);
  });

  it("a landed item and a done message send theirs to triaged", () => {
    const items = [
      { id: "B-6", status: "blocked", waits: "B-1" },
      { id: "B-7", status: "blocked", waits: "m3" },
    ];
    const c = { ...ctx, messages: { m3: { doneAt: answeredAt } } };
    expect(unblockPlan(items, c).flips.map((f) => f.to)).toEqual(["triaged", "triaged"]);
  });
});

const BACKLOG = `# Backlog

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`alpha\` | — | — | — | the alpha topic |
| \`beta\` | standing | — | — | the beta fixes |

## Items

${[
  ["B-1", "Done own work", "dropped"],
  ["B-2", "Waits on a dropped item", "triaged"],
  ["B-3", "Waits on RC's landed item", "triaged"],
  ["B-4", "Waits on RC's finished item", "triaged"],
  ["B-5", "Waits on RC's open item", "triaged"],
  ["B-6", "Waits on own open item", "triaged"],
  ["B-7", "Waits on an answered ask", "triaged"],
  ["B-8", "Waits on a done message", "triaged"],
  ["B-9", "Waits on an open ask", "triaged"],
  ["B-10", "A fix the user may park", "triaged", "beta"],
]
  .map(
    ([id, title, status, prd = "alpha"]) =>
      `### ${id} · bug · ${title}\n\n- status: ${status}\n- prd: ${prd}\n- owner:\n- commit:\n`,
  )
  .join("\n")}`;

describe("backlog unblock", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {string} */ let box;
  /** @type {Record<string, string>} */ let env;

  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, extra = {}) =>
    runGroup(cmd, args, { cwd: main, encoding: "utf8", env: { ...env, ...extra } });
  const git = (/** @type {string[]} */ ...a) => {
    const r = run("git", a);
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return String(r.stdout).trim();
  };
  const CLI = new URL("../loops/commands/backlog-front.ts", import.meta.url).pathname;
  const cli = (/** @type {string[]} */ ...a) => run("node", [CLI, ...a]);
  const ok = (/** @type {string[]} */ ...a) => {
    const r = cli(...a);
    if (r.status !== 0) throw new Error(`backlog ${a.join(" ")}: ${r.stderr}`);
    return r;
  };
  const item = (/** @type {string} */ id) =>
    fmt.parse(FORM, readFileSync(join(main, "plans/backlog.md"), "utf8")).items.find((i) => i.id === id);
  const commits = () => Number(git("rev-list", "--count", "HEAD"));
  /** The config with its inbox store at REPO. */
  const configWith = (/** @type {string} */ repo, /** @type {string} */ name) => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    config.inbox = { repo };
    const path = join(root, name);
    writeFileSync(path, JSON.stringify(config, null, 2));
    return path;
  };

  beforeAll(() => {
    root = realpathSync(tempDir("unblock-test-"));
    main = join(root, "repo");
    box = join(root, "box");
    const remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
    env = {
      ...process.env,
      BACKLOG_BY: "",
      GIT_AUTHOR_NAME: "Test",
      GIT_COMMITTER_NAME: "Test",
      RISA_CONFIG: configWith(remote, "risa.json"),
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MESSAGES_DIR: box,
      RISA_ASKS_DIR: join(root, "asks"),
      RISA_MACHINE_NAME: "mac-a",
      // A temp HOME for the outbox; nothing listens on port 1, so a send queues there.
      HOME: join(root, "home"),
      RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
      RISA_MACHINE_KEY: join(root, "mac-a.key"),
      RISA_MACHINE_CONFIG: machine,
    };
    const store = storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "writer-clones") } });
    const rc = digest({ list: OPEN, max: 20 });
    store.write("rc.status.json", () => `${JSON.stringify(rc)}\n`, "digest: rc");
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/backlog.md"), BACKLOG);
    // A backlog session record: the project's own messages go to its own mailbox here.
    mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
    writeFileSync(
      join(main, ".loops", ".sessions", "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
    );
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    ok("set", "B-2", "waits=B-1");
    ok("set", "B-3", "waits=RC-11");
    ok("set", "B-4", "waits=RC-7");
    ok("set", "B-5", "waits=RC-12");
    ok("set", "B-6", "waits=B-5");
    // An answered ask, an open one and a done message, in the test's own folders.
    const asksDir = join(root, "asks");
    const question = { kind: "question", topic: "alpha", text: "Ship the pager?", options: ["Yes", "No"] };
    const answered = createAsk(asksDir, question);
    answerAsk(asksDir, answered.id, "1");
    const open = createAsk(asksDir, question);
    const from = { project: "fixture", machine: "mac-a", session: "coordinator" };
    const told = createMessage(box, { from, to: "fixture", text: "the pager is in" });
    markDone(box, told.id);
    ok("set", "B-7", `waits=${answered.id}`);
    ok("set", "B-8", `waits=${told.id}`);
    ok("set", "B-9", `waits=${open.id}`);
    git("commit", "-q", "--allow-empty", "-m", "hand commit");
  });
  afterAll(() => removeTemp(root));

  it("--dry-run writes nothing and --json lists the items and their states", () => {
    const before = commits();
    const r = ok("unblock", "--dry-run", "--json");
    const out = JSON.parse(r.stdout);
    expect(out.dryRun).toBe(true);
    expect(out.items.map((/** @type {any} */ i) => [i.id, i.waits, i.state, i.seen, i.flipped])).toEqual([
      ["B-2", "B-1", "dropped", "dropped", false],
      ["B-3", "RC-11", "met", "landed", false],
      ["B-4", "RC-7", "met", "finished", false],
      ["B-5", "RC-12", "open", "in-progress", false],
      ["B-6", "B-5", "open", "blocked", false],
      ["B-7", "a1", "met", "answered", false],
      ["B-8", "m1", "met", "done", false],
      ["B-9", "a2", "open", "open", false],
    ]);
    expect(commits()).toBe(before);
    expect(item("B-2")?.status).toBe("blocked");
  });

  it("an unreachable store leaves the cross-project items blocked, with one warning", () => {
    const before = commits();
    const r = run("node", [CLI, "unblock"], {
      RISA_CONFIG: configWith(join(root, "no-such-store.git"), "risa-gone.json"),
      RISA_INBOX_STORE: join(root, "gone-clones"),
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr.trim().split("\n")).toEqual([
      expect.stringMatching(/^backlog: unblock: no fleet digest names RC \(.*\): their waits stay unknown$/),
    ]);
    const lines = r.stdout.trim().split("\n");
    expect(lines[0]).toBe("B-2 unblocked: B-1 was dropped");
    // The ask's and the message's waits read their own folders, not the store.
    expect(lines.slice(1).map((l) => l.split(" ")[0])).toEqual(["B-7", "B-8"]);
    for (const id of ["B-7", "B-8"]) expect(item(id)).toMatchObject({ status: "triaged" });
    expect(item("B-9")).toMatchObject({ status: "blocked", waits: "a2" });
    expect(item("B-2")).toMatchObject({ status: "triaged" });
    expect(item("B-2")?.waits).toBeUndefined();
    expect(item("B-2")?.notes).toMatch(/: unblocked: B-1 was dropped$/);
    for (const id of ["B-3", "B-4", "B-5"]) expect(item(id)?.status).toBe("blocked");
    expect(commits()).toBe(before + 1);
    git("commit", "-q", "--allow-empty", "-m", "hand commit");
  });

  it("flips the met items to triaged in one commit, clears waits, notes them, and --tell tells once", () => {
    const before = commits();
    const r = ok("unblock", "--tell");
    // The hub is dead: the one tell queues in the outbox, said once on stderr.
    expect(r.stderr).toMatch(/^fleet: the hub can't serve the messages .*\n$/);
    expect(r.stdout.trim().split("\n")).toEqual([
      "B-3 unblocked: RC-11 landed",
      "B-4 unblocked: RC-7 finished in its project",
      expect.stringMatching(/^queued to fixture in this machine's outbox: /),
    ]);
    expect(commits()).toBe(before + 1);
    expect(git("log", "-1", "--format=%s")).toBe("chore(backlog): unblock B-3, B-4");
    expect(item("B-3")).toMatchObject({ status: "triaged", prd: "alpha" });
    expect(item("B-3")?.waits).toBeUndefined();
    expect(item("B-3")?.notes).toMatch(/: unblocked: RC-11 landed$/);
    expect(item("B-4")?.notes).toMatch(/: unblocked: RC-7 finished in its project$/);
    expect(item("B-5")).toMatchObject({ status: "blocked", waits: "RC-12" });
    expect(item("B-6")).toMatchObject({ status: "blocked", waits: "B-5" });
    const messages = entries({ dir: outboxDir(env) });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ to: "fixture", from: { project: "fixture", session: "backlog" } });
    expect(messages[0].text).toContain("B-3 (RC-11 landed)");
    expect(messages[0].text).toContain("B-4 (RC-7 finished in its project)");
    git("commit", "-q", "--allow-empty", "-m", "hand commit");
  });

  it("nothing to flip makes no commit and tells nobody", () => {
    const before = commits();
    const r = ok("unblock", "--tell");
    expect(r.stdout.trim()).toBe("nothing to unblock (3 still blocked)");
    expect(commits()).toBe(before);
    expect(entries({ dir: outboxDir(env) })).toHaveLength(1);
  });

  it("an item whose ask parked it starts no standing topic; one answered yes does (RISA-4570)", () => {
    const asksDir = join(root, "asks");
    /** What the dispatcher would do about beta once B-10's ask is answered ANSWER. */
    const afterAnswer = (/** @type {string} */ answer) => {
      const ask = createAsk(asksDir, { kind: "question", topic: "beta", text: "Fix it now?" });
      answerAsk(asksDir, ask.id, answer);
      ok("set", "B-10", "prd=beta", `waits=${ask.id}`);
      ok("unblock");
      const rows = JSON.parse(ok("prd", "list", "--json").stdout).filter(
        (/** @type {any} */ r) => r.topic === "beta",
      );
      expect(rows).toHaveLength(1);
      return pick({
        now: Date.parse("2026-11-28T10:00:00Z"),
        rows,
        caps: { prds: 4, planners: 1, fixesMin: 1 },
      });
    };
    expect(afterAnswer("Yes, build it")).toMatchObject({ action: "start", topic: "beta" });
    expect(item("B-10")).toMatchObject({ status: "triaged", prd: "beta" });
    expect(afterAnswer("Park for a later wave and design it then").action).toBe("none");
    expect(item("B-10")).toMatchObject({ status: "inbox", prd: "" });
    expect(item("B-10")?.waits).toBeUndefined();
  });
});
