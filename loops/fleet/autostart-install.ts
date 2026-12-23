// autostart install|remove (autostart.ts's main loads this on demand): write the watchdog's job and
// load it, or unload and delete it; then the dispatcher's own unit, which SERVICE writes or removes.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { toolCmd } from "../config/config.ts";
import { type Handed, jobLabel, render, watchdogJobPath, where } from "./autostart.ts";
import { INTERVAL_SECS } from "./unit-words.ts";

const same = (file: string, text: string) => existsSync(file) && readFileSync(file, "utf8") === text;

export async function install(
  main: string,
  service: Handed["service"],
  env: NodeJS.ProcessEnv = process.env,
) {
  const w = where(env);
  const { path, missing } = watchdogJobPath(env);
  const texts = render(w.kind, { main, path });
  mkdirSync(w.dir, { recursive: true });
  const unchanged = w.files.every((f, i) => same(f, texts[i]));
  w.files.forEach((f, i) => {
    if (same(f, texts[i])) return;
    writeFileSync(`${f}.tmp`, texts[i]);
    renameSync(`${f}.tmp`, f);
  });
  if (w.loaded(jobLabel())) w.unload(jobLabel());
  const r = w.load(jobLabel());
  if (!r.ok) throw new Error(`autostart: ${r.out}`);
  console.log(
    `${unchanged ? "Reloaded" : "Installed"} ${w.files.join(" and ")}: the watchdog runs at login and every ${INTERVAL_SECS / 60} minutes, from ${main}.`,
  );
  if (w.kind === "systemd")
    console.log(
      "The timer stops when you log out: loginctl enable-linger $USER keeps it running after logout (and starts it at boot).",
    );
  if (missing.length)
    console.log(
      `Not found on this PATH, so not on the job's: ${missing.join(", ")} (${toolCmd.prd} autostart status)`,
    );
  console.log(
    `${toolCmd.prd} down --stay keeps everything down; ${toolCmd.prd} autostart remove uninstalls it.`,
  );
  await service.install(main, env);
}

export async function remove(main: string, service: Handed["service"], env: NodeJS.ProcessEnv = process.env) {
  const w = where(env);
  const was = w.loaded(jobLabel());
  const had = w.files.some((f) => existsSync(f));
  // installed but not loaded still unloads, to drop what enable left (RISA-4160)
  if (had || was) w.unload(jobLabel());
  for (const f of w.files) {
    rmSync(f, { force: true });
    rmSync(`${f}.tmp`, { force: true });
  }
  // systemd keeps a deleted unit loaded until a daemon-reload (RISA-1468); not fatal.
  const forgot = had || was ? w.forget(jobLabel()) : { ok: true, out: "" };
  console.log(
    had || was
      ? `Removed the watchdog's ${w.what} (${w.files.join(", ")}).`
      : `No watchdog ${w.what} ${w.kind === "launchd" ? "was" : "were"} installed.`,
  );
  if (!forgot.ok) console.log(`  ${forgot.out}`);
  await service.remove(main, env);
}
