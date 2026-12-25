// The stand-in for backlog/tick-read.ts in a fixture's copied tool (RISA-4473): the dispatcher's
// tick reads the backlog in its own process, so a stub backlog.mjs no longer answers it. Its
// answers come from the same variables dispatch-fixture.mjs's stub command reads:
//   STUB_ROWS   the file of the registry's rows (none: no rows)
//   STUB_ITEMS  the file of the items (none: no items); an archived, live or dropped one is closed
//   STUB_STATE  each read is a line of its backlog-reads.calls: `fetch`, `digest`, both or `plain`
//               and each read of one topic's items a line of topic-items.calls, the topic
//   STUB_BACKLOG_EXIT, STUB_BACKLOG_ERR  the read fails with that line; 69 as the hub's outage
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const STUB = `import { appendFileSync, readFileSync } from "node:fs";
const json = (file) => (file ? JSON.parse(readFileSync(file, "utf8")) : []);
export function tickRead(_config, _main, { digest = false, fetch = false } = {}) {
  const { STUB_ROWS, STUB_ITEMS, STUB_STATE, STUB_BACKLOG_EXIT, STUB_BACKLOG_ERR } = process.env;
  const how = [fetch && "fetch", digest && "digest"].filter(Boolean).join(" ") || "plain";
  try {
    if (STUB_STATE) appendFileSync(STUB_STATE + "/backlog-reads.calls", how + "\\n");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (STUB_BACKLOG_EXIT) {
    const e = new Error(STUB_BACKLOG_ERR || "backlog: failed");
    throw STUB_BACKLOG_EXIT === "69" ? Object.assign(e, { name: "HubDown", backlog: true }) : e;
  }
  const all = json(STUB_ITEMS);
  const open = (i) => !i.archived && !["live", "dropped"].includes(i.status);
  return {
    rows: json(STUB_ROWS),
    items: all.filter(open),
    blocked: all.filter((i) => i.status === "blocked").length,
    closed: digest ? all.filter((i) => !open(i)).map((i) => i.id) : undefined,
    notices: [],
  };
}
export function topicItems(_config, _main, topic) {
  const { STUB_ITEMS, STUB_STATE } = process.env;
  try {
    if (STUB_STATE) appendFileSync(STUB_STATE + "/topic-items.calls", topic + "\\n");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return { items: json(STUB_ITEMS).filter((i) => i.prd === topic && !i.archived), notices: [] };
}
`;

/** Writes the stand-in into the tool copied at REPO, over the real one. */
export function stubBacklogRead(repo: string): void {
  mkdirSync(join(repo, "backlog"), { recursive: true });
  writeFileSync(join(repo, "backlog/tick-read.ts"), STUB);
}
