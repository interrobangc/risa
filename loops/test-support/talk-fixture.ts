// An agent's conversation file as Claude Code writes it, on courier-fixture.ts's machine, its hook played by the test:
// what the courier's publisher reads, and what it put on the hub.
import { appendFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { saidAtStop } from "../providers/door.ts";
import { noteStop } from "../sessions/chat-logs.ts";
import { writeRecord } from "../sessions/door.ts";
import { db } from "./courier-fixture.ts";
import { scaledWait } from "./test-limits.mjs";

let n = 0;
export const line = (v: any) => ({
  uuid: `line-${process.pid}-${++n}`,
  timestamp: new Date().toISOString(),
  isSidechain: false,
  ...v,
});
export const typed = (content: string, promptId = "t1") =>
  line({ type: "user", promptId, promptSource: "typed", origin: { kind: "human" }, message: { content } });
export const answer = (text: string) =>
  line({ type: "assistant", message: { id: `m-${n}`, content: [{ type: "text", text }] } });
export const noise = (bytes: number) => line({ type: "system", content: "x".repeat(bytes) });
export const jsonl = (lines: any[]) =>
  lines.map((l) => `${typeof l === "string" ? l : JSON.stringify(l)}\n`).join("");

/** M's session NAME with a conversation file, which holds LINES. */
export async function talker(m: any, name = "scout", lines: any[] = [], over = {}) {
  const conversation = `talk-${m.project}-${name}`;
  const file = join(m.home, `${conversation}.jsonl`);
  writeFileSync(file, jsonl(lines));
  const s = await m.session(name, { conversation, transcript: file, ...over });
  return {
    ...s,
    conversation,
    talk: file,
    add: (...more: any[]) => appendFileSync(file, jsonl(more)),
    /** Its turn TURN ended AGO ms before now, saying TEXT. */
    stop: (text: string, turn = "t1", ago = 0) =>
      noteStop(
        s.run,
        conversation,
        { turn, said: saidAtStop(JSON.stringify({ last_assistant_message: text })) },
        Date.now() - ago,
      ),
    end: () => writeRecord(m.sessions, name, { ended: new Date().toISOString() }),
    /** The file last written AGO ms before now. */
    rest: (ago = 60_000) => utimesSync(file, new Date(), new Date(Date.now() - ago)),
  };
}
export const rowsOf = (m: any) =>
  db.query("select * from run_turns where project = $1 order by seq", [m.project]);
export const textsOf = async (m: any) => (await rowsOf(m)).map((r: any) => r.text ?? r.role);
export const logOf = async (conversation: string) =>
  (await db.query("select * from run_logs where conversation = $1", [conversation]))[0];
/** Seen within the two seconds promised, as far as this machine's load lets it say. */
export const promptly = (read: () => any) => expect.poll(read, { timeout: scaledWait(2_000), interval: 50 });
/** A gate: `held` waits until `open` is called. */
export function gate() {
  let open: () => void = () => {};
  const held = new Promise((done) => (open = () => done(null)));
  return { held, open };
}
