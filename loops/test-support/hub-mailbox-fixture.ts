// hub-mailbox-fixture.ts: a hub-backed mailbox for a test checkout (direct-messaging-4 slice 1).
// One hub per test file (mailboxHub, in beforeAll, on freshHub), a fresh fictional project per
// test (hubMailbox): the moved-checkout marker in the checkout's project mailbox (mailboxDir),
// so its session boxes (`.messages-to/<name>`, the backlog's too) follow it, as movedBox reads
// them. Seeds go through deliverLocal (createMessage refuses a moved box), then hubDeliver files
// them as the machine's pickup does. The prior art: asks/messages-hub.test.mjs.
import { join } from "node:path";
import { pickup } from "../asks/message-pickup.ts";
import { deliverLocal } from "../asks/message.ts";
import { localRecord, mailboxDir, movedBox, writeMarker } from "../asks/messages.ts";
import { drain, queueSigned } from "../asks/outbox.ts";
import { hubCall, hubCallHere } from "../store/hub.ts";
import { freshHub } from "./test-hub.ts";
import { removeTemp, tempDir } from "./test-temp.mjs";

/** A test file's one hub: its url, the machine key every send of the file signs with, and drop. */
export type MailboxHub = { url: string; key: string; drop: () => Promise<void> };

/**
 * The test file's one hub (beforeAll; afterAll drops it): a freshHub in a temp folder of its own,
 * beside the one machine key the file's sends sign with (the hub holds one key per machine).
 * This process reaches it too (RISA_HUB_URL and RISA_MACHINE_KEY stubbed, drop unstubs them), so
 * a test's own listMessages lists from it and an in-process send signs with the file's key.
 */
export async function mailboxHub(prefix: string): Promise<MailboxHub> {
  const dir = tempDir(prefix);
  const hub = await freshHub(join(dir, "hub"));
  // Imported here, not at the top: a child process imports hubDeliver outside vitest.
  const { vi } = await import("vitest");
  vi.stubEnv("RISA_HUB_URL", hub.url);
  vi.stubEnv("RISA_MACHINE_KEY", join(dir, "machine.key"));
  const drop = async () => {
    vi.unstubAllEnvs();
    try {
      await hub.drop();
    } finally {
      removeTemp(dir);
    }
  };
  return { url: hub.url, key: join(dir, "machine.key"), drop };
}

let projects = 0;

/**
 * Moves the checkout ROOT's mailboxes to the hub at URL: the marker in its project mailbox,
 * under PROJECT (default a fresh fictional one) and MACHINE. Returns the project mailbox (BOX),
 * the project and machine, and the env a child needs to reach the hub and sign with KEY.
 */
export function hubMailbox(
  root: string,
  { url, key, project = `pier-${process.pid}-${++projects}`, machine = "alpha" }: HubMailboxOpts,
): {
  box: string;
  project: string;
  machine: string;
  env: { RISA_HUB_URL: string; RISA_MACHINE_KEY: string };
} {
  const box = mailboxDir(root);
  writeMarker(box, { project, machine, at: new Date().toISOString() });
  return { box, project, machine, env: { RISA_HUB_URL: url, RISA_MACHINE_KEY: key } };
}

export type HubMailboxOpts = { url: string; key: string; project?: string; machine?: string };

/**
 * Sends MESSAGE to DIR, a mailbox of a moved checkout (deliverLocal, signed with ENV's key): a
 * row on the hub, not yet filed in its box (hubPickup files it). Its id.
 */
export function hubSend(
  dir: string,
  message: Parameters<typeof deliverLocal>[1],
  env: NodeJS.ProcessEnv,
): string {
  if (!movedBox(dir)) throw new Error(`${dir} is not on the hub: hubMailbox first`);
  const sent = deliverLocal(dir, message, { env });
  if (!sent || sent.queued) throw new Error(`${dir}: the hub didn't take the message`);
  return sent.id;
}

/**
 * Delivers MESSAGE to DIR, a mailbox of the moved checkout MAIN (hubSend), then files it there
 * as this machine's pickup does (hubPickup): listMessages(DIR) lists it. Its id.
 */
export function hubDeliver(
  main: string,
  dir: string,
  message: Parameters<typeof deliverLocal>[1],
  env: NodeJS.ProcessEnv,
): string {
  const id = hubSend(dir, message, env);
  hubPickup(main, env, [id]);
  return id;
}

/**
 * One pickup of the moved checkout MAIN's mail, as this machine's runs: each row sent to it (a
 * deliverLocal, a wake's) filed in its box, where listMessages lists it. ENV names the machine
 * (RISA_MACHINE_NAME): a pickup takes only the rows its machine sent, so it is the sender's.
 * Throws, with the pickup's lines, when the hub is down, a row is dropped (a bad signature, say)
 * or one of EXPECTED (ids) isn't filed.
 */
export function hubPickup(main: string, env: NodeJS.ProcessEnv, expected: string[] = []): void {
  const moved = movedBox(mailboxDir(main));
  if (!moved) throw new Error(`${main} is not on the hub: hubMailbox first`);
  const lines: string[] = [];
  const r = pickup({ main, project: moved.project, env, out: (line: string) => lines.push(line) });
  if (r instanceof Promise) throw new Error("pickup answered a promise");
  pickedUp(main, r, lines, expected);
}

/** Throws, with LINES, when the pickup R of MAIN found the hub down, dropped a row or missed one of EXPECTED. */
function pickedUp(main: string, r: Awaited<ReturnType<typeof pickup>>, lines: string[], expected: string[]) {
  const fail = (what: string) =>
    new Error(`${main}: ${what}\n${lines.join("\n") || "(the pickup said nothing)"}`);
  if (r.hubDown) throw fail("the hub couldn't file its mail");
  if (r.dropped.length) throw fail(`the pickup dropped ${r.dropped.join(", ")}`);
  const missing = expected.filter((id) => !r.removed.includes(id));
  if (missing.length) throw fail(`the pickup didn't file ${missing.join(", ")}`);
}

