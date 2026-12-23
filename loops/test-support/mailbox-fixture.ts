// mailbox-fixture.ts: the coordinator-mailbox tests' shared fixture (asks/coordinator-mailbox*.test.mjs,
// RISA-3428): a temp main checkout with its sessions folder and mailbox, live processes for
// session records, and `messages --wait` run as a named session. Its mailboxes are on the test
// file's one hub (hub-mailbox-fixture.ts, direct-messaging-4).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { type MailboxHub, fileHere, hubMailbox, listHere } from "./hub-mailbox-fixture.ts";
import { childEnv } from "./test-env.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The front of `message` and `messages` (commands/message-front.ts). */
export const CLI = join(HERE, "..", "commands", "message-front.ts");
// The backlog session's pid: past any pid the OS hands out, so it is never live. A test
// that waits as the backlog session gives it a live one: an ended session's wait stops
// (RISA-2744).
export const PID = 99_999_999;
export const from = { project: "harbor", machine: "test-machine", session: null };
export const REPORT = "Report (fault) from harbor: the check lease never freed";

export type Env = Record<string, string | undefined>;
export type Mailbox = {
  root: string;
  sessions: string;
  box: string;
  env: Env;
  record: (name: string, kind: string, pid: number) => string;
  write: (name: string, kind: string, pid: number) => void;
  send: (text: string) => Promise<string[]>;
  delivered: () => Promise<string[]>;
};

/** The roots setup made since the last strayStores call. */
const made: string[] = [];

/**
 * The fixture homes under ROOT a child runs with: the root's `home`, and the dead hub's own
 * beneath it (`home/dead-hub`, where a test keeps a dead hub's outage state apart).
 */
const homes = (root: string) => [join(root, "home"), join(root, "home", "dead-hub")];

/**
 * The default inbox store under each fixture home made since the last call: a child that
 * resolved the store without RISA_INBOX_STORE cloned there (RISA-3987). Empty when none did.
 */
export function strayStores(): string[] {
  const roots = made.splice(0);
  return roots
    .flatMap(homes)
    .map((home) => join(home, ".risa", "inbox-store"))
    .filter((dir) => existsSync(dir));
}

/**
 * A temp main checkout with its sessions folder and mailbox, and the env every child runs with:
 * its inbox store's clones are under the checkout's root, never ~/.risa/inbox-store (RISA-2184),
 * and its HOME is the root's `home`, so a child that drops the store variable clones there, where
 * strayStores finds it, never into the account's home (RISA-3987). Its mailbox BOX is the
 * checkout's project mailbox, moved to HUB (the test file's mailboxHub) under a fresh project on
 * `test-machine`: `send` files there as a pickup leaves it and `delivered` lists from it, both
 * reaching the hub in this process (RISA-4544), and the env
 * carries the hub's url and the file's machine key to the hook and wait children.
 */
export function setup(hub: Pick<MailboxHub, "url" | "key">): Mailbox {
  const root = testTempDir("coordinator-mailbox-");
  made.push(root);
  const sessions = join(root, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const moved = hubMailbox(root, { ...hub, machine: "test-machine" });
  const box = moved.box;
  const env: Env = childEnv({
    PATH: process.env.PATH,
    HOME: join(root, "home"),
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_SESSIONS_DIR: sessions,
    RISA_MESSAGES_DIR: box,
    RISA_CONSOLE_DIR: join(root, "console"),
    RISA_MACHINE_NAME: "test-machine",
    RISA_MESSAGES_POLL_MS: "200",
    RISA_INBOX_STORE: join(root, "clones"),
    ...moved.env,
  });
  const record = (_name: string, kind: string, pid: number) =>
    JSON.stringify({ pid, kind, started: new Date().toISOString() });
  const write = (name: string, kind: string, pid: number) =>
    writeFileSync(join(sessions, `${name}.json`), record(name, kind, pid));
  write("backlog", "backlog", PID);
  const send = (text: string) =>
    fileHere(root, [{ dir: box, message: { from, to: "lighthouse", text } }], env);
  const delivered = async (): Promise<string[]> =>
    (await listHere(box, {}, env)).filter((m) => m.deliveredAt).map((m) => m.id);
  return { root, sessions, box, env, record, write, send, delivered };
}

/** A live process for a session record: a sleep in a group of its own, stopped when the test ends. */
export function liveProcess(): { pid: number; stop: () => void } {
  const r = runGroup("bash", ["-c", "sleep 600 </dev/null >/dev/null 2>&1 & echo $!"], {
    encoding: "utf8",
    limit: 600,
    hold: true,
  });
  const pid = Number(String(r.stdout).trim());
  expect(pid).toBeGreaterThan(0);
  return { pid, stop: () => r.stopGroup() };
}

/** `messages --wait` run as NAME, on a mailbox with a message already waiting (LIMIT seconds). */
export const wait = (s: Pick<Mailbox, "env" | "root">, name: string, limit = 30) =>
  runGroup("node", [CLI, "messages", "--wait", "--main", s.root], {
    encoding: "utf8",
    limit,
    env: { ...s.env, RISA_SESSION_NAME: name },
  });
