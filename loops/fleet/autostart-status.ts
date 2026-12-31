// autostart status (autostart.ts's main loads this on demand): the watchdog's job
// installed and loaded, each tool it needs resolving on its PATH, then what is handed in: what
// stands over the watchdog, and the dispatcher service's lines; false when something is off.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { toolCmd } from "../config/config.ts";
import { unitTools, which } from "../config/unit-path.ts";
import { HERE, type Handed, jobLabel, jobOf, pathOf, runsRelease, unitPathOf, where } from "./autostart.ts";

export async function status(
  main: string,
  { service, supervision }: Handed,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const watchdog = await watchdogStatus(main, env, supervision);
  const up = service.status(main, env);
  return watchdog && up;
}

async function watchdogStatus(
  main: string,
  env: NodeJS.ProcessEnv,
  supervision: Handed["supervision"],
): Promise<boolean> {
  const w = where(env);
  let ok = true;
  const files = w.files.join(", ");
  if (!w.files.every((f) => existsSync(f))) {
    console.log(`autostart: not installed (${files}); ${toolCmd.prd} autostart install`);
    return false;
  }
  const isLoaded = w.loaded(jobLabel());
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
  for (const { name, file, needed } of unitTools(path, env)) {
    if (!file && needed) ok = false;
    const missing = needed ? "install it" : "only if you use it: install it";
    console.log(
      `  ${name}: ${file ?? `doesn't resolve on the job's PATH (${missing}, then ${toolCmd.prd} autostart install)`}`,
    );
  }
  for (const l of await supervision(main, env)) console.log(l);
  return ok;
}
