// Where a message to a project goes, a pure decision over facts handed in: the projects with a checkout
// here (each by its store name, with whether a backlog session runs there), this checkout's own, and the
// store's project names. No machine is a project's home (fleet-reconciler): where there is a store, every
// machine sends over the hub, and a machine with a checkout of the project resolves the address in it.
import { toolCmd } from "../config/config.ts";

/**
 * A machine config peer by its store name (and its config's name), with whether its config has `inbox` and
 * whether its main checkout has a backlog session record (live or ended).
 */
export type RoutePeer = { name: string; configName?: string; main: string; inbox: boolean; backlog: boolean };
/** This checkout: its main, and whether that has a backlog session record (live or ended). */
export type RouteOwn = { main: string; backlog: boolean };
/** `local`: the project has a checkout here (MAIN), where its address is resolved; `store`: it is known to the store alone. */
export type Route = { kind: "local"; main: string } | { kind: "store" } | { kind: "refused"; why: string };

/** What routeFor decides over: this project by its store and its config's name, and the rest (STOREPROJECTS null: no store). */
export type RouteFacts = {
  self: string;
  configName: string;
  machine: string;
  peers: RoutePeer[];
  own: RouteOwn;
  storeProjects: string[] | null;
};

/** What a refusal for want of a store says to do; read when said, never at load (the hub's child loads this). */
const needsInbox = () => `a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`;

/**
 * Where a message to PROJECT goes. Local (resolved in that checkout, PROJECT's own or a peer's) when the
 * project has a checkout on this machine and its mail can be read: there is a store (the row goes over the
 * hub, to whichever machine it is for: deliver-here.ts), or, with none, the peer has no `inbox` and its main
 * checkout has a backlog session record (RISA-1126), as this project's own must (RISA-1139). With no checkout
 * here: the store, when it knows the project; else refused, saying why. `storeProjects` null: there is no
 * store. PROJECT: the target's store name.
 */
export function routeFor(
  project: string,
  { self, peers, own, storeProjects }: Omit<RouteFacts, "configName" | "machine">,
): Route {
  if (project === self) {
    if (storeProjects !== null || own.backlog) return { kind: "local", main: own.main };
    return {
      kind: "refused",
      why: `${project}'s backlog has no session on this machine and there is no inbox store: ${needsInbox()}`,
    };
  }
  const peer = peers.find((p) => p.name === project) ?? null;
  if (peer && (storeProjects !== null || (!peer.inbox && peer.backlog)))
    return { kind: "local", main: peer.main };
  const known = (storeProjects ?? []).includes(project) || !!peer;
  if (known && storeProjects !== null) return { kind: "store" };
  if (peer && !peer.inbox)
    return {
      kind: "refused",
      why: `${project}'s backlog doesn't run on this machine and there is no inbox store: ${needsInbox()}`,
    };
  if (known)
    return {
      kind: "refused",
      why: `${project} is reached through the inbox store, and there is none: ${needsInbox()}`,
    };
  const names = [...new Set([...peers.map((p) => p.name), ...(storeProjects ?? [])])].filter(
    (n) => n !== self,
  );
  return {
    kind: "refused",
    why:
      `no project ${project} on this machine or in the inbox store` +
      (names.length ? ` (known: ${names.sort().join(", ")})` : "") +
      (storeProjects === null ? `; there is no inbox store: ${needsInbox()}` : ""),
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
