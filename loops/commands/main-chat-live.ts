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

/** The sessions live now of the project whose store name is STORE, each with its machine. Throws when that can't be read. One that ended or crashed stays listed for up to a minute. */
export function sessionsOnHub(
  store: string,
  { env = process.env, hub }: Asking = {},
): { machine: string; session: string }[] {
  const call = hub ?? ((op, args) => hubCall(op, args, { env: hubEnv(env), timeoutMs: LIVE_CALL_MS }));
  return presentIn(store, call("facts.list", { kind: "presence" }));
}

/** The sessions of STORE in LISTED, the hub's answer to a listing of the `presence` facts; throws where it keeps none. */
export function presentIn(store: string, listed: any): { machine: string; session: string }[] {
  const { ready, rows } = listed ?? {};
  if (ready === false || !rows) throw new Error("the hub keeps no session list yet");
  return rows
    .filter(({ fact }: any) => fact?.store === store)
    .map(({ machine, fact }: any) => ({ machine: String(machine), session: String(fact.session) }));
}

/**
 * The sessions live now, on any machine, of the project whose store name is STORE; null when that can't be read, said
 * on stderr. Never throws. One that ended or crashed stays in it for up to a minute.
 */
export function sessionsLiveOnHub(store: string, asking: Asking = {}): Set<string> | null {
  try {
    return new Set(sessionsOnHub(store, asking).map(({ session }) => session));
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.error(`which of ${store}'s sessions are live can't be read: ${why}`);
    return null;
  }
}

/**
 * Whether the main chat of the project whose store name is STORE is live now. Never throws. Unread counts as away:
 * nobody there to relay, so the question is pushed instead.
 */
export const mainChatLive = (store: string, asking: Asking = {}): boolean =>
  sessionsLiveOnHub(store, asking)?.has(CAPTAIN_SESSION) ?? false;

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
