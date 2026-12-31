// The previews on this machine (preview-server, RISA-6280), in `~/.risa/previews`: the one module that knows the
// folder. Each preview is a folder named by the time it was made and a random part, which is all that keeps its link
// from being guessed. It is deleted 14 days after it was made, so nothing lasting belongs here.
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { cacheDir } from "../store/live-backend.ts";

/** Days a preview is kept after it was made. */
export const PREVIEW_DAYS = 14;
/** The most one preview may hold. */
export const MAX_BYTES = 500_000_000;
const DAY_MS = 86_400_000;
const ID = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)-[0-9a-f]{16}$/;
/** What a preview's folder ends in while it is copied. */
const HALF = ".part";

const previewsDir = (env: NodeJS.ProcessEnv) => join(cacheDir(env), "previews");

/** Why nothing was saved, in words for whoever asked. */
export class PreviewError extends Error {}

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** Whether ID has a preview's form, whether or not there is one. Pure. */
export const isPreviewId = (id: string) => ID.test(id);

const newId = (now: number) =>
  `${new Date(now).toISOString().slice(0, 19).replace(/[-:]/g, "")}-${randomBytes(8).toString("hex")}`;

/** When the preview ID was made, or null when that isn't one's. Pure. */
function madeAt(id: string): number | null {
  const m = ID.exec(id);
  if (!m) return null;
  const at = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
  return Number.isNaN(at) ? null : at;
}

/** SOURCE's files, by their paths in it, with their size; and what is left out, folders with a `/`. */
function filesIn(source: string) {
  const files: string[] = [];
  const skipped: string[] = [];
  let bytes = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = relative(source, path);
      const folder = entry.isDirectory();
      if (entry.name.startsWith(".") || !(folder || entry.isFile())) skipped.push(folder ? `${name}/` : name);
      else if (folder) walk(path);
      else {
        files.push(name);
        bytes += lstatSync(path).size;
      }
    }
  };
  walk(source);
  return { files, skipped: skipped.sort(), bytes };
}

export type SavedPreview = {
  id: string;
  /** What follows the id in a link: the file's name, or nothing for a folder. */
  path: string;
  /** What of a folder was left out: hidden entries, symlinks and what is neither a file nor a folder. */
  skipped: string[];
};

/** A copy of the file SOURCE, or of the folder's contents, saved whole or not at all. Throws a PreviewError where it can't be one. */
export function savePreview(
  source: string,
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now(),
  maxBytes = MAX_BYTES,
): SavedPreview {
  let from: string;
  try {
    from = realpathSync(source);
  } catch (e) {
    throw new PreviewError(`${source}: ${codeOf(e) === "ENOENT" ? "no such file or folder" : String(e)}`);
  }
  const what = lstatSync(from);
  if (!what.isDirectory() && !what.isFile()) throw new PreviewError(`${source}: neither a file nor a folder`);
  const name = basename(from);
  if (name.startsWith("."))
    throw new PreviewError(`${source}: hidden files and folders aren't shown, as they may hold secrets`);
  const folder = what.isDirectory();
  const { files, skipped, bytes } = folder ? filesIn(from) : { files: [name], skipped: [], bytes: what.size };
  if (!files.length) throw new PreviewError(`${source}: nothing in it to show`);
  if (bytes > maxBytes)
    throw new PreviewError(
      `${source}: ${Math.ceil(bytes / 1e6)} MB, and a preview holds ${Math.floor(maxBytes / 1e6)} MB at most`,
    );
  const root = folder ? from : dirname(from);
  const id = newId(now);
  const to = join(previewsDir(env), id);
  const half = `${to}${HALF}`;
  try {
    mkdirSync(half, { recursive: true, mode: 0o700 });
    for (const file of files) {
      const copy = join(half, file);
      mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
      copyFileSync(join(root, file), copy);
      chmodSync(copy, 0o600);
    }
    renameSync(half, to);
  } catch (e) {
    rmSync(half, { recursive: true, force: true });
    throw e;
  }
  return { id, path: folder ? "" : name, skipped };
}

export type StalePreview = { path: string; ageMs: number; kind: "preview" | "half" };

/** The previews past their days NOW, and the copies cut short over a day ago, by the time in their names: the one rule. */
export function stalePreviews(env: NodeJS.ProcessEnv = process.env, now = Date.now()): StalePreview[] {
  const root = previewsDir(env);
  let entries: { name: string; isDirectory(): boolean }[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch (e) {
    if (codeOf(e) === "ENOENT") return [];
    throw e;
  }
  return entries.flatMap((entry): StalePreview[] => {
    const half = entry.name.endsWith(HALF);
    const made = madeAt(half ? entry.name.slice(0, -HALF.length) : entry.name);
    if (made === null || !entry.isDirectory()) return [];
    const ageMs = now - made;
    if (ageMs <= (half ? 1 : PREVIEW_DAYS) * DAY_MS) return [];
    return [{ path: join(root, entry.name), ageMs, kind: half ? "half" : "preview" }];
  });
}

/** Removes what is stale NOW, and answers how many. */
export function dropStalePreviews(env: NodeJS.ProcessEnv = process.env, now = Date.now()): number {
  const stale = stalePreviews(env, now);
  for (const { path } of stale) rmSync(path, { recursive: true, force: true });
  return stale.length;
}

/** The real path of what SEGMENTS name in the preview ID, a file or a folder, or null where that is nothing of its own. */
export function previewFile(
  id: string,
  segments: string[],
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!isPreviewId(id) || segments.some((s) => !s || s === "." || s === ".." || /[/\\\0]/.test(s)))
    return null;
  try {
    const own = join(realpathSync(previewsDir(env)), id);
    const path = realpathSync(join(own, ...segments));
    return path === own || path.startsWith(own + sep) ? path : null;
  } catch {
    // fallback: nothing there to show
    return null;
  }
}
