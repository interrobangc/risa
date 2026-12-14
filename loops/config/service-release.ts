#!/usr/bin/env node
// The release of a worktree's service copies on `risa rm` (the services-3 PRD, _Release
// on `risa rm`_): nothing outlives its worktree.
//
// - releaseWorktree(worktree, { main, env, host }): drops the worktree's records from
//   the allocation file (config/service-ports.ts release), then for each copy it held builds
//   the copy (config/service-config.ts copyOf, from this machine's joined record for MAIN)
//   and removes its unit (config/service.ts remove). A copy whose service no longer joins (no
//   longer opted in, or the services file is broken) is removed by its label all the
//   same, from the project config's name. That config is MAIN's, or a pinned RISA_CONFIG
//   (config/service-config.ts landingConfig; never a worktree's found one: RISA-2020).
//   Returns one line per copy; none for a worktree with no copies. MAIN defaults to the worktree's main checkout (or, with
//   the worktree already gone, its parent's). The worktree is looked up by its path and
//   by its real path, so a symlinked path finds the copy either way.
//
// Nothing here throws to its caller: a failure is a line. The services file's problems
// print only when a copy was released.
//
// CLI (commands/rm.sh's; never through bin/risa), never exiting non-zero:
//   node service-release.ts <main checkout> <worktree path>
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, sharedNames } from "./config.mjs";
import { mainOf } from "./machine.mjs";
import { copyOf, landingConfig, loadServicesFile, servicesFor, worktreeName } from "./service-config.ts";
import { release } from "./service-ports.ts";
import { remove } from "./service.ts";
import type { serviceHost } from "./host.mjs";
import type { Service } from "./service-config.ts";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** PATH's real path, or with PATH gone its real parent's joined with its name. */
function realOf(path: string) {
  try {
    return realpathSync(path);
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path));
    } catch {
      return path;
    }
  }
}

/**
 * Release WORKTREE's service copies: free their ports and remove their units.
 * Returns one line per copy released, and one per failure.
 */
export function releaseWorktree(
  worktree: string,
  {
    main,
    env = process.env,
    host,
  }: { main?: string | null; env?: NodeJS.ProcessEnv; host?: ReturnType<typeof serviceHost> } = {},
): string[] {
  const lines: string[] = [];
  try {
    const at = resolve(worktree);
    const home = main ?? mainOf(at) ?? mainOf(dirname(at));
    if (!home) return [`service release: no main checkout found for ${at}`];
    const freed = [...new Set([at, realOf(at)])].flatMap((tree) => release(home, tree));
    if (!freed.length) return lines;
    let config: Record<string, any> | null = null;
    let services: Service[] = [];
    try {
      const path = landingConfig(home, env);
      config = loadConfig({ path, env }).config;
      const file = loadServicesFile({ env });
      lines.push(...file.problems.map((p) => `service release: ${p}`));
      services = servicesFor({ config, file, main: home }).services;
    } catch (e) {
      lines.push(`service release: ${message(e)}`);
    }
    const wt = worktreeName(at);
    for (const { service, port } of freed) {
      const name = `${service}@${wt}`;
      try {
        const svc = services.find((s) => s.name === service);
        const copy = svc
          ? copyOf(svc, { worktree: at, port })
          : config
            ? {
                name,
                label: `${sharedNames(config).serviceLabel(service)}.${wt}`,
                command: "",
                port,
                main: home,
                dir: at,
                base: service,
              }
            : null;
        if (!copy) {
          lines.push(`released ${name}: port ${port} freed; its unit not removed (no project config)`);
          continue;
        }
        const { forgot } = remove(copy, { env, host });
        lines.push(
          `released ${name}: unit removed, port ${port} freed${forgot.ok ? "" : ` (${forgot.out})`}`,
        );
      } catch (e) {
        lines.push(`released ${name}: port ${port} freed; its unit not removed (${message(e)})`);
      }
    }
  } catch (e) {
    lines.push(`service release: ${message(e)}`);
  }
  return lines;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [main, worktree] = process.argv.slice(2);
  if (!main || !worktree) {
    console.log("service release: usage: service-release.mjs <main checkout> <worktree path>");
  } else {
    for (const line of releaseWorktree(worktree, { main })) console.log(line);
  }
  process.exitCode = 0;
}
