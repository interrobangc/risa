// The PATH a unit Risa writes gets (the watchdog's, the dispatcher's, a service's): Node 24's folder
// first, so no other `node` shadows it, then the tools' as this shell finds them, then the system's.
// Env: RISA_NODE_BIN, the Node 24 to put first.
import { accessSync, constants } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { GH, hostTools, nvmNode } from "./host.ts";
import { DEFAULT_PROGRAM, programIds } from "./names.ts";

/** The tools a unit needs, besides node. */
const TOOLS = (env: NodeJS.ProcessEnv) => ["docker", GH, "git", DEFAULT_PROGRAM, ...hostTools(env), "pnpm"];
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

/** A tool a unit runs: its full path on the PATH looked on, or null, and whether a machine must have it. */
export type UnitTool = { name: string; file: string | null; needed: boolean };

/**
 * The tools a unit may run, as PATH finds them: the needed ones, then every other agent program (its
 * command is its id), which a machine may lack. Those come last, so their folders shadow no needed tool.
 */
export function unitTools(path: string, env: NodeJS.ProcessEnv = process.env): UnitTool[] {
  const needed = TOOLS(env);
  const others = programIds().filter((id) => !needed.includes(id));
  return [...needed, ...others].map((name, i) => ({
    name,
    file: which(name, path),
    needed: i < needed.length,
  }));
}

/** Each tool's folder, for jobPath; null for one not found. Pure. */
export const toolDirs = (tools: UnitTool[]): (string | null)[] =>
  tools.map(({ file }) => (file ? dirname(file) : null));

/** The Node 24 binary to put first, or null. */
export function nodeBin(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.RISA_NODE_BIN) return env.RISA_NODE_BIN;
  if (process.versions.node.split(".")[0] === "24") return process.execPath;
  const dir = nvmNode("24", env);
  return dir ? join(dir, "node") : null;
}
