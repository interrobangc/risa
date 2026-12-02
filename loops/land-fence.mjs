#!/usr/bin/env node
// The landing check (fleet-state-2-3, RISA-1344's follow-up): a prd/ branch lands only
// when no other machine holds its topic's running claim on the hub, so a machine that lost
// a topic can't land it too. land.sh calls it twice, as it calls the cross-repo gate: with
// the other refusals (before CI), and again after the gate and the unsynced check, before
// the landing's journal starts.
//
//   check({ branch, env, hub, store, config }) → { ok, line }
//     - not a prd/ branch (plan/, hotfix/ are never claimed), a config with no inbox
//       store, or `claims` not in the store's last fetched marker (live-backend.mjs
//       liveBackend): ok, and no hub call;
//     - else one `claims.list` for the project, asked of the hub directly (never claimsNow
//       or viaHub: their cache and quiet period would answer for a hub that is down):
//       HubDown, HubOld or any other failure: not ok, the landing waits for the hub; a
//       running claim of the topic held by another machine: not ok, the line naming the
//       holder, the fence, since when and the two ways out; anything else (no row, a
//       landed one, this machine's running one): ok.
//     The keys are the dispatcher's: project and store from fleet-digest.mjs targetOf, the
//     machine from live-backend.mjs thisMachine, the topic from the branch's prd/ name.
//     HUB defaults to defaultHub(env), CONFIG to the config this process loads
//     (RISA_CONFIG, as land.sh's lib.sh sets it), STORE to targetOf's.
//
//   node land-fence.mjs check --branch <b> [--main <main checkout>]
//       prints the line and exits 1 when not ok, 0 otherwise; 2 on a usage error or a
//       config that doesn't load. --main is taken as cross-gate.mjs takes it, and unused.
import { isMain } from "./is-main.mjs";
import { ConfigError, branchKinds, loadConfig } from "./config.mjs";
import { targetOf } from "./fleet-digest.mjs";
import { HubDown, HubOld } from "./hub-db.mjs";
import { defaultHub, liveBackend, thisMachine } from "./live-backend.mjs";

/** Whether E says the hub can't serve: HubDown or HubOld. @param {unknown} e */
const unserved = (e) =>
  e instanceof HubDown || e instanceof HubOld || ["HubDown", "HubOld"].includes(/** @type {any} */ (e)?.name);

/**
 * The landing check: { ok, line }, LINE empty when ok.
 * @param {{ branch: string, env?: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any,
 *   store?: { read?: (file: string, opts?: { fetch?: boolean }) => string | null },
 *   config?: Record<string, any> }} opts
 * @returns {{ ok: boolean, line: string }}
 */
export function check({ branch, env = process.env, hub, store, config }) {
  const pass = { ok: true, line: "" };
  const cfg = config ?? loadConfig({ env }).config;
  const topic = branchKinds(cfg).nameOf(branch, "prd");
  if (!topic) return pass;
  const target = targetOf(cfg, env);
  if (!target) return pass;
  if (liveBackend(store ?? target.store, "claims") !== "hub") return pass;
  const { project } = target;
  const name = `${project}/${topic}`;
  let listed;
  try {
    listed = (hub ?? defaultHub(env))("claims.list", { project });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    const what = unserved(e) ? "can't be asked" : "didn't list the claims";
    return {
      ok: false,
      line: `land: ${name}'s claim is on the hub, and the hub ${what} (${why}): the landing waits for the hub; land again once it answers`,
    };
  }
  const claims = Array.isArray(listed?.claims) ? listed.claims : [];
  const held = claims.find((c) => c?.project === project && c?.topic === topic);
  const me = thisMachine(env);
  if (!held || held.state !== "running" || held.machine === me) return pass;
  return {
    ok: false,
    line:
      `land: ${held.machine} holds ${name}'s claim on the hub (fence ${held.fence ?? "?"}, since ${held.at}), not this machine (${me}): ` +
      `land it from ${held.machine}, or, once ${held.machine} has stopped running it, \`risa fleet claims drop ${name}\` and land again`,
  };
}

/**
 * The CLI: what it prints and its exit code.
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any }} [io]
 * @returns {{ out: string, code: number }}
 */
export function run(argv, { env = process.env, hub } = {}) {
  const [verb, ...rest] = argv;
  /** @type {Record<string, string>} */
  const opts = {};
  for (let i = 0; i < rest.length; i++)
    if (rest[i].startsWith("--")) opts[rest[i].slice(2)] = rest[++i] ?? "";
  if (verb !== "check" || !opts.branch)
    return { out: "usage: land-fence.mjs check --branch <b> [--main <main checkout>]\n", code: 2 };
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch (e) {
    if (e instanceof ConfigError) return { out: `land-fence: ${e.problems.join("; ")}\n`, code: 2 };
    throw e;
  }
  const r = check({ branch: opts.branch, env, hub, config });
  return r.ok ? { out: "", code: 0 } : { out: `${r.line}\n`, code: 1 };
}

if (isMain(import.meta.url)) {
  const r = run(process.argv.slice(2));
  process.stdout.write(r.out);
  process.exitCode = r.code;
}
