// What a send is told and where it writes, as plain values for the tests: a sender (bakery, on the
// machine alpha), the facts it is handed, and a stand-in hub that keeps every call. The projects,
// machines and sessions are fictional.
import { join } from "node:path";
import { HubDown } from "../store/hub-db.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import type { AddressFacts, Naming } from "./address.ts";
import { machineKey } from "./envelope.ts";
import { entries } from "./outbox.ts";
import type { RouteFacts } from "./route.ts";
import type { SendFacts } from "./send.ts";

/** How a topic's sessions are named here, as the roles name them. */
export const naming: Naming = {
  topicOf: (name, kind) =>
    (kind === "slice" ? /^slice-(.+)-\d+$/ : new RegExp(`^${kind}-(.+)$`)).exec(name)?.[1] ?? null,
  orchestratorOf: (topic) => `prd-${topic}`,
};

/** A fact that must not be asked for. */
export const never = (what: string) => (): never => {
  throw new Error(`${what} was asked for`);
};

/** The routes from bakery: its checkout and mill's here, faraway known to the store alone. */
export const ROUTES: RouteFacts = {
  self: "bakery",
  configName: "bakery-app",
  machine: "alpha",
  peers: [{ name: "mill", configName: "mill-app", main: "/repos/mill", inbox: true, backlog: true }],
  own: { main: "/repos/bakery", backlog: true },
  storeProjects: ["bakery", "mill", "faraway"],
};

/** An address's facts where nothing lives and nothing is registered. */
export const NOBODY: AddressFacts = {
  live: new Set(),
  topics: () => new Set(),
  elsewhere: () => false,
  openLead: () => false,
  ended: () => null,
  idle: () => null,
};

/** The facts of a send from bakery; what a test doesn't hand in must not be asked for. */
export const factsOf = (given: Partial<SendFacts> = {}): SendFacts => ({
  ...naming,
  routes: () => ROUTES,
  refetched: never("a fetch"),
  address: never("an address"),
  renamed: () => null,
  defaultTo: () => null,
  leadRequest: () => undefined,
  chatOf: () => null,
  reader: () => ({ lead: "alpha" }),
  ...given,
});

/** A machine's outbox, key and state in a folder of the test's, and a hub that answers as HOW says. */
export function sender(how: "up" | "down" | "failing" | "refusing the key" = "up") {
  const dir = testTempDir("messaging-send");
  const calls: { op: string; args: any }[] = [];
  const state = { how };
  const hub = (op: string, args: any) => {
    calls.push({ op, args });
    if (state.how === "down") throw new HubDown("nothing listens");
    if (op === "keys.publish") {
      if (state.how === "refusing the key") throw new Error("another key is held");
      return {};
    }
    if (state.how === "failing") throw new Error("the query broke");
    const ids = args.entries.map((e: { id: string }) => e.id);
    return { accepted: ids, taken: ids, held: [] };
  };
  const env = { HOME: dir, RISA_MACHINE_KEY: join(dir, "machine.key") };
  const outbox = join(dir, "outbox");
  return {
    dir,
    state,
    /** What every send takes. */
    opts: { env, outbox, stateDir: dir, hub, log: () => {} },
    key: () => machineKey(env).publicKey,
    waiting: () => entries({ dir: outbox }),
    /** The messages the hub was sent. */
    sent: () => calls.filter((c) => c.op === "messages.sync").flatMap((c) => c.args.entries),
  };
}
