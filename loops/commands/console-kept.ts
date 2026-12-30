// The console's messages whose send was cut off, sent now (RISA-6081): the dispatcher's tick runs this when
// messaging's leftConsole has any. Sent again under its console id a message is the same one, so one that did get
// through is not there twice. One refused goes to the backlog session, as nobody waits for the answer any more.
//
//   node console-kept.ts --main <main>      prints a line for each
import "../config/config-or-exit.ts";
import {
  MAX_TEXT,
  MessageError,
  UnreadError,
  leftConsole,
  parseConsole,
  readConsoleKey,
  speakerOf,
} from "../messaging/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { consoleFacts } from "./message-facts.ts";
import { consoleTo, send } from "./message-send.ts";

type Signed = ReturnType<typeof parseConsole>;

/** What the backlog session is told of RAW, refused as WHY, in the messages it takes: each under an id of its own, the same each time. */
function toldOf(raw: string, why: string, env: NodeJS.ProcessEnv): { storeId?: string; text: string }[] {
  let signed: Signed;
  try {
    signed = parseConsole(raw);
  } catch {
    // Cut off as it was being kept: what there is of it is all there will ever be.
    const text = `A message from the console was cut off before all of it was here, and can't be sent. Ask the user to send it again. What there is: ${raw || "nothing"}`;
    return [{ text: text.slice(0, MAX_TEXT) }];
  }
  const { text, ...by } = signed;
  const verified = speakerOf({ via: "console", text, console: by }, readConsoleKey(env)) === "user";
  const whose = verified
    ? "A message the user wrote in the console"
    : "A message that claims to be the user's from the console, its signature unverified,";
  const head = `${whose} to ${by.to} was cut off, and sending it now was refused (${why}). ${verified ? "Tell them. " : ""}It reads: `;
  // One too long for both goes in a message of its own.
  const texts = head.length + text.length > MAX_TEXT ? [head, text] : [head + text];
  return texts.map((t, i) => ({ storeId: `kept-${i}-${by.id}`, text: t }));
}

/** Sends what MAIN keeps, OUT a line for each; one that fails for a while stays for the next tick. */
export function sendKept(
  main: string,
  out: (line: string) => void,
  env: NodeJS.ProcessEnv = process.env,
): void {
  for (const { raw, at, drop } of leftConsole(main)) {
    try {
      out(sendOne(main, raw, at, env));
      drop();
    } catch (e) {
      out(`a console message stays kept, its send failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** Sends RAW, first sent AT, or tells the backlog session that it is refused; the line saying so. Throws where a later try may do better. */
function sendOne(main: string, raw: string, at: string, env: NodeJS.ProcessEnv): string {
  try {
    return `${consoleTo(main, raw, { env, askedAt: at })} (its first send was cut off)`;
  } catch (e) {
    if (!(e instanceof MessageError) || e instanceof UnreadError) throw e;
    const { project } = consoleFacts(main, { env }).self();
    const sent = toldOf(raw, e.message, env).map((m) => send({ main, project, to: "backlog", env, ...m }));
    return `${e.message}; the backlog session is told: ${sent.join("; ")}`;
  }
}

if (isMain(import.meta.url)) {
  const [flag, main, ...more] = process.argv.slice(2);
  if (flag !== "--main" || !main || more.length) {
    console.error("usage: console-kept.ts --main <main>");
    process.exit(2);
  }
  sendKept(main, (line) => console.log(line));
}