/**
 * Files each of SENDS (a mailbox DIR of the moved checkout MAIN and its MESSAGE) on the hub in two
 * calls, as a pickup leaves them: their rows (messages.sync, unsigned) filed in their boxes
 * (mailbox.file, verified), in order; listMessages lists them. For a test standing in for the
 * pickup itself, where hubSend and hubPickup per message cost too many hub calls. Their ids.
 */
export function hubFile(
  main: string,
  sends: { dir: string; message: Parameters<typeof deliverLocal>[1] }[],
  env: NodeJS.ProcessEnv,
): string[] {
  return hubStage(main, sends, env).file();
}

/** SENDS' unsigned rows for the moved checkout MAIN, timed in order, with their boxes and ids. */
function rowsOf(main: string, sends: { dir: string; message: Parameters<typeof deliverLocal>[1] }[]) {
  const moved = movedBox(mailboxDir(main));
  if (!moved) throw new Error(`${main} is not on the hub: hubMailbox first`);
  const at = Date.now();
  const rows = sends.map(({ dir, message }, i) => ({
    record: localRecord(dir, { ...message, now: message.now ?? at + i }),
    box: movedBox(dir)!.box,
  }));
  return { moved, rows, ids: rows.map((r) => r.record.id) };
}

/**
 * hubFile in its two steps: SENDS' rows synced to the hub now (messages.sync), and FILE, which
 * files them in their boxes later (mailbox.file, one hub call) and returns their ids. For a test
 * timing the filing alone (a message filed while a wait starts, inside its settle window).
 */
export function hubStage(
  main: string,
  sends: { dir: string; message: Parameters<typeof deliverLocal>[1] }[],
  env: NodeJS.ProcessEnv,
): { ids: string[]; file: () => string[] } {
  const { moved, rows, ids } = rowsOf(main, sends);
  if (!rows.length) return { ids, file: () => ids };
  hubCall("messages.sync", { entries: rows.map((r) => r.record) }, { env });
  const entries = rows.map((r) => ({ id: r.record.id, box: r.box, verified: true }));
  const file = () => {
    hubCall("mailbox.file", { project: moved.project, machine: moved.machine, entries }, { env });
    return ids;
  };
  return { ids, file };
}

// ---- the same in this process (RISA-4495) ----
//
// Each hub call above is a node child (hubCall), about a second under load: a mail test that
// lists, files and picks up many times ran 10-30 times its files-era time. Where a case doesn't
// test the child path itself, its own reads, seeds and pickups reach the hub in this process
// (hubCallHere, on ENV's RISA_HUB_URL): the children the case runs (a send, a wait) still go
// their own way. The prior art: mailbox-move.test.mjs's `local` (RISA-4433).

/** A hub call in this process (hubCallHere on ENV's hub), its answer as the child prints it (JSON). */
export const hereCall =
  (env: NodeJS.ProcessEnv = process.env) =>
  async (op: string, args?: any): Promise<any> =>
    JSON.parse(JSON.stringify((await hubCallHere(op, args ?? null, { env })) ?? null));

/** listMessages(DIR) for a mailbox of a moved checkout, through ENV's hub in this process. */
export async function listHere(
  dir: string,
  { done = false }: { done?: boolean } = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<any[]> {
  const moved = movedBox(dir);
  if (!moved) throw new Error(`${dir} is not on the hub: hubMailbox first`);
  const { project, machine, box } = moved;
  return hereCall(env)("mailbox.list", { project, machine, box, done, now: new Date().toISOString() });
}

/** hubPickup through ENV's hub in this process: the same pickup, its calls no children. */
export async function pickupHere(
  main: string,
  env: NodeJS.ProcessEnv,
  expected: string[] = [],
): Promise<void> {
  const moved = movedBox(mailboxDir(main));
  if (!moved) throw new Error(`${main} is not on the hub: hubMailbox first`);
  const lines: string[] = [];
  const out = (line: string) => lines.push(line);
  const r = await pickup({ main, project: moved.project, env, hub: hereCall(env), out });
  pickedUp(main, r, lines, expected);
}

/**
 * hubDeliver through ENV's hub in this process: MESSAGE signed with ENV's key into its outbox,
 * drained to the hub, then filed in DIR by pickupHere. For a case whose mail came off the hub;
 * where the signing and the pickup don't matter, fileHere is cheaper. Its id.
 */
export async function deliverHere(
  main: string,
  dir: string,
  message: Parameters<typeof deliverLocal>[1],
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const now = message.now ?? Date.now();
  const record = localRecord(dir, { ...message, now });
  const opts = { env, now, hub: hereCall(env) };
  await queueSigned([record], opts);
  if (!(await drain(opts)).sent) throw new Error(`${dir}: the hub didn't take the message`);
  await pickupHere(main, env, [record.id]);
  return record.id;
}

/** hubFile through ENV's hub in this process: SENDS' rows synced, then filed in their boxes. Their ids. */
export async function fileHere(
  main: string,
  sends: { dir: string; message: Parameters<typeof deliverLocal>[1] }[],
  env: NodeJS.ProcessEnv,
): Promise<string[]> {
  const { moved, rows, ids } = rowsOf(main, sends);
  if (!rows.length) return ids;
  const call = hereCall(env);
  await call("messages.sync", { entries: rows.map((r) => r.record) });
  const entries = rows.map((r) => ({ id: r.record.id, box: r.box, verified: true }));
  await call("mailbox.file", { project: moved.project, machine: moved.machine, entries });
  return ids;
}
