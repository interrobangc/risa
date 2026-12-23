#!/usr/bin/env node
// A headless slice's context hook (build/slice-hook.ts), at the path RISA_CONTEXT_HOOK names it by.
//
//   node slice-context.ts hook         the hook (stdin: the hook input)
//   node slice-context.ts <args...>    any other subcommand: context.ts <args...>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { runSliceHook } from "../build/slice-hook.ts";
import { isMain } from "../shared/is-main.mjs";

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "hook") {
    // The hook can never hurt a session: no output and exit 0 on any error, said on stderr.
    try {
      const out = runSliceHook(readFileSync(0, "utf8"));
      if (out) process.stdout.write(out);
    } catch (e) {
      console.error(`slice-context: the hook failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    process.exit(0);
  }
  const r = spawnSync(process.execPath, [new URL("./context.ts", import.meta.url).pathname, ...args], {
    stdio: "inherit",
  });
  process.exit(r.status ?? 1);
}
