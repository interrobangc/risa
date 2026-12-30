#!/usr/bin/env node
// The backlog's part of a session's own end (end-front.ts), read in one process its caller can stop on time:
//
//   node rest-read.ts <topic>   (run in the main checkout, as backlog-child.ts does)
//       prints { rows, items }: `prd list --json`'s rows, and the items of each topic TOPIC's row waits on,
//       by topic (null: they can't be read, said on stderr). Exit 1, nothing printed, with no rows.
import { sliceRead, topicItems } from "../../backlog/door.ts";
import { configPath, loadConfig } from "../config/config.ts";
import { areasIn } from "../context-map.ts";
import { storeTopics } from "../planning/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { heldHub } from "../store/hub-worker.ts";
import { withHeldHub } from "../store/tick-hub.ts";
import { sendNotices } from "./backlog-notices.ts";
import { orderItems } from "./order-facts.ts";

export type RestRow = {
  topic: string;
  state: string;
  flags?: string[];
  after?: string[];
  waitingIds?: string[];
};
export type RestRead = {
  rows: RestRow[];
  items: Record<string, ReturnType<typeof topicItems>["items"] | null>;
};

/** What TOPIC's end reads of MAIN's backlog, its hub calls over one connection of this process; null: no rows. */
export const restRead = (...asked: Parameters<typeof readFor>) =>
  withHeldHub(heldHub, () => readFor(...asked));

function readFor(main: string, topic: string, env: NodeJS.ProcessEnv = process.env): RestRead | null {
  const loaded = loadConfig({ path: configPath(env, main), env });
  const { rows, notices } = sliceRead(loaded, main, topic, {
    env,
    planned: storeTopics,
    areas: areasIn,
    orderItems,
  });
  sendNotices(notices);
  if (!rows) return null;
  const items: RestRead["items"] = {};
  for (const t of rows.find((r) => r.topic === topic)?.after ?? []) {
    items[t] = null;
    try {
      const read = topicItems(loaded, main, t, { env, orderItems });
      sendNotices(read.notices);
      items[t] = read.items;
    } catch (e) {
      console.error(`end: the items of ${t} can't be read: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { rows, items };
}

if (isMain(import.meta.url)) {
  const read = restRead(process.cwd(), process.argv[2] ?? "");
  if (read) console.log(JSON.stringify(read));
  else process.exitCode = 1;
}
