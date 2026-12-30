// The hand (realtime-chat-courier-1): a hook inside a Claude session that takes phone chat's messages into its
// conversation at its next step, and keeps its run file (chat-run.ts) true to the turn. chat-hand.sh
// starts it, and only when there is something to do. It asks this machine's courier, never the hub.
//
//   node chat-hand.ts hook prompt|ask|tool|stop|cut     (stdin: the hook's input)
//
// At `ask` it is also the guard on question dialogs (away.ts), before anything else: a subagent's and one of a launch
// not bound yet are refused too, and a refused one is never written as open.
//
// It never fails the call: a fault is one line on stderr, which context-link.sh shows the session.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { hookInput, saidAtStop } from "../providers/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { denyDialog } from "./away.ts";
import { noteStop } from "./chat-logs.ts";
import * as chat from "./chat-run.ts";
import { take } from "./chat-take.ts";
import { say } from "./hook-say.ts";

/** The hook for EVENT with its input RAW: PRINT is given what it prints, and resolves once that is out. */
export async function runHand(
  event: string,
  raw: string,
  { env = process.env, print }: { env?: NodeJS.ProcessEnv; print: (out: string) => void | Promise<void> },
) {
  const run = chat.runOf(env);
  const input = hookInput(raw);
  if (event === "ask" && input) {
    const denied = denyDialog({ subagent: Boolean(input.agent), env });
    if (denied) return void (await print(denied));
  }
  // A subagent's events are none of the conversation's.
  if (!run || !input || input.agent) return;
  const conversation = input.sessionId;
  const socket = env.CLAUDE_CODE_MESSAGING_SOCKET || null;
  const from = { conversation, transcript: input.transcript, socket };
  if (!conversation || !chat.bindRun(run, from, raw, env)) return;
  if (event === "cut") return chat.cutTurn(run);
  if (event === "ask") return chat.asks(run, input.toolUseId);
  if (event === "prompt") chat.openTurn(run, input.promptId);
  if (event === "tool") chat.inTurn(run, input.promptId, input.toolUseId);
  const stop = event === "stop";
  // Also when the turn goes on with mail: the answer so far is one of its own.
  if (stop) noteStop(run, conversation, { turn: input.promptId, said: saidAtStop(raw) });
  const may = !stop || chat.stopsOf(run) < chat.MAX_STOPS;
  const mail = may && existsSync(chat.mailFlag(run.sessions, run.name));
  const given = mail ? await take(run, conversation, env, randomUUID()) : null;
  if (!given) return stop ? chat.endTurn(run) : undefined;
  if (stop) chat.continueTurn(run);
  await print(
    JSON.stringify({ hookSpecificOutput: { hookEventName: input.event, additionalContext: given.text } }),
  );
  // After it, and told as out by chat-hand.sh, the last to hold it: a crash anywhere between leaves the message
  // told as unsure, never as answered.
  chat.gaveTake(run, given.token, env.RISA_CHAT_GIVING);
}

/** OUT on stdout, resolved once the pipe has all of it: an exit before that would cut it. */
const written = (out: string) =>
  new Promise<void>((resolve, reject) => {
    process.stdout.once("error", reject);
    process.stdout.write(out, (e?: Error | null) => (e ? reject(e) : resolve()));
  });

if (isMain(import.meta.url)) {
  runHand(process.argv[3] ?? "", readFileSync(0, "utf8"), { print: written }).then(
    () => process.exit(0),
    (e) => {
      say("phone chat's hook failed", e);
      process.exit(0);
    },
  );
}
