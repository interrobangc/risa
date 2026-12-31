// The states the unblock pass judges by, and `risa backlog unblock` through its front with asks,
// messages and another project's digest that are real: on a throwaway repo whose config names a temp
// bare repo as its inbox store, and a hub holding a fixture digest for another project (RC). The store's
// clones, the mailboxes and the machine name are the test's; nothing reads ~/.risa.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerAsk, createAsk, dismissAsk } from "../attention/door.ts";
import { backlogMailbox, createMessage, markDone, newStoreId } from "../messaging/messages.ts";
import { hubCall } from "../store/hub.ts";
import { DIGEST_V } from "../fleet/fleet-digest.ts";
import * as text from "../test-support/backlog-text.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub, setDigest } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { pick } from "../scheduling/pick.ts";
import { itemStates, waitStates } from "./unblock-states.ts";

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

describe("another project's items", () => {
  const states = (/** @type {string} */ waits, /** @type {any} */ d = digest({ list: OPEN })) =>
    itemStates([waits], "B-", d ? { rc: d } : {})[waits];

  it("an open row by its status: landed is met, dropped dropped, in-progress open", () => {
    expect(states("RC-11")).toMatchObject({ state: "met", seen: "landed" });
    expect(states("RC-12")).toEqual({ state: "open", seen: "in-progress" });
    const dropped = digest({ list: [{ id: "RC-13", status: "dropped" }] });
    expect(states("RC-13", dropped)).toMatchObject({ state: "dropped", seen: "dropped" });
  });

  it("absent from a full list at or below max is met as finished, and never said to have landed", () => {
    expect(states("RC-20")).toMatchObject({ state: "met", seen: "finished" });
    expect(states("RC-7").how).not.toMatch(/landed/);
  });

  it("above max, an emptied or shortened list, or no digest for the prefix has no state", () => {
    expect(states("RC-21")).toBeUndefined();
    const counts = { landed: 1, "in-progress": 1 };
    expect(states("RC-7", digest({ list: [], counts, cut: ["items"] }))).toBeUndefined();
    expect(states("RC-7", digest({ list: OPEN.slice(0, 1), counts }))).toBeUndefined();
    expect(states("XY-3")).toBeUndefined();
    expect(states("RC-7", null)).toBeUndefined();
  });

  it("this project's own id has none, whatever a digest lists", () => {
    expect(states("B-4", digest({ list: [{ id: "B-4", status: "landed" }], prefix: "B" }))).toBeUndefined();
  });

  it("a digest without prefix or max gives none", () => {
    for (const field of ["max", "prefix"]) {
      const d = digest({ list: OPEN });
      delete (/** @type {any} */ (d.items)[field]);
      expect(states("RC-11", d)).toBeUndefined();
    }
  });

  it("a digest with only its titles cut still resolves, and a prefix with its dash matches", () => {
    const cut = digest({ list: OPEN.map(({ title: _t, ...r }) => r), cut: ["items"], prefix: "RC-" });
    expect(states("RC-11", cut)).toMatchObject({ state: "met", seen: "landed" });
    expect(states("RC-7", cut)).toMatchObject({ state: "met", seen: "finished" });
  });
});

