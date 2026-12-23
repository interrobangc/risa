// autostart status (autostart.ts's main loads this on demand): the watchdog's job
// installed and loaded, each tool it needs resolving on its PATH, the stay-down mark,
// the watchdog's last decision and attempt, then the dispatcher service's lines; false
// when something is off (a service stopped by dispatch --stop is not).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { toolCmd } from "../config/config.ts";
import { TOOLS, which } from "../config/unit-path.ts";
import * as dispatcherService from "./dispatcher-service.ts";
// lock-holder.ts, not state.ts: state.ts reaches the whole dispatcher and the front door (RISA-4173)
import { pathsOf, readStateFile } from "./lock-holder.ts";
import { HERE, LABEL, jobOf, pathOf, runsRelease, unitPathOf, where } from "./autostart.ts";

const readObject = (p: string) => {
  try {
    const v = JSON.parse(readFileSync(p, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch (e) {
    // fallback: no such file
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`autostart: reading ${p} failed: ${(e as Error).message}`);
    return null;
  }
};

export async function status(main: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const watchdog = await watchdogStatus(main, env);
  const lines = dispatcherService.statusLines(env);
  for (const l of lines) console.log(l);
  // systemd's is-active is false after a deliberate dispatch --stop (RISA-4177)
  const service =
    dispatcherService.installed(env) &&
    (dispatcherService.loaded(env) ||
      readStateFile<{ stopped?: { by?: string } | null }>(pathsOf(main, env).state).stopped?.by === "--stop");
  if (!service) console.log(`  not running as a service: ${toolCmd.prd} autostart install`);
  return watchdog && service;
}

async function watchdogStatus(main: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const w = where(env);
  let ok = true;
  const files = w.files.join(", ");
  if (!w.files.every((f) => existsSync(f))) {
    console.log(`autostart: not installed (${files}); ${toolCmd.prd} autostart install`);
    return false;
  }
  const isLoaded = w.loaded(LABEL);
  ok &&= isLoaded;
  const up = w.kind === "launchd" ? "loaded" : "active";
  console.log(
    `autostart: installed (${files}), ${isLoaded ? up : `NOT ${up}: ${toolCmd.prd} autostart install`}`,
  );
  const text = readFileSync(w.file, "utf8");
  const systemd = w.kind === "systemd";
  const path = (systemd ? unitPathOf(text) : pathOf(text)) ?? "";
  if (!runsRelease(w.kind, text, HERE, env.HOME || homedir())) {
    ok = false;
    const job = jobOf(w.kind, text);
    console.log(
      job?.form === "pin" && !existsSync(job.entry)
        ? `  its launcher ${job.entry} is gone: ${toolCmd.prd} autostart install`
        : `  it runs another release's watchdog, not ${HERE}'s: ${toolCmd.prd} autostart install`,
    );
  }
  const node = which("node", path);
  const version = node ? spawnSync(node, ["-v"], { encoding: "utf8" }).stdout.trim() : "";
  if (!node || !/^v24\./.test(version)) {
    ok = false;
    console.log(
      `  node: ${node ? `${node} is ${version || "unknown"}, not Node 24` : "doesn't resolve on the job's PATH"}`,
    );
  } else console.log(`  node: ${node} (${version})`);
  for (const t of TOOLS(env)) {
    const p = which(t, path);
    if (!p) ok = false;
    console.log(
      `  ${t}: ${p ?? `doesn't resolve on the job's PATH (install it, then ${toolCmd.prd} autostart install)`}`,
    );
  }
  const loops = join(main, ".loops");
  const stay = readObject(join(loops, ".stay-down.json"));
  if (stay)
    console.log(
      `  stay-down since ${stay.at ?? "?"}${stay.why ? ` (${stay.why})` : ""}: nothing comes back until ${toolCmd.prd} recover`,
    );
  const st = readObject(join(loops, ".watchdog.json"));
  if (st?.lastLine) console.log(`  last decision: ${st.lastLine}`);
  if (st?.lastAttempt)
    console.log(
      `  last recover: ${new Date(st.lastAttempt).toISOString()}${st.failures ? `, ${st.failures} failed in a row (backing off)` : ", succeeded"}`,
    );
  try {
    const { readUsage, usageFolder } = await import("../usage/door.ts");
    if (readUsage(env.RISA_USAGE_DIR || usageFolder(main), { env }).spendLimit)
      console.log(
        "  a spend limit is configured: the watchdog won't recover while limited, but only turning extra usage off in the account fully guarantees no extra spend",
      );
  } catch (e) {
    console.error(`autostart: reading the spend limit failed: ${(e as Error).message}`);
  }
  return ok;
}
