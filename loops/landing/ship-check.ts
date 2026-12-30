// Whether a ship may start by whom it says, and who hears of it: the facts ship-starter.ts judges, gathered.
import { listAsks } from "../attention/door.ts";
import { backlogIds } from "../config/config.ts";
import { coordinatorLiveIn, sessionsDirOf } from "../sessions/door.ts";
import { itemsBetween } from "./releases.ts";
import { backlogItems, runGit } from "./ship-phases.ts";
import { finishedVersions, mainCheckout, readRecord, shipAtOf } from "./ship-record.ts";
import { lastShip } from "./ship-report.ts";
import { shipTaskYes } from "./ship-request.ts";
import { STARTERS, backlogSession, starterProblem } from "./ship-starter.ts";
import { breakingSince } from "./tag-rules.ts";

/**
 * Why BY may not start VERSION's ship (ship-starter.ts starterProblem), or null: the facts
 * from git in the current folder, the ships folder DIR and the backlog. A starter it
 * doesn't know is refused before any of them is read. The coordinator's range ends at AT
 * (--at's sha), else the resumed record's check tip=, else HEAD (RISA-1877); a sha git
 * can't resolve is refused, naming it.
 */
export async function starterCheck(
  version: string,
  {
    by,
    forId,
    at,
    config,
    dir,
    asks,
    git = runGit,
    asker,
    urgentTopic,
  }: {
    /** the dispatcher's session, whose question the yes answers */
    asker: string;
    /** the topic whose fixes the coordinator may ship */
    urgentTopic: string;
    by: string;
    forId?: string;
    at?: string;
    config: Record<string, any>;
    dir: string;
    /** the asks folder, read for the ship task's recorded yes */
    asks?: string;
    git?: (args: string[]) => string;
  },
) {
  if (by === "user") {
    // RISA-1779: only a backlog-kind session reads the records, so a user's shell reads none.
    const session = process.env.RISA_SESSION_NAME || process.env.RISA_SESSION || null;
    const records = process.env.RISA_SESSIONS_DIR || sessionsDirOf(mainCheckout());
    const coordinatorLive = backlogSession(session) && coordinatorLiveIn(records);
    // The ship task the user's tag yes opened ships (RISA-4560): the asks are read for it alone.
    let yes = false;
    if (coordinatorLive && asks) {
      try {
        yes = shipTaskYes(session, version, listAsks(asks, { all: true }), asker);
      } catch (e) {
        console.error(`ship: the asks couldn't be read for the user's yes: ${(e as Error).message}`);
      }
    }
    return starterProblem({ by, version, session, coordinatorLive, shipTaskYes: yes, urgentTopic });
  }
  if (!STARTERS.includes(by)) return starterProblem({ by, version, urgentTopic });
  const record = readRecord(dir, version);
  const pin = at ?? shipAtOf(record?.phases ?? []) ?? "HEAD";
  const tags = git(["tag", "--list", "v*"]).split("\n").filter(Boolean);
  const last = lastShip(tags, finishedVersions(dir), version);
  const tagged = last !== null && tags.includes(`v${last}`);
  const ids = backlogIds(config);
  const id = forId ? ids.normalize(forId) : null;
  let breaking = false;
  let inRange = true;
  if (tagged) {
    try {
      git(["rev-parse", "--verify", "--quiet", `${pin}^{commit}`]);
    } catch {
      return `${at ? "--at" : "the record's check tip"} ${pin}: git can't resolve it to a commit here`;
    }
    const messages = git(["log", "--format=%B%x00", `v${last}..${pin}`, "--"]).split("\0");
    breaking = breakingSince(messages.map((m) => m.replace(/^\n+/, "")));
    inRange = id !== null && itemsBetween(`v${last}`, pin, { git, ids }).includes(id);
  }
  const items = id ? await backlogItems(config, mainCheckout()) : [];
  const item = id ? (items.find((i) => ids.normalize(i.id) === id) ?? null) : null;
  return starterProblem({ by, version, last, for: id, item, inRange, breaking, record, urgentTopic });
}

/**
 * A coordinator's report's `push`, as `risa ask` sets it for a headless asker: "go-between"
 * while one is live (by the session facts beside the asks folder), else "dispatcher". SHARED: whether the main
 * backlog chat is live, in a project that shares it; null: the project has its own. LIVE (the facts' probe and
 * daemon) is for tests.
 */
export async function headlessPush(
  asks: string,
  live: Pick<
    NonNullable<Parameters<typeof import("../sessions/door.ts").recordLive>[1]>,
    "probe" | "daemon"
  > = {},
  shared: boolean | null = null,
): Promise<"go-between" | "dispatcher"> {
  if (shared !== null) return shared ? "go-between" : "dispatcher";
  const { CAPTAIN_SESSION, factsPaths, sessionFacts, whoIsLive } = await import("../sessions/door.ts");
  const { seats } = sessionFacts(factsPaths(asks).sessionsDir, {
    ...live,
    names: [CAPTAIN_SESSION],
    orNone: true,
  });
  return whoIsLive(seats).goBetween ? "go-between" : "dispatcher";
}
