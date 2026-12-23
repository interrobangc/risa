// Where a message to a project goes, a pure decision over facts handed in: this machine's name, each
// project's home, the projects with a checkout here (each by its store name, with whether a backlog
// session runs there), this checkout's own, and the store's project names.
import { toolCmd } from "../config/config.ts";

/**
 * A machine config peer by its store name (and its config's name), with whether its config has `inbox` and
 * whether its main checkout has a backlog session record (live or ended).
 */
export type RoutePeer = { name: string; configName?: string; main: string; inbox: boolean; backlog: boolean };
/** This checkout: its main, and whether that has a backlog session record (live or ended). */
export type RouteOwn = { main: string; backlog: boolean };
export type Route =
  { kind: "local"; main: string } | { kind: "store"; home: string | null } | { kind: "refused"; why: string };

/** Each project's home machine, by its store name. */
export type Homes = Record<string, { machine: string }>;
/** What routeFor decides over: this project by its store and its config's name, and the rest (STOREPROJECTS null: no store). */
export type RouteFacts = {
  self: string;
  configName: string;
  machine: string;
  homes: Homes;
  peers: RoutePeer[];
  own: RouteOwn;
  storeProjects: string[] | null;
};

/**
 * Where a message to PROJECT goes. Local (that peer's own mailbox) only when the
 * peer's backlog runs on this machine: its home is here, or, with no homes entry and
 * no `inbox`, its main checkout has a backlog session record (RISA-1126: a checkout
 * here whose backlog runs elsewhere never reads its mailbox). A home here with no
 * checkout of it in the machine config goes through the store, so the home's
 * dispatcher picks it up once the checkout is configured; so does a peer whose home
 * is elsewhere, though it has a checkout here. Otherwise the store, when it knows the
 * project (an inbox file, a homes entry, or a peer here); else refused, saying why.
 * `storeProjects` null: there is no store. PROJECT this one's own (RISA-1139): local
 * (its own main) when its backlog runs here (its home is here, or with no homes entry
 * its main has a backlog session record), else the store, else refused. PROJECT: the target's store name.
 */
export function routeFor(
  project: string,
  { self, machine, homes, peers, own, storeProjects }: Omit<RouteFacts, "configName">,
): Route {
  if (project === self) return ownRoute(project, { machine, homes, own, storeProjects });
  const peer = peers.find((p) => p.name === project) ?? null;
  const home = homes[project]?.machine ?? null;
  const backlogHere = home === machine || (!home && !!peer && !peer.inbox && peer.backlog);
  if (peer && backlogHere) return { kind: "local", main: peer.main };
  const known = !!home || (storeProjects ?? []).includes(project) || !!peer;
  if (known && storeProjects !== null) return { kind: "store", home };
  if (peer && !peer.inbox)
    return {
      kind: "refused",
      why: `${project}'s backlog doesn't run on this machine and there is no inbox store: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    };
  if (known)
    return {
      kind: "refused",
      why: `${project} is reached through the inbox store, and there is none: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    };
  const names = [...new Set([...peers.map((p) => p.name), ...(storeProjects ?? [])])].filter(
    (n) => n !== self,
  );
  return {
    kind: "refused",
    why:
      `no project ${project} on this machine or in the inbox store` +
      (names.length ? ` (known: ${names.sort().join(", ")})` : "") +
      (storeProjects === null
        ? `; there is no inbox store: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`
        : ""),
  };
}

/** A send to this project's own backlog: routeFor's own case. */
function ownRoute(
  project: string,
  { machine, homes, own, storeProjects }: Pick<RouteFacts, "machine" | "homes" | "own" | "storeProjects">,
): Route {
  const home = homes[project]?.machine ?? null;
  if (home === machine || (!home && own.backlog)) return { kind: "local", main: own.main };
  if (storeProjects !== null) return { kind: "store", home };
  return {
    kind: "refused",
    why: `${project}'s backlog ${home ? `runs on ${home}` : "has no session on this machine"} and there is no inbox store: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
  };
}

/**
 * The store name NAMED reaches (RISA-2429): a store name as itself; this project's or a
 * machine-config peer's config name as that project's store name, so a send by either name
 * lands in one place.
 */
export function storeNameFor(
  named: string,
  { self, configName, peers }: Pick<RouteFacts, "self" | "configName" | "peers">,
): string {
  if (named === self || peers.some((p) => p.name === named)) return named;
  if (named === configName) return self;
  return peers.find((p) => p.configName === named)?.name ?? named;
}
