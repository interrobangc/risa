// The shared backlog chat as steps of the tick (agent-roles-2, RISA-1426). sharedReadStep reads once a tick, from
// the config as it is now, whether this project is shared (config's shared-backlog.ts); the keep-alive, the asks'
// fallback and the digest are handed the answer. sharedStep tells a change of it, either way, the tick it is seen:
// the digest at once, past its one minute, then the project's coordinator and the main project's backlog chat, so
// sessions that already run follow with no restart. The state keeps the new answer only once all three are out, and
// each message has an id made from the change, so a retry sends nothing twice. That state is one machine's: on its
// first tick of a lease term, a machine goes by the project's published digest, which says what an earlier lead told
// and, as `sharing`, what it hadn't told whole. One that can't read that writes no digest (step-digest.ts).
import { onHub } from "../attention/door.ts";
import { loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { sharedBacklog, wantsShared } from "../config/shared-backlog.ts";
import type { SharedBacklog } from "../config/shared-backlog.ts";
import { reposWithTool } from "../config/tool-repo.ts";
import { mailMoved } from "../messaging/door.ts";
import { COORDINATOR_KIND } from "../shared/dispatch-names.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { readState, updateState } from "./state.ts";
import { writeDigestNow } from "./step-digest.ts";
import type { DigestEarlier } from "./step-digest.ts";
import type { Say, Step, StepFacts } from "./step.ts";
import { dispatcherSend } from "./tell.ts";

/** Whether the project is shared now, by the facts this dispatcher reads itself. PATH: another project's config, else the environment's. */
export function readShared({
  p,
  env,
  path,
}: {
  p: Pick<StepFacts["p"], "asks" | "main">;
  env: NodeJS.ProcessEnv;
  path?: string;
}): SharedBacklog {
  const { config } = loadConfig({ env, ...(path ? { path, peer: true } : {}) });
  // The key off, as in most projects: nothing else is read.
  if (!wantsShared(config)) return { on: false };
  return sharedBacklog({
    config,
    hub: hubConfigured(env),
    onHub: onHub(p.asks) && mailMoved(p.main),
    repos: reposWithTool(env),
  });
}

/** Why the key doesn't count is said once, until it changes. */
export const sharedReadStep: Step<object, SharedBacklog, Pick<StepFacts, "p" | "env" | "mode">> = {
  name: "shared backlog",
  runs: () => true,
  fails: "said",
  step({ p, env, mode }, _earlier, say) {
    const shared = readShared({ p, env });
    const why = "why" in shared ? shared.why : undefined;
    if (mode.dryRun) {
      if (why) say(why);
    } else if (readState(p.state).sharedWhy !== why) {
      if (why) say(why);
      updateState(p.state, (s) => {
        if (why) s.sharedWhy = why;
        else delete s.sharedWhy;
      });
    }
    return shared;
  },
};

/**
 * The change, by the state's last answer: the main project it is told to and when it was first seen; null: none. One
 * not yet told whole is a change even where the setting went back: some may have heard of it. Pure.
 */
export function sharedChange(
  last: SharedState | undefined,
  shared: SharedBacklog,
  now: number,
): { on: boolean; main: string; at: number } | null {
  if (shared.on === (last?.on ?? false) && !last?.telling) return null;
  // Off names no main project: the one it was shared with is told.
  const main = shared.on ? shared.main : last?.main;
  if (!main) return null;
  const { telling } = last ?? {};
  return { on: shared.on, main, at: telling?.on === shared.on ? telling.at : now };
}

/**
 * What the state keeps: the last answer told, and a change not yet told whole, by when it was first seen. TERM: the
 * lease's (step-lead.ts `since`) it is known for.
 */
export type SharedState = {
  on: boolean;
  main?: string;
  telling?: { on: boolean; at: number };
  term?: string;
};

/** What PROJECT's coordinator and MAIN's backlog chat are told. Pure. */
export function sharedWords({ on, project, main }: { on: boolean; project: string; main: string }): {
  coordinator: string;
  backlog: string;
} {
  const { prd } = toolCmd;
  if (on)
    return {
      coordinator: [
        `${project} now shares ${main}'s backlog chat (backlog.shared): it keeps no backlog session of its own.`,
        `Mail for ${project}'s backlog comes to you: take it as yours.`,
        `Where your rules say to tell the backlog session, tell ${main}'s: \`${prd} message ${main} --to backlog "<text>"\`.`,
        `What you last wrote to your own backlog session and had no answer to may not have been read before it closed: send that to ${main}'s again.`,
        `It asks you for facts about ${project}, which you answer before your other mail, and passes on the user's orders in their words, a hold among them, which you carry out and report on.`,
      ].join(" "),
      backlog: [
        `${project} now shares this backlog chat (backlog.shared): you bring the user its questions too, each as <project>/<id>.`,
        `\`${prd} asks --relay\` lists them and \`asks --short\` those shown before; mark one with \`asks --relayed ${project}/<id>\`, answer it as your \`risa:asking\` skill says, by that name, and never settle one yourself.`,
        `Facts and orders go to its coordinator: \`${prd} message ${project} --to coordinator "<text>"\`, an order in the user's quoted words.`,
        `Do nothing in its checkout. Start your wait again, so that it watches ${project} too.`,
      ].join(" "),
    };
  return {
    coordinator: [
      `${project} no longer shares ${main}'s backlog chat: its own backlog session opens again and gets the project's new mail for it.`,
      `Where your rules say to tell the backlog session, tell your own: \`${prd} message ${project} --to backlog "<text>"\`.`,
      `The mail you already have stays yours.`,
    ].join(" "),
    backlog: `${project} no longer shares this backlog chat: its own backlog session brings the user its questions again, and you no longer list, mark or answer them.`,
  };
}

/** What a tell needs of others: each throws when it fails. */
export type SharedDoor = {
  update: (fn: (s: { shared?: SharedState }) => void) => void;
  /** The digest written now, by the state as it is; false: it wasn't. */
  digest: () => boolean;
  /** What the project's published digest says, and the main project; asked on a term's first tick alone. */
  published: () => SharedState;
  send: (message: { project: string; to: string; text: string; storeId: string; anyMachine: true }) => void;
};

/**
 * Tells the change from LAST to SHARED through DOOR, in PROJECT, in the lease TERM; SHARED null: not read, so only what
 * an earlier lead published is taken over. Returns whether all of it went out.
 */
export function tellShared(
  {
    last: kept,
    shared,
    project,
    now,
    term,
  }: { last?: SharedState; shared: SharedBacklog | null; project: string; now: number; term?: string | null },
  door: SharedDoor,
  say: Say,
): boolean {
  const newTerm = Boolean(term) && kept?.term !== term;
  const last = newTerm ? door.published() : kept;
  const of = term ? { term } : {};
  if (newTerm && last) door.update((s) => void (s.shared = { ...last, ...of }));
  const change = shared && sharedChange(last, shared, now);
  if (!change) return false;
  const { on, main, at } = change;
  // Noted first: a retry sends under the same ids, and so does the next lead, which takes `at` from the digest.
  door.update((s) => void (s.shared = { on: last?.on ?? false, main, telling: { on, at }, ...of }));
  if (!door.digest()) return false;
  const words = sharedWords({ on, project, main });
  const id = `shared-${on ? "on" : "off"}-${at}`;
  const again = (reader: string) => ({ storeId: `${id}-${reader}`, anyMachine: true as const });
  door.send({ project, to: COORDINATOR_KIND, text: words.coordinator, ...again("coordinator") });
  door.send({ project: main, to: "backlog", text: words.backlog, ...again("backlog") });
  door.update((s) => void (s.shared = { on, main, ...of }));
  // The digest without the change to tell: where it isn't written now, the next one says it.
  door.digest();
  say(
    on ? `${project} now shares ${main}'s backlog chat: told` : `${project} has its own backlog again: told`,
  );
  return true;
}

/** While this machine leads the project, as its digest is the lead's to write. */
export const sharedStep: Step<DigestEarlier & { shared: SharedBacklog | null }, void> = {
  name: "shared backlog",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "said",
  step(facts, earlier, say) {
    const { p, env, handed, g } = facts;
    const { config } = loadConfig({ env });
    const project = storeNameOf(config);
    const send = dispatcherSend(p, env, handed.send);
    const door: SharedDoor = {
      update: (fn) => updateState(p.state, fn),
      digest: () => writeDigestNow(facts, earlier, say),
      published() {
        const store = earlier.fleet.targetOf(config, env)?.store;
        const digest = store ? earlier.fleet.publishedDigest?.({ store, project, env }) : null;
        if (digest?.sharing) {
          const { on, main, at } = digest.sharing;
          return { on: !on, main, telling: { on, at } };
        }
        // Its main project by name: this machine may have no repo of it.
        return digest?.shared ? { on: true, main: digest.sharedWith } : { on: false };
      },
      send,
    };
    const { shared, term } = earlier;
    tellShared({ last: readState(p.state).shared, shared, project, now: g.facts.now, term }, door, say);
  },
};
