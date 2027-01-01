// The machines working on this project, as the hub has their records (RISA-6299), for a command that asks what each
// offers: the backlog's list, and a start by hand. The dispatcher reads them in its own tick (dispatch/step-place.ts).
import type { Offering as OfferingPort } from "../../backlog/door.ts";
import { machinesNow, targetOf } from "../fleet/door.ts";
import { offering } from "../scheduling/door.ts";
import type { Offering } from "../scheduling/door.ts";

export type ProjectMachines = {
  offers: (tag: string) => Offering;
  works: (machine: string) => boolean | { unread: string };
};

/** The machines working on TARGET's project; with no target (no store) none is known. HUB: a test's. */
export function projectMachines(
  target: ReturnType<typeof targetOf>,
  {
    env,
    now = Date.now(),
    hub,
  }: { env: Record<string, string | undefined>; now?: number; hub?: (op: string, args?: any) => any },
): ProjectMachines {
  const unread: string[] = [];
  let records: { machine: string; tags: string[] }[] = [];
  try {
    if (target) {
      const all = machinesNow({
        ...{ store: target.store, now, env: env as NodeJS.ProcessEnv, log: () => {} },
        ...(hub ? { hub } : {}),
        unread: (why) => void unread.push(why),
      });
      records = Object.values(all).filter((r) =>
        r.projects.some((p) => p.project === target.project && p.ready),
      );
    }
  } catch (e) {
    // fallback: the hub gives no records: nothing can be told of any machine, and the caller says so
    unread.push((e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "");
  }
  return {
    offers: (tag) => offering({ records, unread }, tag),
    works: (machine) =>
      records.some((r) => r.machine === machine) || (unread.length ? { unread: unread.join("; ") } : false),
  };
}

/** The backlog's port: which machines offer a need, and whether one works on the project. */
export const offeringPort: OfferingPort = ({ config, env }) =>
  projectMachines(targetOf(config, env), { env });
