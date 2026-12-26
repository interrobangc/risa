// A topic's items as a step of the tick asks for them (RISA-5272): in this process, with no node child, and
// read again each time, since an item filed during the tick may keep a topic from closing.
import { onHub, topicItems } from "../../backlog/door.ts";
import { configPath, loadConfig, planningStore } from "../config/config.ts";
import { claimedOf } from "../scheduling/door.ts";
import { storeFor } from "../store/private-store-write.ts";
import type { Handed } from "./handed.ts";

/** One topic's items that aren't archived; null when they can't be read. */
export type TopicItems = (topic: string) => { id: string; status: string; owner?: string }[] | null;

/** The reader of MAIN's topics, on its own config. A failed read is said in one line. SENDNOTICES sends what the backlog has to tell. */
export const topicItemsNow =
  (main: string, sendNotices: Handed["sendNotices"]): TopicItems =>
  (topic) => {
    try {
      const config = loadConfig({ path: configPath(process.env, main) });
      const { items, notices } = topicItems(config, main, topic, { env: process.env });
      sendNotices(notices);
      return items;
    } catch (e) {
      console.error(`dispatch: couldn't list the items of ${topic}: ${e instanceof Error ? e.message : e}`);
      return null;
    }
  };

const configOf = (main: string) => loadConfig({ path: configPath(process.env, main) }).config;

/**
 * Fetches MAIN's planning store again, for a step about to end or remove something by what is in it: the
 * tick's one fetch may be minutes old. False when it couldn't be fetched; true for a project with none.
 */
export function storeNow(main: string): boolean {
  const store = planningStore(configOf(main));
  return !store || storeFor(store.repo).renew();
}

/**
 * The items a topic's prd/ branch has claimed, by ITEMS; throws when they can't be read as they are now:
 * something may be claimed. A backlog in MAIN's store is fetched again at the first one asked; the hub's needs none.
 */
export function claimedItemsOf(items: TopicItems, main: string): (topic: string) => string[] {
  let fresh = false;
  return (topic) => {
    fresh ||= onHub(configOf(main), { fetch: false }) || storeNow(main);
    const list = fresh ? items(topic) : null;
    if (!list) throw new Error(`the items of ${topic} can't be read`);
    return claimedOf(list, topic);
  };
}
