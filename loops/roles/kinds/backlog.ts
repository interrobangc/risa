// The backlog session's prompt, and its guide: the standing rules and the catch-up's reads, with an
// index of each task's rules, which the guide prints one at a time (RISA-1321).
//
// The coordinator and the tender are named the same way whether or not one is live: the session
// asks at run time.
import { quotesDirectives, quotesUser } from "../compose.ts";
import type { CommonFacts, Composer, PersonaFacts, Prompt, Wait } from "../compose.ts";
import { additionsSection, DocError } from "../docs.ts";

const WORDS = new URL("../words/backlog.md", import.meta.url);
const GUIDE = new URL("../words/backlog-guide.md", import.meta.url);

/** The tasks the guide has rules for. */
export const GUIDE_TASKS = ["prd", "run", "issue", "directive", "memory"] as const;
export type GuideTask = (typeof GUIDE_TASKS)[number];

/** Another project's backlog session: with a checkout here, its folder and backlog command. */
export type PeerFacts = {
  name: string;
  main: string | null;
  backlog: string | null;
  home: string | null;
  store: boolean;
};

export type BacklogFacts = CommonFacts & {
  /** The brief of the session before; "none" when it was rotated with none; null: a plain start. */
  brief: { text: string } | "none" | null;
  peers: readonly PeerFacts[];
  /** The fleet's rule and this project's ranks; "" for none. */
  fleetLine: string;
  /** What is still to move from the project's auto memory; "" for nothing. */
  memoryLine: string;
  waits: readonly Wait[];
  persona: PersonaFacts | null;
};

export type GuideFacts = CommonFacts & {
  /** The task whose rules to print; null: the index. */
  task: GuideTask | null;
  /** What names the running dispatcher; null: none runs. */
  dispatcher: string | null;
};

/** A peer, and what to run in its checkout when it can't be reached; "" with no checkout here. */
function peerRows(c: Composer, p: PeerFacts): { row: string; fall: string } {
  const on: string[] = [p.home ? "peer-home" : p.store ? "peer-no-home" : "peer-here"];
  if (p.main) on.push("peer-checkout");
  const values = { peer_name: p.name, peer_home: p.home ?? "", peer_main: p.main ?? "" };
  return {
    row: c.rule("peer", values, on),
    fall: p.main ? c.rule("peer-fall", { ...values, peer_backlog: p.backlog ?? "" }) : "",
  };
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
  if (facts.peers.length) {
    const rows = facts.peers.map((p) => peerRows(c, p));
    const falls = rows.map((r) => r.fall).filter(Boolean);
    c.choose("peers");
    c.fill({ peer_list: rows.map((r) => r.row).join("; "), peer_falls: falls.join("; ") });
    if (falls.length) c.switch("peer-falls");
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

/** Whether the project has fix topics of its own, which replace the generic list (RISA-1324). */
function ownFixTopics({ roleDocs }: CommonFacts): boolean {
  try {
    return additionsSection("backlog", "Fix topics", roleDocs) !== undefined;
  } catch (e) {
    if (!(e instanceof DocError)) throw e;
    // A named file that is missing: `risa doc backlog` says so; the prompt keeps the generic list.
    return false;
  }
}

/** The guide's sections by task, and whether that task's rules depend on the dispatcher. */
const TASKS: Record<GuideTask, { section: string; dispatcher: boolean }> = {
  prd: { section: "guide-prd", dispatcher: true },
  run: { section: "guide-run", dispatcher: true },
  issue: { section: "guide-issue", dispatcher: false },
  directive: { section: "guide-directive", dispatcher: false },
  memory: { section: "guide-memory", dispatcher: false },
};

export function backlogGuide(c: Composer, { task, dispatcher, ...common }: GuideFacts): Prompt {
  c.choose("guide");
  const { section, dispatcher: asks } = task ? TASKS[task] : { section: null, dispatcher: true };
  if (section) c.choose(section);
  else c.switch("guide-index");
  if (asks && dispatcher !== null) {
    c.choose("dispatcher");
    c.fill({ dispatcher_id: dispatcher });
  }
  if (!task && ownFixTopics(common)) c.choose("fix-topics-own");
  return c.print(GUIDE);
}
