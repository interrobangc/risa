// What follows a flip of away mode made in risa-console (RISA-5792): each project's live backlog session and
// coordinator is sent one message, as no session made the change and none would pass it on. One that starts later
// reads `risa away` first (loops/sessions/start-reading.ts), so nothing is left for a session that isn't up.
import { toolCmd } from "../config/config.ts";
import { COORDINATOR } from "../sessions/door.ts";
import type { AwayMode, ProjectSession } from "../sessions/door.ts";
import { heldHub } from "../store/hub-worker.ts";
import { withHeldHub } from "../store/tick-hub.ts";
import type { SendTo } from "./card-mail.ts";

/** A session that couldn't be told, and why; TO null: who is live couldn't be read, or nothing could be sent. */
export type Untold = { to: ProjectSession | null; why: string };

/** E in one line. */
export const wordsOf = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/\s*\n\s*/g, "; ");

/** The message to NAME, a backlog session or a coordinator. */
function flipText({ on, at }: Pick<AwayMode, "on" | "at">, name: string): string {
  const head = `The user turned away mode ${on ? "on" : "off"} in the console at ${at}, for every project. Run \`${toolCmd.prd} away\` before you act on this: it may have changed since.`;
  if (on)
    return name === COORDINATOR
      ? `${head} While it is on, keep the lanes going: file what needs the user and work round it. Cards wait for them.`
      : `${head} Cards wait for the user, and the coordinator keeps the lanes going. You ask as ever.`;
  const back =
    name === COORDINATOR
      ? "the backlog session shows them what waited, so leave that to it."
      : `show them what waited (\`${toolCmd.prd} asks\`), and ask in plain text again.`;
  return `${head} They are back: ${back}`;
}

/** The live backlog sessions and coordinators by the facts' ROWS, each once however many machines list it. */
function mainChats(rows: { fact: any }[]): ProjectSession[] {
  const found = new Map<string, ProjectSession>();
  for (const { fact } of rows) {
    if (fact?.risa !== true || typeof fact.project !== "string" || !fact.project) continue;
    if (fact.name !== "backlog" && fact.name !== COORDINATOR) continue;
    found.set(`${fact.project}/${fact.name}`, { project: fact.project, session: fact.name });
  }
  return [...found.values()];
}

/** Tells the live main chats that the user turned it to ROW in the console: who couldn't be told. It never throws, as the switch stands. */
export async function tellFlip(
  row: AwayMode,
  { hub, sender }: { hub: (op: string, args?: any) => any; sender: () => Promise<SendTo> },
): Promise<Untold[]> {
  try {
    const send = await sender();
    // The sends' hub calls over one connection, not a Node each.
    return withHeldHub(heldHub, () => {
      const untold: Untold[] = [];
      for (const to of mainChats(hub("facts.list", { kind: "session" }).rows))
        try {
          // What it answers of a message that waits for the hub is no failure: it is sent when that is back.
          send(to, flipText(row, to.session));
        } catch (e) {
          untold.push({ to, why: wordsOf(e) });
        }
      return untold;
    });
  } catch (e) {
    return [{ to: null, why: wordsOf(e) }];
  }
}
