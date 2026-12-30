// The backlog session's prompt, and its guide: what holds for every task, and an index of each task's
// rules, a section each of the desk skill (RISA-1321, RISA-5736).
//
// The coordinator and the tender are named the same way whether or not one is live: the session
// asks at run time.
import { quotesDirectives, quotesUser } from "../compose.ts";
import type { CommonFacts, Composer, PersonaFacts, Prompt, Wait } from "../compose.ts";

const WORDS = new URL("../words/backlog.md", import.meta.url);
const GUIDE = new URL("../words/backlog-guide.md", import.meta.url);

/** Another project's backlog session: with a checkout here, its folder and backlog command. */
export type PeerFacts = {
  name: string;
  main: string | null;
  backlog: string | null;
  lead: string | null;
  store: boolean;
};

export type BacklogFacts = CommonFacts & {
  /** The brief of the session before; "none" when it was rotated with none; null: a plain start. */
  brief: { text: string } | "none" | null;
  peers: readonly PeerFacts[];
  /** The projects that share this chat (agent-roles-2), by name; none in any but the main project. */
  sharing: readonly string[];
  /** The fleet's rule and this project's ranks; "" for none. */
  fleetLine: string;
  /** What is still to move from the project's auto memory; "" for nothing. */
  memoryLine: string;
  waits: readonly Wait[];
  persona: PersonaFacts | null;
  /** An extra backlog session's own name; null: the main one. */
  extra: string | null;
  /** Whether it talks to the user itself: the main one, and an extra one they asked for as interactive. */
  interactive: boolean;
  /** Whether messages have a hub to go through. */
  hub: boolean;
};

export type GuideFacts = CommonFacts & {
  /** What names the running dispatcher; null: none runs. */
  dispatcher: string | null;
};

/** A peer's entry: who it is, and its checkout here with the command that files an item in it. */
function peerRow(c: Composer, p: PeerFacts): string {
  const on: string[] = [p.lead ? "peer-lead" : p.store ? "peer-no-lead" : "peer-here"];
  if (p.main) on.push("peer-checkout");
  return c.rule(
    "peer",
    {
      peer_name: p.name,
      peer_lead: p.lead ?? "",
      peer_main: p.main ?? "",
      peer_backlog: p.backlog ?? "",
    },
    on,
  );
}

export function backlog(c: Composer, facts: BacklogFacts): Prompt {
  if (facts.brief === "none") c.choose("no-brief");
  else if (facts.brief) {
    const { text } = facts.brief;
    // The header names the heading the brief has: both when it has both.
    const [user, directives] = [quotesUser(text), quotesDirectives(text)];
    if (user) c.switch("quoted-from");
    if (directives) c.switch("quoted-directives");
    if (user && directives) c.switch("quoted-both");
    c.choose("brief");
    c.fill({ brief_text: text });
    if (user || directives) c.choose("from-the-user");
  }
  if (facts.extra !== null) {
    c.choose("extra");
    c.fill({ name: facts.extra });
  }
  if (!facts.interactive) c.choose("unmarked");
  if (facts.hub) c.switch("hub");
  if (facts.peers.length) {
    c.choose("peers");
    c.fill({ peer_list: facts.peers.map((p) => peerRow(c, p)).join("; ") });
  }
  if (facts.sharing.length) {
    c.choose("sharing");
    c.choose(facts.extra ? "sharing-read" : "sharing-relay");
    c.fill({ sharing_list: facts.sharing.join(", ") });
  }
  if (facts.paths.preferences) c.switch("prefs-doc");
  if (facts.prefsInStore) c.choose("prefs-store");
  if (facts.fleetLine) {
    c.choose("fleet");
    c.fill({ fleet_line: facts.fleetLine });
  }
  if (facts.memoryLine) {
    c.choose("memory-notice");
    c.fill({ memory_line: facts.memoryLine });
  }
  c.bye("backlog");
  return c.print(WORDS, {
    waits: facts.waits,
    ...(facts.persona ? { persona: { role: "backlog", ...facts.persona } } : {}),
  });
}

/** The guide: how a session of this kind works, and which section of the desk skill holds each task's rules. */
export function backlogGuide(c: Composer, { dispatcher }: GuideFacts): Prompt {
  c.choose("guide");
  if (dispatcher !== null) {
    c.choose("dispatcher");
    c.fill({ dispatcher_id: dispatcher });
  }
  return c.print(GUIDE);
}
