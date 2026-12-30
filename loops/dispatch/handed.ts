// What the dispatcher is handed by the program that starts it (loops/commands/dispatch-front.ts, RISA-5075), since its facts
// come from every area: how a message is sent, a notice or a signal reported, and a command line read. It is
// passed on as an argument, from the tick's options into each step's facts; no module keeps it.
import type { Notice, OrderItems } from "../../backlog/door.ts";
import type { signalReport } from "../attention/door.ts";
import type { send } from "../messaging/door.ts";

type Without<A, K extends PropertyKey> = A extends unknown ? Omit<A, K> : never;

/** The facts of others the dispatcher acts by. */
export interface Handed {
  /** One message sent for MAIN's project; the line saying where it went. Throws when refused. */
  send(message: Parameters<typeof send>[0] & { main: string }): string;
  /** The backlog's notices sent to its session, a line on each to SAY. Never fails. */
  sendNotices(notices: Notice[], say?: (line: string) => void): void;
  /** Which items carry an order of the user's: a read of the backlog files its queue, which may move one. */
  orderItems: OrderItems;
  /** Reports a fault the machinery sees itself. Never throws. */
  signalReport(
    signal: Parameters<typeof signalReport>[0],
    opts?: Without<Parameters<typeof signalReport>[1], "ports">,
  ): ReturnType<typeof signalReport>;
  /** The `risa` command a process's LINE runs, `"<name> <rest>"`, or null. */
  commandLineArgs(line: string): string | null;
  /** Whether the main backlog chat of the project with the store name MAIN is live, by the hub. Never throws. */
  mainChatLive(main: string, how: { env: NodeJS.ProcessEnv }): boolean;
  /** The sessions live on any machine, by the hub, of the project with the store name STORE; null: unread. Never throws. */
  sessionsLiveOnHub(store: string, how: { env: NodeJS.ProcessEnv }): Set<string> | null;
}

/** What a read of the backlog is handed. */
export type BacklogHanded = Pick<Handed, "sendNotices" | "orderItems">;
