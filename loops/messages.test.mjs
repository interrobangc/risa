// Messages: the store queue's codec (pure) and the local mailbox against
// throwaway directories. Nothing reads or writes the real .loops.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MAX_QUEUED,
  MAX_TEXT,
  MessageError,
  appendQueue,
  createMessage,
  listMessages,
  mailboxDir,
  markDelivered,
  markDone,
  newStoreId,
  ownMailbox,
  parseQueue,
  removeFromQueue,
  renderQueue,
  storeFileFor,
} from "./messages.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const NOW = Date.parse("2026-11-22T12:00:00Z");
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const FILE = storeFileFor("sample");

const msg = (id, text = "the fixture api moved to v2") => ({
  id,
  from: { project: "fixture", machine: "laptop", session: "backlog" },
  to: "sample",
  text,
  sentAt: new Date(NOW).toISOString(),
});
const local = (text = "hello", extra = {}) => ({
  from: { project: "fixture", machine: "laptop", session: "backlog" },
  to: "sample",
  text,
  now: NOW,
  ...extra,
});

let root;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "messages-")));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const fresh = () => mkdtempSync(join(root, "box-"));

describe("the store queue", () => {
  it("names the store file and makes distinct store ids carrying the machine", () => {
    expect(FILE).toBe("sample.messages.json");
    const a = newStoreId("laptop", NOW);
    expect(a).toMatch(new RegExp(`^laptop-${NOW}-[a-z0-9]{6}$`));
    expect(newStoreId("laptop", NOW)).not.toBe(a);
  });

  it("round-trips, and reads null or empty as no messages", () => {
    const list = [msg("a"), msg("b", "second")];
    expect(parseQueue(renderQueue(list), FILE)).toEqual(list);
    expect(parseQueue(null, FILE)).toEqual([]);
    expect(parseQueue("", FILE)).toEqual([]);
    expect(parseQueue(renderQueue([]), FILE)).toEqual([]);
  });

  it("throws naming the file for a non-list, a list holding a non-message and bad JSON", () => {
    expect(() => parseQueue('{"id":"a"}', FILE)).toThrow(MessageError);
    expect(() => parseQueue('{"id":"a"}', FILE)).toThrow(/sample\.messages\.json/);
    expect(() => parseQueue(JSON.stringify([msg("a"), { id: "b" }]), FILE)).toThrow(
      /sample\.messages\.json: entry 2 is not a message/,
    );
    expect(() => parseQueue(JSON.stringify([msg("a"), "text"]), FILE)).toThrow(MessageError);
    expect(() => parseQueue("[", FILE)).toThrow(/sample\.messages\.json is not JSON/);
  });

  it("appends, refusing the 201st entry and a text over 2000 characters", () => {
    let text = null;
    for (let i = 0; i < MAX_QUEUED; i++) text = appendQueue(text, msg(`id${i}`), FILE);
    expect(parseQueue(text, FILE)).toHaveLength(MAX_QUEUED);
    expect(() => appendQueue(text, msg("one-more"), FILE)).toThrow(/at most 200/);
    expect(() => appendQueue(null, msg("long", "x".repeat(MAX_TEXT + 1)), FILE)).toThrow(/2000 characters/);
    expect(parseQueue(appendQueue(null, msg("ok", "x".repeat(MAX_TEXT)), FILE), FILE)[0].text).toHaveLength(
      MAX_TEXT,
    );
    expect(() => appendQueue(null, { id: "x", text: "no sender" }, FILE)).toThrow(MessageError);
  });

  it("removes only the named ids", () => {
    const text = renderQueue([msg("a"), msg("b"), msg("c")]);
    expect(parseQueue(removeFromQueue(text, ["a", "c", "zz"], FILE), FILE).map((m) => m.id)).toEqual(["b"]);
    expect(parseQueue(removeFromQueue(text, [], FILE), FILE)).toHaveLength(3);
  });
});