describe("another project's items its digest can't tell of (RISA-5754)", () => {
  const cut = digest({ counts: { landed: 40 }, cut: ["items"], max: 50 });
  const states = (/** @type {any} */ statusesOf, waits = ["RC-7", "RC-9"], d = cut) =>
    waitStates("/nowhere", {
      ...{ waits, prefix: "B-", statusesOf, releasesOf: () => [] },
      fleetOf: () => ({ store: "store", projects: { rc: d } }),
    });

  it("are asked of the hub, by the project's name and their numbers alone", () => {
    /** @type {any[]} */ const asked = [];
    const r = states((/** @type {any[]} */ ...a) => {
      asked.push(a);
      return new Map([
        [7, { status: "live", commit: "c0ffee1" }],
        [9, { status: "in-progress", commit: null }],
      ]);
    });
    expect(asked).toEqual([["rc", [7, 9]]]);
    expect(r.states).toMatchObject({ "RC-7": { state: "met", seen: "live" }, "RC-9": { state: "open" } });
    expect(r.warnings).toEqual([]);
  });

  it("stay unknown, with a line that names them, when the hub can't say", () => {
    const down = () => {
      throw new Error("the hub is down");
    };
    for (const [ask, why] of /** @type {[any, string][]} */ ([
      [() => null, "isn't on this machine's hub"],
      [() => new Map(), "has none of that number"],
      [down, "the hub is down"],
    ])) {
      const r = states(ask, ["RC-7"]);
      expect(r.states).toEqual({});
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toMatch(/^RC-7 of rc /);
      expect(r.warnings[0]).toContain(why);
    }
  });

  it("stay unknown, named, where two projects share the prefix or no digest can be read", () => {
    const never = () => {
      throw new Error("the hub was asked");
    };
    const ask = (/** @type {any} */ fleetOf) =>
      waitStates("/nowhere", { waits: ["RC-7"], prefix: "B-", statusesOf: never, fleetOf });
    const full = digest({ list: OPEN });
    const two = ask(() => ({ store: "store", projects: { rc: full, rack: full } }));
    expect(two.states).toEqual({});
    expect(two.warnings).toEqual([expect.stringMatching(/RC-7.*rc and rack/)]);
    const none = ask(() => {
      throw new Error("the hub is down");
    });
    expect(none.warnings).toEqual([expect.stringMatching(/the hub is down.*RC-7 stays unknown/)]);
  });

  it("are each named where no digest names their prefix (RISA-5932)", () => {
    const fleetOf = () => ({ store: "store", projects: {} });
    const r = waitStates("/nowhere", {
      waits: ["RC-7", "RC-9"],
      prefix: "B-",
      statusesOf: () => null,
      fleetOf,
    });
    expect(r.states).toEqual({});
    expect(r.warnings).toEqual([expect.stringMatching(/names RC .*RC-7, RC-9 stay unknown/)]);
  });

  it("an ask that can't be read, one or two, is named, and stays unknown (RISA-5956)", () => {
    const asks = join(realpathSync(testTempDir("unread-asks-")), "asks");
    mkdirSync(asks);
    for (const id of ["a7", "a8"]) writeFileSync(join(asks, `${id}.json`), "{");
    const ask = (/** @type {string[]} */ ...waits) =>
      waitStates(
        "/nowhere",
        { waits, prefix: "B-", fleetOf: () => ({ store: null, projects: {} }) },
        { ...process.env, RISA_ASKS_DIR: asks, RISA_HUB_URL: "" },
      ).warnings;
    expect(ask("a7")).toEqual([expect.stringMatching(/^can't read ask a7 .*: a7 stays unknown$/)]);
    expect(ask("a7", "a8")).toEqual([expect.stringMatching(/ask a8 .*: a7, a8 stay unknown$/)]);
  });

  it("are asked only when the digest can't tell", () => {
    const never = () => {
      throw new Error("the hub was asked");
    };
    const r = states(never, ["RC-11", "RC-7"], digest({ list: OPEN }));
    expect(r.warnings).toEqual([]);
    expect(Object.keys(r.states)).toEqual(["RC-11", "RC-7"]);
  });
});

describe("another project's landed item, by that project's releases (RISA-6212)", () => {
  const release = (/** @type {string} */ version, items = ["RC-9"], project = "rc") => ({
    ...{ project, version, items },
    commit: "c0ffee1",
  });
  /** @param {any[] | (() => any[])} releases */
  const states = (releases, /** @type {[number, any][] | null} */ rows = [], waits = ["RC-11", "RC-7"]) =>
    waitStates("/nowhere", {
      ...{ waits, prefix: "B-", statusesOf: () => rows && new Map(rows) },
      fleetOf: () => ({ store: "store", projects: { rc: digest({ list: OPEN }) } }),
      releasesOf: typeof releases === "function" ? releases : () => releases,
    });
  const landed = { status: "landed", commit: "c0ffee1" };

  it("is met once one carries it, by the first that does, and open till then", () => {
    const rows = /** @type {[number, any][]} */ ([
      [11, landed],
      [7, { ...landed, status: "live" }],
    ]);
    const before = states([release("0.2.0"), release("0.3.0", ["RC-11", "RC-7"], "rack")], rows);
    expect(before.states).toMatchObject({ "RC-11": { state: "open" }, "RC-7": { state: "open" } });
    expect(before.warnings).toEqual([]);
    const after = states([release("0.10.0", ["RC-11"]), release("0.9.0", ["RC-11"])], rows);
    expect(after.states["RC-11"]).toMatchObject({ state: "met", how: "is in rc v0.9.0" });
  });

  it("is met by landing in a project that has shipped no release", () => {
    const { states: got } = states([release("0.2.0", ["RC-3"], "rack")]);
    expect(got).toMatchObject({ "RC-11": { state: "met", how: "landed" }, "RC-7": { state: "met" } });
  });

  it("never waits for one that no release will carry: dropped, or done by hand", () => {
    const of = (/** @type {any} */ row) => states([release("0.2.0")], [[7, row]], ["RC-7"]).states["RC-7"];
    expect(of({ status: "dropped", commit: null })).toMatchObject({ state: "dropped" });
    expect(of({ status: "live", commit: null })).toMatchObject({ state: "met" });
  });

  it("stays unknown, named, when the releases can't be read, or nobody can say how it finished", () => {
    const down = states(() => {
      throw new Error("the hub is down");
    });
    expect(down.states).toEqual({});
    expect(down.warnings).toEqual([expect.stringMatching(/the hub is down.*RC-11, RC-7 stay unknown/)]);
    const gone = states([release("0.2.0")], null);
    expect(gone.states).toEqual({ "RC-11": expect.objectContaining({ state: "open" }) });
    expect(gone.warnings).toEqual([expect.stringMatching(/RC-7 stays unknown/)]);
  });
});

it("a sent message the hub doesn't hold, or can't be asked of, stays unknown, named (RISA-2891)", () => {
  const id = "mac-a-1798000000000-pantry";
  const ask = (/** @type {any} */ sentOf) =>
    waitStates("/nowhere", {
      ...{ waits: [id], prefix: "B-", sentOf },
      fleetOf: () => {
        throw new Error("the fleet was asked");
      },
    });
  const down = () => {
    throw new Error("the hub is down");
  };
  for (const [sentOf, why] of /** @type {[any, string][]} */ ([
    [() => ({}), "holds no such message"],
    [down, "the hub is down"],
  ])) {
    const r = ask(sentOf);
    expect(r.states).toEqual({});
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain(why);
    expect(r.warnings[0]).toContain(`${id} stays unknown`);
  }
  const dropped = ask(() => ({ [id]: { state: "dropped", dropReason: "nobody by that name" } }));
  expect(dropped.states[id]).toMatchObject({ state: "dropped" });
  expect(dropped.states[id].how).toContain("nobody by that name");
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

describe("backlog unblock, on real asks and messages", () => {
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
  const CLI = new URL("../commands/backlog-front.ts", import.meta.url).pathname;
  const cli = (/** @type {string[]} */ ...a) => run("node", [CLI, ...a]);
  const ok = (/** @type {string[]} */ ...a) => {
    const r = cli(...a);
    if (r.status !== 0) throw new Error(`backlog ${a.join(" ")}: ${r.stderr}`);
    return r;
  };
  const item = (/** @type {string} */ id) =>
    text.parse(readFileSync(join(main, "plans/backlog.md"), "utf8")).items.find((i) => i.id === id);
  /** The project's messages waiting on the hub. */
  const told = () => hubCall("messages.untaken", { project: "fixture" }, { env }).records;
  const commits = () => Number(git("rev-list", "--count", "HEAD"));
  /** The config with its inbox store at REPO. */
  const configWith = (/** @type {string} */ repo, /** @type {string} */ name) => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    config.inbox = { repo };
    const path = join(root, name);
    writeFileSync(path, JSON.stringify(config, null, 2));
    return path;
  };

  let dropHub = async () => {};
  beforeAll(async () => {
    root = realpathSync(tempDir("unblock-test-"));
    const hub = await freshHub(join(root, "hub"));
    dropHub = hub.drop;
    main = join(root, "repo");
    box = join(root, "box");
    const remote = join(root, "store.git");
    runGroup("git", ["init", "-q", "--bare", remote]);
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
      HOME: join(root, "home"),
      RISA_HUB_URL: hub.url,
      RISA_MACHINE_KEY: join(root, "mac-a.key"),
      RISA_MACHINE_CONFIG: machine,
    };
    await setDigest(hub.url, digest({ list: OPEN, max: 20 }));
    runGroup("git", ["init", "-q", "-b", "dev", main]);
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
  afterAll(async () => {
    await dropHub();
    removeTemp(root);
  });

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

  it("a hub that doesn't answer leaves the cross-project items blocked, with one warning", () => {
    const before = commits();
    const r = run("node", [CLI, "unblock"], {
      // A HOME of its own: the hub is noted as down there.
      HOME: join(root, "home-gone"),
      RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr.trim().split("\n")).toEqual([
      expect.stringMatching(
        /^backlog: unblock: the fleet's digests can't be read \(.*\): RC-11, RC-7, RC-12 stay unknown$/,
      ),
    ]);
    const lines = r.stdout.trim().split("\n");
    expect(lines[0]).toBe("B-2 unblocked: B-1 was dropped");
    // The ask's and the message's waits read their own folders, not the hub.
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
    expect(r.stderr).toBe("");
    expect(r.stdout.trim().split("\n")).toEqual([
      "B-3 unblocked: RC-11 landed",
      "B-4 unblocked: RC-7 finished in its project",
      expect.stringMatching(/^sent to fixture over the hub/),
    ]);
    expect(commits()).toBe(before + 1);
    expect(git("log", "-1", "--format=%s")).toBe("chore(backlog): unblock B-3, B-4");
    expect(item("B-3")).toMatchObject({ status: "triaged", prd: "alpha" });
    expect(item("B-3")?.waits).toBeUndefined();
    expect(item("B-3")?.notes).toMatch(/: unblocked: RC-11 landed$/);
    expect(item("B-4")?.notes).toMatch(/: unblocked: RC-7 finished in its project$/);
    expect(item("B-5")).toMatchObject({ status: "blocked", waits: "RC-12" });
    expect(item("B-6")).toMatchObject({ status: "blocked", waits: "B-5" });
    const messages = told();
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
    expect(told()).toHaveLength(1);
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

  it("a dismissed ask sends its item to the inbox, and a message both mailboxes number holds its own", () => {
    const asksDir = join(root, "asks");
    const ask = createAsk(asksDir, { kind: "question", topic: "beta", text: "Paint the pager?" });
    dismissAsk(asksDir, ask.id);
    ok("set", "B-10", "prd=beta", `waits=${ask.id}`);
    // B-8's wait again, on a done message whose number the backlog session's mailbox has too.
    const from = { project: "fixture", machine: "mac-a", session: "coordinator" };
    const other = createMessage(backlogMailbox(main), { from, to: "fixture", text: "another m1" });
    expect(other?.id).toBe("m1");
    ok("set", "B-8", "waits=m1");
    const { items } = JSON.parse(ok("unblock", "--json").stdout);
    const seen = (/** @type {string} */ id) => items.find((/** @type {any} */ i) => i.id === id);
    expect(seen("B-10")).toEqual({
      id: "B-10",
      waits: ask.id,
      state: "dropped",
      seen: "dismissed",
      to: "inbox",
      note: `unblocked: ${ask.id} was dismissed unanswered; back to the inbox from beta`,
      flipped: true,
    });
    expect(seen("B-8")).toMatchObject({ state: "unknown", seen: null, flipped: false });
    expect(item("B-10")).toMatchObject({ status: "inbox", prd: "" });
    expect(item("B-8")).toMatchObject({ status: "blocked", waits: "m1" });
  });

  it("an item waits on a message sent to another project until it is read there (RISA-2891)", () => {
    const entry = (/** @type {string} */ id) => ({
      ...{ id, from: { project: "fixture", machine: "mac-a", session: "backlog" }, to: "rc" },
      ...{ text: "when does the pager land?", sentAt: "2026-12-20T10:00:00.000Z" },
    });
    // As a send makes one, so that `waits=` takes what it prints.
    const id = newStoreId("mac-a");
    hubCall("messages.sync", { entries: [entry(id)] }, { env });
    ok("set", "B-10", "prd=beta", `waits=${id}`);
    ok("unblock");
    expect(item("B-10")).toMatchObject({ status: "blocked", waits: id });
    hubCall("messages.read", { ids: [id] }, { env });
    expect(ok("unblock").stdout).toContain(`B-10 unblocked: ${id} was replied to`);
    expect(item("B-10")).toMatchObject({ status: "triaged", prd: "beta" });
  });
});
