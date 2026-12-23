// The Prettier a project's files are formatted with: the project's own, else Risa's install's.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Prettier's calls Risa uses. */
export type Prettier = {
  format: (text: string, options: Record<string, unknown>) => string | Promise<string>;
  getFileInfo: (
    file: string,
    options: { ignorePath: string[] },
  ) => Promise<{ ignored: boolean; inferredParser: string | null }>;
  resolveConfig: (file: string) => Promise<Record<string, unknown> | null>;
};

/**
 * Prettier, from the project's checkout or else Risa's own install; null when
 * neither has it (a release folder has no node_modules, RISA-1023).
 */
export async function loadPrettier(
  repo: string,
  own: () => Promise<unknown> = () => import("prettier"),
): Promise<Prettier | null> {
  const tries: (() => Promise<unknown>)[] = [
    () => import(pathToFileURL(createRequire(join(repo, "package.json")).resolve("prettier")).href),
    own,
  ];
  for (const load of tries) {
    try {
      const mod = (await load()) as (Prettier & { default?: Prettier }) | undefined;
      const prettier = typeof mod?.format === "function" ? mod : mod?.default;
      if (typeof prettier?.format === "function") return prettier;
    } catch {
      // fallback: not there: try the next
    }
  }
  return null;
}
