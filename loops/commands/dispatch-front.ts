// The dispatcher's front (RISA-5075): loops/dispatch.mjs, the path every release starts and imports it at, is a door
// on this. What the dispatcher acts by and only the commands can gather, from every area, is handed to it here
// (loops/dispatch/handed.ts).
import * as entry from "../dispatch/index.ts";
import { runMain as run } from "../dispatch/main.ts";
import { sendNotices } from "./backlog-notices.ts";
import { mainChatLive, sessionsLiveOnHub } from "./main-chat-live.ts";
import { send } from "./message-send.ts";
import { orderItems } from "./order-facts.ts";
import { signalReport } from "./report-facts.ts";
import { commandLineArgs } from "./route.ts";

/** What the dispatcher is handed. */
export const HANDED: Parameters<typeof run>[0] = {
  send,
  sendNotices,
  orderItems,
  signalReport,
  commandLineArgs: (line) => commandLineArgs(line),
  mainChatLive,
  sessionsLiveOnHub,
};

/** The dispatcher's command line. */
export const runMain = () => run(HANDED);

/** The dispatcher's tick. */
export const tick = (
  p: Parameters<typeof entry.tick>[0],
  options?: Omit<Parameters<typeof entry.tick>[1], "handed">,
) => entry.tick(p, { ...options, handed: HANDED });

/** The dispatcher's facts. */
export const gather = (
  p: Parameters<typeof entry.gather>[0],
  env: NodeJS.ProcessEnv = process.env,
  how?: Omit<Parameters<typeof entry.gather>[2], "sendNotices" | "orderItems">,
) => entry.gather(p, env, { ...how, sendNotices, orderItems });
