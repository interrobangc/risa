// The PATH a unit Risa writes gets (the watchdog's, the dispatcher's, a service's): Node 24's folder
// first, so no other `node` shadows it, then the tools' as this shell finds them, then the system's.
// Env: RISA_NODE_BIN, the Node 24 to put first.
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { GH, hostTools, nvmNode } from "./host.ts";
import { DEFAULT_PROGRAM } from "./names.ts";

/** The tools a unit may run, besides node. */
export const TOOLS = (env = process.env) => ["docker", GH, "git", DEFAULT_PROGRAM, ...hostTools(env), "pnpm"];
const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

/** A unit's PATH: node's folder first, then each tool's, then the system's, no repeats. Pure. */
export function jobPath(nodeDir: string, toolDirs: (string | null)[]): string {
  return [...new Set([nodeDir, ...toolDirs.filter((d) => d !== null), ...SYSTEM_PATH])].join(":");
}

/** NAME's full path on PATH (an executable file), or null. */
export function which(name: string, path: string): string | null {
  for (const dir of path.split(delimiter).filter(Boolean)) {
    const p = join(dir, name);
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      // fallback: not here, the next folder
    }
  }
  return null;
}

/** The Node 24 binary to put first, or null. */
export function nodeBin(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.RISA_NODE_BIN) return env.RISA_NODE_BIN;
  if (process.versions.node.split(".")[0] === "24") return process.execPath;
  const dir = nvmNode("24", env);
  return dir ? join(dir, "node") : null;
}
