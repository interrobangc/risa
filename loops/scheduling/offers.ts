// The fleet's queue (fleet-reconciler, RISA-1333): for each project, who leads it, what its dispatcher picks
// next, and which machine holds each running claim. Nothing is offered or placed any more: every machine with
// work on picks for its own free lanes and claims on the hub (claim-steps.ts claimStep), so this is a view.
//
// queueNow reads the store's last fetched copy and the hub (digestsNow, claimsNow, fleet's leadsNow);
// formatQueue renders it for `risa fleet queue` (commands/fleet-verbs.ts).
import { span } from "../shared/span.ts";
import { digestsNow, leadsNow } from "../fleet/door.ts";
import { stale } from "./claim-rules.ts";
import { claimsNow } from "./claims.ts";
import { DIGEST_STALE_MS } from "./caps.ts";

/** A project's line of the queue. */
export type QueueRow = {
  project: string;
  /** The machine that leads it; null: none yet, or no lease in use. */
  lead: string | null;
  /** What its lead's dispatcher picks next (its digest's), null with no fresh digest. */
  next: { action: string; topic: string | null; why: string | null } | null;
  /** Its running claims: the topic, its machine, since when, and whether it went unrenewed. */
  claims: { topic: string; machine: string; at: string; stale: boolean }[];
};

type ReadStore = {
  names: (o?: { fetch?: boolean }) => string[];
  read: (file: string, o?: { fetch?: boolean }) => string | null;
};

/**
 * The queue, by project in name order: every project with a fresh digest (at most DIGEST_STALE_MS old), a
 * lease or a running claim. Throws the records' own errors (a claims file that can't be read) and the HubDown
 * of a hub that can't serve them (LOG takes its one line). LEADS: a test's; null: no lease in use.
 */
export function queueNow({
  store,
  env = process.env,
  now,
  log,
  leads,
}: {
  store: ReadStore & Parameters<typeof leadsNow>[0]["store"];
  env?: Record<string, string | undefined>;
  now: number;
  log?: (line: string) => void;
  leads?: Record<string, { machine: string }> | null;
}): { queue: QueueRow[] } {
  const digests = digestsNow({ store, env: env as NodeJS.ProcessEnv, log });
  const claims = claimsNow({ store });
  const led = leads === undefined ? leadsNow({ store, env, ...(log ? { log } : {}) }) : leads;
  const fresh = Object.values(digests).filter((d) => {
    const t = Date.parse(d.at ?? "");
    return Number.isFinite(t) && now - t <= DIGEST_STALE_MS;
  });
  const running = claims.claims.filter((c) => c.state === "running");
  const names = new Set([
    ...fresh.map((d) => d.project),
    ...running.map((c) => c.project),
    ...Object.keys(led ?? {}).filter((n) => n !== "inbox"),
  ]);
  const queue = [...names].sort().map((project) => ({
    project,
    lead: led?.[project]?.machine ?? null,
    next: fresh.find((d) => d.project === project)?.next ?? null,
    claims: running
      .filter((c) => c.project === project)
      .map((c) => ({ topic: c.topic, machine: c.machine, at: c.at, stale: stale(c, now) })),
  }));
  return { queue };
}

/** The queue view: a project a paragraph, its lead, its next pick, then each running claim. Pure. */
export function formatQueue(queue: QueueRow[], { now }: { now: number }) {
  if (!queue.length) return "no project has a digest, a lead or a running claim";
  return queue
    .map((q) => {
      const next = !q.next
        ? "no fresh digest"
        : q.next.topic
          ? `next ${q.next.action} ${q.next.topic}`
          : `next ${q.next.action}${q.next.why ? ` (${q.next.why})` : ""}`;
      const head = `${q.project}  lead ${q.lead ?? "none"}, ${next}`;
      const lines = q.claims.map((c) => {
        const t = Date.parse(c.at ?? "");
        const age = Number.isFinite(t) ? `since ${span(now - t)} ago` : "since no time";
        return `  ${c.topic}  on ${c.machine}, ${age}${c.stale ? ", unrenewed" : ""}`;
      });
      return [head, ...lines].join("\n");
    })
    .join("\n");
}
