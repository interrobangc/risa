// The pictures of phone chat's messages on this machine (message-pictures, RISA-6059), in `~/.risa/pictures`: the one
// module that knows the folder. Each message has a folder there, private to the user, which the agent reads its
// pictures from by their paths. Nothing waits here: the hub holds what isn't handed over yet.
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cacheDir } from "../store/live-backend.ts";
import { MAX_PICTURES, hashOf } from "./hub-pictures.ts";
import type { Bytes, Picture, PictureType } from "./hub-pictures.ts";

/** Days a message's pictures are kept after the last was written. */
export const PICTURE_DAYS = 7;
const DAY_MS = 86_400_000;
/** How long a half-written file, or a folder with none, may still be being written. */
const HALF_MS = 3_600_000;

const EXT: Record<PictureType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
const FOLDER = /^[0-9a-f]{16}$/;
const FILE = new RegExp(`^[1-${MAX_PICTURES}]\\.(${Object.values(EXT).join("|")})(\\.part)?$`);

export const picturesDir = (env: NodeJS.ProcessEnv = process.env) => join(cacheDir(env), "pictures");

/** BYTES, the picture at place N (from 0) of MESSAGE, saved whole or not at all: its path. Throws where they aren't PICTURE's. */
export function savePicture(
  message: string,
  n: number,
  { type, sha256 }: Picture,
  bytes: Bytes,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (hashOf(bytes) !== sha256) throw new Error("it isn't the picture the message was signed with");
  // By a hash, as an id may be `..`.
  const dir = join(picturesDir(env), hashOf(message).slice(0, 16));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${n + 1}.${EXT[type]}`);
  writeFileSync(`${path}.part`, bytes, { mode: 0o600 });
  renameSync(`${path}.part`, path);
  return path;
}

/** The names in DIR; none where it isn't there. */
function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** What may go: a message's folder, or one half-written file; AGEMS since it was last written. */
export type StalePicture = { path: string; ageMs: number; kind: "folder" | "half" };

/** What is stale in the folder NOW: the one rule, which the courier and tidy both go by. */
export function stalePictures(env: NodeJS.ProcessEnv = process.env, now = Date.now()): StalePicture[] {
  const root = picturesDir(env);
  return namesIn(root)
    .filter((name) => FOLDER.test(name) && lstatSync(join(root, name)).isDirectory())
    .flatMap((name): StalePicture[] => {
      const path = join(root, name);
      const names = namesIn(path);
      const age = (file: string) => now - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now);
      const files = names
        .filter((f) => FILE.test(f))
        .map((f) => ({ path: join(path, f), ageMs: age(join(path, f)), half: f.endsWith(".part") }));
      if (!names.length) {
        const ageMs = age(path);
        return ageMs > HALF_MS ? [{ path, ageMs, kind: "folder" }] : [];
      }
      if (!files.length) return [];
      const ageMs = Math.min(...files.map((f) => f.ageMs));
      if (ageMs > PICTURE_DAYS * DAY_MS) return [{ path, ageMs, kind: "folder" }];
      return files
        .filter((f) => f.half && f.ageMs > HALF_MS)
        .map((f) => ({ path: f.path, ageMs: f.ageMs, kind: "half" }));
    });
}

/** Removes what is stale NOW, and answers how many. A file in a message's folder that isn't of this module's making stays, and so does its folder. */
export function dropStalePictures(env: NodeJS.ProcessEnv = process.env, now = Date.now()): number {
  const stale = stalePictures(env, now);
  for (const { path, kind } of stale) {
    if (kind === "half") {
      rmSync(path, { force: true });
      continue;
    }
    for (const name of namesIn(path)) if (FILE.test(name)) rmSync(join(path, name), { force: true });
    if (!namesIn(path).length) rmdirSync(path);
  }
  return stale.length;
}