describe("the mailbox", () => {
  it("lives in the main checkout's .loops/.messages, and RISA_MESSAGES_DIR overrides only the own one", () => {
    expect(mailboxDir("/repo")).toBe("/repo/.loops/.messages");
    expect(ownMailbox("/repo", {})).toBe("/repo/.loops/.messages");
    expect(ownMailbox("/repo", { RISA_MESSAGES_DIR: "/tmp/box" })).toBe("/tmp/box");
  });

  it("stores a local send with storeId null and no stamps", () => {
    const dir = fresh();
    const m = createMessage(dir, local("hi"));
    expect(m).toEqual({
      id: "m1",
      storeId: null,
      from: { project: "fixture", machine: "laptop", session: "backlog" },
      to: "sample",
      text: "hi",
      sentAt: new Date(NOW).toISOString(),
      deliveredAt: null,
      doneAt: null,
    });
    expect(JSON.parse(readFileSync(join(dir, "m1.json"), "utf8"))).toEqual(m);
    expect(() => createMessage(dir, local("x".repeat(MAX_TEXT + 1)))).toThrow(MessageError);
    expect(() => createMessage(dir, local("  "))).toThrow(/needs its text/);
  });

  it("takes the next id when another create holds the one it wanted", () => {
    const dir = fresh();
    writeFileSync(join(dir, "m1.json"), JSON.stringify({ id: "m1", ...local("theirs"), now: undefined }));
    expect(createMessage(dir, local("mine")).id).toBe("m2");
  });

  it("gives creates run at once in separate processes distinct ids", async () => {
    const dir = fresh();
    const script = `import { createMessage } from ${JSON.stringify(join(HERE, "messages.mjs"))};
      for (let i = 0; i < 5; i++) createMessage(process.argv[1], { from: { project: "fixture", machine: "m" }, to: "sample", text: "t" + i });`;
    const run = () =>
      new Promise((resolve, reject) => {
        const p = spawn(process.execPath, ["--input-type=module", "-e", script, dir], { stdio: "inherit" });
        p.on("error", reject);
        p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
      });
    await Promise.all([run(), run(), run()]);
    const ids = listMessages(dir).map((m) => m.id);
    expect(ids).toHaveLength(15);
    expect(new Set(ids).size).toBe(15);
  });

  it("writes nothing and returns null for a storeId already there, done or not", () => {
    const dir = fresh();
    const first = createMessage(dir, local("from the store", { storeId: "laptop-1-abcdef" }));
    expect(first.storeId).toBe("laptop-1-abcdef");
    const before = readdirSync(dir).sort();
    expect(createMessage(dir, local("again", { storeId: "laptop-1-abcdef" }))).toBeNull();
    markDone(dir, first.id, NOW);
    expect(createMessage(dir, local("again", { storeId: "laptop-1-abcdef" }))).toBeNull();
    expect(readdirSync(dir).sort()).toEqual(before);
  });

  it("lists the undone oldest first, prunes a file done over a day ago, and never reuses its id", () => {
    const dir = fresh();
    const a = createMessage(dir, local("a", { sentAt: new Date(NOW - 5 * MIN).toISOString() }));
    const b = createMessage(dir, local("b", { sentAt: new Date(NOW - 10 * MIN).toISOString() }));
    const c = createMessage(dir, local("c"));
    expect(listMessages(dir, { now: NOW }).map((m) => m.id)).toEqual([b.id, a.id, c.id]);
    markDone(dir, c.id, NOW);
    expect(listMessages(dir, { now: NOW + DAY - MIN }).map((m) => m.id)).toEqual([b.id, a.id]);
    expect(existsSync(join(dir, `${c.id}.json`))).toBe(true);
    expect(listMessages(dir, { now: NOW + DAY + MIN }).map((m) => m.id)).toEqual([b.id, a.id]);
    expect(existsSync(join(dir, `${c.id}.json`))).toBe(false);
    expect(createMessage(dir, local("d", { now: NOW + DAY + MIN })).id).toBe("m4");
  });

  it("markDelivered stamps the named undelivered ones; markDone stamps doneAt and refuses an unknown or done id", () => {
    const dir = fresh();
    const a = createMessage(dir, local("a"));
    const b = createMessage(dir, local("b"));
    const stamped = markDelivered(dir, [a.id, "m99"], NOW + MIN);
    expect(stamped.map((m) => m.id)).toEqual([a.id]);
    expect(markDelivered(dir, [a.id], NOW + 2 * MIN)).toEqual([]);
    const listed = listMessages(dir, { now: NOW + 2 * MIN });
    expect(listed.find((m) => m.id === a.id).deliveredAt).toBe(new Date(NOW + MIN).toISOString());
    expect(listed.find((m) => m.id === b.id).deliveredAt).toBeNull();
    const done = markDone(dir, b.id, NOW + 3 * MIN);
    expect(done.doneAt).toBe(new Date(NOW + 3 * MIN).toISOString());
    expect(JSON.parse(readFileSync(join(dir, `${b.id}.json`), "utf8")).doneAt).toBe(done.doneAt);
    expect(listMessages(dir, { now: NOW + 3 * MIN }).map((m) => m.id)).toEqual([a.id]);
    expect(() => markDone(dir, b.id, NOW + 4 * MIN)).toThrow(/no undone message m2/);
    expect(() => markDone(dir, "m99")).toThrow(MessageError);
    expect(() => markDone(dir, "bogus")).toThrow(MessageError);
    expect(readdirSync(dir).filter((n) => n.startsWith(".tmp-"))).toEqual([]);
  });
});
