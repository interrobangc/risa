// The machine's courier (realtime-chat-courier-1): messaging's loop, handed what sessions, the claims and the config know.
//
//   risa courier run       the courier, until it is stopped: the machine's service unit runs this
//   risa courier status    the unit, its release and the last beat; exit 1 when it should run and doesn't
//   risa courier off|on    removes the unit until `on`; makes sure of it again
//   risa courier project <name> on|off|status
//                          whether that project's phone chat goes by the couriers, for the whole fleet, from any
//                          machine with the hub; off ends the messages no session has picked up yet
import { machineName } from "../config/machine-name.ts";
import { machineHome } from "../config/machine.ts";
import { courierState, turnCourierOff, turnCourierOn } from "../fleet/door.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { runCourier } from "../messaging/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { lockHolder, releaseLock, takeLock } from "../shared/pid-lock.ts";
import { hereHub } from "../store/live-backend.ts";
import { courierFacts, projectsHere } from "./courier-facts.ts";

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

/** The courier under the machine's lock; a second one says who holds it and leaves. */
async function run(env: NodeJS.ProcessEnv): Promise<void> {
  mkdirSync(machineHome(env), { recursive: true });
  const lock = join(machineHome(env), "courier.lock");
  if (!takeLock(lock)) return log(`another courier runs, pid ${lockHolder(lock)?.pid}: leaving it`);
  const stop = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => stop.abort());
  try {
    await runCourier(courierFacts({ env, log }), { env, signal: stop.signal, log });
  } finally {
    releaseLock(lock);
  }
}

/** Prints the unit and the last beat; whether it is as it should be. */
async function status(env: NodeJS.ProcessEnv): Promise<boolean> {
  const s = courierState(env);
  if (s.off) console.log("courier: off on this machine (risa courier on)");
  if (!s.file) {
    if (!s.off) console.log("courier: not installed: the watchdog installs it within five minutes");
    return s.off;
  }
  console.log(
    `courier: ${s.loaded ? `running, pid ${s.pid ?? "unknown"}` : "not running"}, release ${s.release ?? "unknown"} (${s.file})`,
  );
  try {
    const last = await hereHub(env)("courier.last", { machine: machineName(env) });
    console.log(last ? `  last beat: ${last.beatAt}, release ${last.release}` : "  last beat: none yet");
  } catch (e) {
    console.log(`  last beat: the hub can't say: ${e instanceof Error ? e.message : e}`);
  }
  return s.loaded;
}

const messages = (n: number) => (n === 1 ? "1 message" : `${n} messages`);

/** WHAT done to PROJECT's phone chat, or told of it, and the exit. */
async function project(name: string, what: string, env: NodeJS.ProcessEnv): Promise<number> {
  const hub = hereHub(env);
  if (what === "status") {
    const { since, waiting } = await hub("console.switched", { project: name });
    console.log(
      `${name}: phone chat is ${since ? `on since ${since}` : "off"}, ${messages(waiting)} waiting to be picked up`,
    );
    return 0;
  }
  if (what === "off") {
    const { changed, ended } = await hub("console.switch", { project: name, on: false });
    console.log(
      `${name}: phone chat ${changed ? "switched off" : `was off already${ended ? "" : ": nothing changed"}`}` +
        (ended ? `; ${messages(ended)} nobody had picked up ended as not delivered` : ""),
    );
    return 0;
  }
  // A mistyped name would be switched on for no one, and read as done.
  const here = projectsHere({ env, log: console.error }).some((p) => p.project === name);
  const known = async () =>
    (await hub("backlog.state", { project: name })).rows ||
    // One that is on already may be known by another machine's config alone (RISA-6084).
    (await hub("console.switched", { project: name })).since;
  if (!here && !(await known())) {
    console.error(
      `${name}: neither this machine's config nor the hub has a project of this name: nothing changed`,
    );
    return 1;
  }
  const { changed } = await hub("console.switch", { project: name, on: true });
  console.log(`${name}: phone chat ${changed ? "switched on" : "was on already: nothing changed"}`);
  return 0;
}

/** Each word of the command, and its exit. */
const commands: Record<string, (env: NodeJS.ProcessEnv) => Promise<number>> = {
  run: async (env) => {
    await run(env);
    return 0;
  },
  status: async (env) => ((await status(env)) ? 0 : 1),
  off: async (env) => {
    turnCourierOff(env);
    console.log("courier: off on this machine: phone chat waits on the hub (risa courier on)");
    return 0;
  },
  on: async (env) => {
    const { did, message } = turnCourierOn(env);
    console.log(`courier: ${did}${message ? `: ${message}` : ""}`);
    return ["started", "replaced", "running"].includes(did) ? 0 : 1;
  },
};

/** The command ARGV names, and its exit. */
async function main([word = "", ...more]: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const [name = "", what = "", ...rest] = more;
  if (word === "project" && name && ["on", "off", "status"].includes(what) && !rest.length)
    try {
      return await project(name, what, env);
    } catch (e) {
      console.error(`${name}: phone chat's switch failed: ${e instanceof Error ? e.message : e}`);
      return 1;
    }
  const command = Object.hasOwn(commands, word) ? commands[word] : undefined;
  if (command && !more.length) return command(env);
  console.error("usage: risa courier status|off|on|run, or risa courier project <name> on|off|status");
  return 2;
}

if (isMain(import.meta.url))
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e) => {
      log(`stopped on a fault: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
      process.exit(1);
    },
  );
