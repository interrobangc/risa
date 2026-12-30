// Whether the main backlog chat is live for a project that shares it (agent-roles-2, RISA-1426). It runs in the main
// project's checkout, maybe on another machine, so it is judged by its `presence` fact on the hub (sessions'
// presence-facts.ts), which lasts 60 s: a hub that is down or older, or no fact, is not live, and whoever asks
// tells the user themselves.
import { CAPTAIN_SESSION, factsPaths } from "../sessions/door.ts";
import { hubCall } from "../store/hub.ts";
import { hubEnv } from "../store/live-backend.ts";
import { sharedOf } from "./shared-facts.ts";

type HubCall = (op: string, args?: any) => any;
type Asking = { env?: NodeJS.ProcessEnv; hub?: HubCall };

/** How long the hub has to say it: a person waits on the answer. */
const LIVE_CALL_MS = 10_000;

/** Whether the main chat of the project whose store name is STORE is live now. Never throws. */
export function mainChatLive(store: string, { env = process.env, hub }: Asking = {}): boolean {
  const call = hub ?? ((op, args) => hubCall(op, args, { env: hubEnv(env), timeoutMs: LIVE_CALL_MS }));
  try {
    const { rows = [] } = call("facts.list", { kind: "presence" });
    return rows.some(({ fact }: any) => fact?.store === store && fact.session === CAPTAIN_SESSION);
  } catch (e) {
    // The hub is down or older: nobody there to relay, so the question is pushed instead.
    const why = e instanceof Error ? e.message : String(e);
    console.error(`whether ${store}'s backlog chat is live can't be read, so it counts as away: ${why}`);
    return false;
  }
}

/**
 * mainChatLive for the project of the asks folder DIR; null when it doesn't share the chat: its own records say. One
 * that shares it with a chat that can't be found now has nobody to relay either. Never throws.
 */
export function sharedChatLive(dir: string, { env = process.env, hub }: Asking = {}): boolean | null {
  let shared;
  try {
    shared = sharedOf(factsPaths(dir, env).main, env);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.error(`which backlog chat this project shares can't be read, so it counts as away: ${why}`);
    return false;
  }
  return shared.on ? mainChatLive(shared.main, { env, hub }) : null;
}
