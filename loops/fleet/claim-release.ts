#!/usr/bin/env node
// The release of a parked topic's fleet claim on `risa rm` (RISA-1769). rm closes a topic
// left with only blocked items without marking it done; with fleet placement the next lane
// step would read its gone lane and merged branch as landed, and the home (and every other
// machine) would then read the topic as done, skipping it once `unblock` triages its item.
// So rm drops this machine's running claim on it instead.
//
// - releaseClaim(main, topic, { env, config, hub }): with no fleet target (no inbox store:
//   no fleet placement), nothing. Otherwise the project's claims (fleet-claims.mjs
//   claimsNow), and when this machine holds a running claim on TOPIC, dropIn with this
//   machine named, so the drop's own write checks the claim again: the hub's edit under
//   its per-project lock, the git path's writeClaims on the file it rereads after the
//   store's fetch. Another machine's claim (one taken since the read too), a landed one, or
//   none is left alone. Returns { out, err }: the release's one line, or one
//   `rm: couldn't release …` line when the store or hub can't serve.
//
// Nothing here throws to its caller (as config/service-release.ts): it never fails rm.
//
// CLI (commands/rm.sh's; never through bin/risa), never exiting non-zero:
//   node claim-release.ts <main checkout> <topic>
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_NAME, configIn, loadConfig } from "../config/config.mjs";
import { thisMachine } from "../store/live-backend.mjs";
import { claimsNow, dropIn } from "./fleet-claims.mjs";
import { targetOf } from "./fleet-digest.mjs";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Drop this machine's running claim on MAIN's project's TOPIC: the lines to print. */
export function releaseClaim(
  main: string,
  topic: string,
  {
    env = process.env,
    config,
    hub,
  }: {
    env?: NodeJS.ProcessEnv;
    config?: Record<string, any>;
    hub?: (op: string, args?: any) => any;
  } = {},
): { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  let name = topic;
  try {
    const cfg =
      config ??
      loadConfig({ path: env.RISA_CONFIG || configIn(main) || join(main, CONFIG_NAME), env }).config;
    const target = targetOf(cfg, env);
    if (!target) return { out, err };
    const { project, store } = target;
    name = `${project}/${topic}`;
    const me = thisMachine(env);
    // The hub's own notices (down, back) fold into this one line.
    const said: string[] = [];
    const opts = { env, machine: me, log: (line: string) => void said.push(line), ...(hub ? { hub } : {}) };
    const why = () => said.at(-1) ?? "the hub can't serve the claims";
    const claims = claimsNow({ store, ...opts }).claims;
    const held = claims.find(
      (c) => c.project === project && c.topic === topic && c.machine === me && c.state === "running",
    );
    if (!held) {
      if (said.length) err.push(`rm: couldn't release ${name}'s claim (${why()})`);
      return { out, err };
    }
    const r = dropIn(store, { project, topic, machine: me, by: me }, opts);
    if (r.written === false) err.push(`rm: couldn't release ${name}'s claim (${why()})`);
    else if (r.holder?.machine === me && r.holder?.state === "running")
      out.push(`fleet: released ${name}'s claim: rm parked the topic`);
  } catch (e) {
    err.push(`rm: couldn't release ${name}'s claim (${message(e)})`);
  }
  return { out, err };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [main, topic] = process.argv.slice(2);
  if (!main || !topic) {
    console.error("rm: usage: claim-release.ts <main checkout> <topic>");
  } else {
    const { out, err } = releaseClaim(main, topic);
    for (const line of out) console.log(line);
    for (const line of err) console.error(line);
  }
  process.exitCode = 0;
}
