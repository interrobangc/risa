// The backlog's notices (backlog/notices.ts) sent to the project's backlog session: a filing refused
// after its command had gone, a frozen file an older release wrote. The one act every reader of the
// backlog ends with: each is sent, then said to be told, so one whose send fails, or whose sender
// dies first, is sent by a later command.
import { told } from "../../backlog/door.ts";
import { send } from "./message.ts";
import type { Notice } from "../../backlog/door.ts";

/** NOTICES sent, a line on each through SAY (stderr). Never fails its command. */
export function sendNotices(
  notices: Notice[],
  say: (line: string) => void = (line) => console.error(line),
): void {
  for (const n of notices) {
    try {
      say(send({ main: n.main, project: n.project, text: n.text, session: "backlog" }));
      told(n);
    } catch (e) {
      say(`${n.untold}: ${e instanceof Error ? e.message : e}`);
    }
  }
}
