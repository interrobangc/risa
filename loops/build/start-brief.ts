// The brief a slice's start leads with (RISA-912, RISA-5043): the one it is given; else, going on, the local
// draft (`rotate --self --brief-path`'s) or the private store's pending one; and before either a rerun's.
// Each store call is capped, and one that fails warns once: the slice starts anyway.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { redoBriefPath } from "./redo-log.ts";
import { Failure } from "./slice-git.ts";
import { lastLine } from "../shared/last-line.ts";

const BRIEF_HOME = fileURLToPath(new URL("../store/brief-home.ts", import.meta.url));

/** The brief home's cap on each store call, in seconds (the whole call: clone, fetch, push). */
const STORE_TIMEOUT_S = 20;

/** One warning line; the start goes on. */
export const warn = (line: string) => process.stderr.write(`slice-session: ${line}\n`);

/** Where `rotate --self --brief-path` drafts NAME's brief. */
const draftPath = (main: string, name: string) => join(main, ".loops", ".briefs", `${name}.md`);

/** The brief home's command from the main checkout: its exit code and its last line. */
function briefHome(main: string, args: string[]) {
  const r = spawnSync("node", [BRIEF_HOME, ...args, "--timeout", String(STORE_TIMEOUT_S)], {
    cwd: main,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { code: r.status ?? 1, why: lastLine(`${r.stdout ?? ""}\n${r.stderr ?? ""}`) || `exit ${r.status}` };
}

/** Drops NAME's brief in the private store; a failure warns (no store: nothing). */
export function dropStored(main: string, name: string, why: string) {
  const d = briefHome(main, ["drop", name]);
  if (d.code !== 0 && d.code !== 2)
    warn(`couldn't drop ${name}'s brief in the private store (${d.why}); ${why}`);
}

/** NAME's pending brief in the private store (under 24 hours), or null: none, no store, or a store that failed. */
function storedBrief(main: string, name: string): string | null {
  const tmp = mkdtempSync(join(tmpdir(), "risa-brief-"));
  try {
    const out = join(tmp, "brief.md");
    const g = briefHome(main, ["get", name, "--out", out]);
    if (g.code === 0) return readFileSync(out, "utf8");
    if (g.code !== 2 && g.code !== 3)
      warn(`couldn't read ${name}'s brief from the private store (${g.why}); starting without it`);
    return null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The brief a start leads with, where it came from, and what becomes of its copies. */
export type LeadingBrief = {
  text: string | null;
  /** A rerun's leads. */
  rerun: boolean;
  /** Of the draft or the store, unasked: once the session has it, the store's copy goes. */
  found: boolean;
  /** Puts the draft back, which the launch removed before it failed: a restart reads it again. */
  putBack: () => void;
  /** Drops the rerun's, once the session has it. */
  taken: () => void;
};

/** The brief slice N of TOPIC (NAME, in MAIN) starts with: the file GIVEN, else, CONTINUING, one it was left. */
export function leadingBrief(
  { main, name }: { main: string; name: string },
  topic: string,
  n: string,
  { given, continuing }: { given: string | null; continuing: boolean },
): LeadingBrief {
  const draft = draftPath(main, name);
  let text: string | null = null;
  let fromDraft = false;
  let fromStore = false;
  if (given) {
    try {
      text = readFileSync(given, "utf8");
    } catch {
      throw new Failure(`--brief ${given}: can't read it`);
    }
    fromDraft = existsSync(draft) && realpathSync(resolve(given)) === realpathSync(draft);
  } else if (continuing) {
    if (existsSync(draft)) {
      try {
        text = readFileSync(draft, "utf8");
        fromDraft = true;
      } catch (e) {
        warn(`can't read the draft brief ${draft}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (text === null) {
      text = storedBrief(main, name);
      fromStore = text !== null;
    }
  }
  const redo = redoBriefPath(main, topic, n);
  const rerun = existsSync(redo);
  if (rerun) {
    const why = readFileSync(redo, "utf8");
    text = text ? `${why.trim()}\n\n${text.trim()}\n` : why;
  }
  return {
    text,
    rerun,
    found: !given && (fromStore || fromDraft),
    putBack: () => {
      if (!fromDraft || text === null || existsSync(draft)) return;
      mkdirSync(dirname(draft), { recursive: true });
      writeFileSync(draft, text);
    },
    taken: () => {
      if (rerun) rmSync(redo, { force: true });
    },
  };
}
