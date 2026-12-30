// The console's messages whose send was cut off, sent now (RISA-6081): the dispatcher's tick runs this when
// messaging's leftConsole has any. Sent again under its console id a message is the same one, so one that did get
// through is not there twice. One refused goes to the backlog session, as nobody waits for the answer any more.
//
//   node console-kept.ts --main <main>      prints a line for each
import "../config/config-or-exit.ts";
import { MAX_TEXT, MessageError, leftConsole, parseConsole } from "../messaging/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { consoleFacts } from "./message-facts.ts";
import { consoleTo, send } from "./message-send.ts";

/** Sends what MAIN keeps, OUT a line for each; one that fails for a while stays for the next tick. */
export function sendKept(
  main: string,
  out: (line: string) => void,
  env: NodeJS.ProcessEnv = process.env,
): void {
  for (const { raw, drop } of leftConsole(main)) {
    try {
      out(`${consoleTo(main, raw, { env })} (its first send was cut off)`);
    } catch (e) {
      if (!(e instanceof MessageError)) {
        out(`a console message stays kept, its send failed: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      const { to, text } = parseConsole(raw);
      const why = `A message the user wrote in the console to ${to} was cut off, and sending it now was refused (${e.message}). Tell them. It reads: `;
      // One too long for both goes in a message of its own.
      const texts = why.length + text.length > MAX_TEXT ? [why, text] : [why + text];
      const { self } = consoleFacts(main, { env });
      const sent = texts.map((t) => send({ main, project: self().project, to: "backlog", text: t, env }));
      out(`${e.message}; the backlog session is told: ${sent.join("; ")}`);
    }
    drop();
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
