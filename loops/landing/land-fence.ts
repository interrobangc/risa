#!/usr/bin/env node
// The landing check (fleet-state-2-3, RISA-1344's follow-up): a prd/ branch lands only
// when no other machine holds its topic's running claim on the hub, so a machine that lost
// a topic can't land it too. land.sh calls it twice, as it calls the cross-repo gate: with
// the other refusals (before CI), and again after the gate and the unsynced check, before
// the landing's journal starts.
//
//   check({ branch, env, hub, config, wait }) → { ok, line, replaced? }
//     - first, on every kind of branch and for a caller of a seat's role alone (the coordinator, the tender, the
//       backlog chat; fleet's seatLost): replaced in its seat, not ok, REPLACED, which no word of the user's skips;
//       a hub that can't say, not ok. Any other caller's makes no call for it;
//     - not a prd/ branch (plan/, hotfix/ are never claimed), or a config with no inbox
//       store: ok, and no hub call;
//     - no hub set on this machine: not ok at once, the line naming what to set;
//     - else one `claims.list` for the project, asked of the hub directly (never claimsNow
//       or viaHub: their cache and quiet period would answer for a hub that is down):
//       a failure to connect is tried again a few times first, about two minutes in all,
//       one line on stderr a retry (landing/hub-retry.ts), or with WAIT (the call after the
//       gate) for as long as landing/land-line.ts waitOut does (RISA-4339); then HubDown, HubOld or any
//       other failure: not ok, the landing waits for the hub; a
//       running claim of the topic held by another machine: not ok, the line naming the
//       holder, the fence, since when and the two ways out; anything else (no row, a
//       landed one, this machine's running one): ok.
//     The keys are the dispatcher's: project and store from fleet's targetOf, the
//     machine from live-backend.ts thisMachine, the topic from the branch's prd/ name.
//     HUB defaults to defaultHub(env), CONFIG to the config this process loads
//     (RISA_CONFIG, as land.sh's lib.sh sets it).
//
//   node landing/land-fence.ts check --branch <b> [--main <main checkout>] [--wait]
//       prints the line and exits 1 when not ok (REPLACED_EXIT when its caller was replaced), 0 otherwise; 2 on a usage error or a
//       config that doesn't load. --main is taken as landing/cross-gate.ts takes it, and unused.
import { isMain } from "../shared/is-main.mjs";
import { ConfigError, branchKinds, loadConfig } from "../config/config.ts";
import { actsInSeat, seatLost, targetOf } from "../fleet/door.ts";
import { defaultHub, hubConfigured, thisMachine, unserved } from "../store/live-backend.ts";
import { type RetryOpts, withRetry } from "./hub-retry.ts";
import { waitOut } from "./land-line.ts";

/**
 * Why ME may not land TOPIC of PROJECT by the hub's CLAIMS: another machine's running claim holds it; null
 * when none does. Pure.
 */
export function fenceRefusal(
  claims: Record<string, any>[],
  { project, topic, me }: { project: string; topic: string; me: string },
): string | null {
  const name = `${project}/${topic}`;
  const held = claims.find((c) => c?.project === project && c?.topic === topic);
  if (!held || held.state !== "running" || held.machine === me) return null;
  return (
    `land: ${held.machine} holds ${name}'s claim on the hub (fence ${held.fence ?? "?"}, since ${held.at}), not this machine (${me}): ` +
    `land it from ${held.machine}, or, once ${held.machine} has stopped running it, \`risa fleet claims drop ${name}\` and land again`
  );
}

/** The exit code for a caller replaced in its seat. */
export const REPLACED_EXIT = 3;

/** The landing check: { ok, line }, LINE empty when ok. */
export function check({
  branch,
  env = process.env,
  hub,
  config,
  retry,
  wait = false,
}: {
  branch: string;
  wait?: boolean;
  retry?: RetryOpts;
  env?: NodeJS.ProcessEnv;
  hub?: (op: string, args?: any) => any;
  config?: Record<string, any>;
}): { ok: boolean; line: string; replaced?: true } {
  const pass = { ok: true, line: "" };
  /** The hub's call, asked again a while (WAIT: for as long as waitOut does). */
  const asking = () => {
    const call = hub ?? defaultHub(env);
    const opts = { what: "land: the hub", ...retry };
    return wait ? waitOut(call, { ...opts, env }) : withRetry(call, opts);
  };
  if (actsInSeat(env) && (hub || hubConfigured(env))) {
    const lost = seatLost({ env, hub: asking() });
    if (lost)
      return { ok: false, line: `land: ${lost.why}`, ...(lost.replaced ? { replaced: true as const } : {}) };
  }
  const cfg = config ?? loadConfig({ env }).config;
  const topic = branchKinds(cfg).nameOf(branch, "prd");
  if (!topic) return pass;
  const target = targetOf(cfg, env);
  if (!target) return pass;
  const { project } = target;
  const name = `${project}/${topic}`;
  if (!hub && !hubConfigured(env))
    return {
      ok: false,
      line: `land: ${name}'s claim is on the hub, and no hub is set on this machine: set hub.url in its machine config (~/.risa/machine.json), then land again`,
    };
  let listed;
  try {
    listed = asking()("claims.list", { project });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    const what = unserved(e) ? "can't be asked" : "didn't list the claims";
    return {
      ok: false,
      line: `land: ${name}'s claim is on the hub, and the hub ${what} (${why}): the landing waits for the hub; land again once it answers`,
    };
  }
  const line = fenceRefusal(Array.isArray(listed?.claims) ? listed.claims : [], {
    project,
    topic,
    me: thisMachine(env),
  });
  return line ? { ok: false, line } : pass;
}

/** The CLI: what it prints and its exit code. */
export function run(
  argv: string[],
  { env = process.env, hub }: { env?: NodeJS.ProcessEnv; hub?: (op: string, args?: any) => any } = {},
): { out: string; code: number } {
  const [verb, ...rest] = argv;
  const opts: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++)
    if (rest[i].startsWith("--") && rest[i] !== "--wait") opts[rest[i].slice(2)] = rest[++i] ?? "";
  if (verb !== "check" || !opts.branch)
    return { out: "usage: land-fence.ts check --branch <b> [--main <main checkout>] [--wait]\n", code: 2 };
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch (e) {
    if (e instanceof ConfigError) return { out: `land-fence: ${e.problems.join("; ")}\n`, code: 2 };
    throw e;
  }
  const r = check({ branch: opts.branch, env, hub, config, wait: rest.includes("--wait") });
  return r.ok ? { out: "", code: 0 } : { out: `${r.line}\n`, code: r.replaced ? REPLACED_EXIT : 1 };
}

if (isMain(import.meta.url)) {
  const r = run(process.argv.slice(2));
  process.stdout.write(r.out);
  process.exitCode = r.code;
}
