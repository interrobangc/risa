// A topic's items as a step of the tick asks for them (RISA-5272): in this process, with no node child, and
// read again each time, since an item filed during the tick may keep a topic from closing.
import { topicItems } from "../../backlog/door.ts";
import { configPath, loadConfig } from "../config/config.ts";
import { claimedOf } from "../scheduling/door.ts";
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
      sendNotices(notices, () => {});
      return items;
    } catch (e) {
      console.error(`dispatch: couldn't list the items of ${topic}: ${e instanceof Error ? e.message : e}`);
      return null;
    }
  };

/** The items a topic's prd/ branch has claimed, by ITEMS; throws when they can't be read: something may be claimed. */
export const claimedItemsOf =
  (items: TopicItems) =>
  (topic: string): string[] => {
    const list = items(topic);
    if (!list) throw new Error(`the items of ${topic} can't be read`);
    return claimedOf(list, topic);
  };
