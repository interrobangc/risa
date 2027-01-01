// What a topic may need of a machine, and what a machine offers (machine-needs, RISA-6299): the one list of the
// five needs, each with its words for a person and, for three, how a machine is seen to offer it. A need is a flag on
// the topic's row (`needs-<id>`, backlog/topics.ts); an offer is a tag of the machine (machine.ts tagsOf).
//
// Seen by files alone, never by running Xcode's own tools: they can hang (two minutes on one Mac).
import { existsSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** What a probe may look at: the platform, the home folder, whether a path is there and where a link points. */
export type Probe = {
  platform: string;
  home: string;
  exists: (path: string) => boolean;
  /** The target of the link at a path; null: none there. */
  link: (path: string) => string | null;
};

type Need = { id: string; words: string; seen?: (at: Probe) => boolean };

/** Where `xcode-select` keeps the developer folder it points to. */
const XCODE_LINK = "/var/db/xcode_select_link";

/** The app the developer folder at PATH is inside, or null (the command line tools alone are in none). */
const appOf = (path: string | null) => /^(\/.*?\.app)(\/|$)/.exec(path ?? "")?.[1] ?? null;

/** The needs a topic's row may name, in the order they are listed. `iphone` and `local-ai` are set by hand only. */
export const NEEDS: readonly Need[] = [
  {
    id: "ios-build",
    words: "native iPhone builds",
    seen: ({ platform, exists, link }) => {
      if (platform !== "darwin") return false;
      const app = appOf(link(XCODE_LINK));
      return exists("/Applications/Xcode.app") || (app !== null && exists(app));
    },
  },
  { id: "iphone", words: "the user's phone" },
  {
    id: "safari",
    words: "Safari checks",
    seen: ({ platform, exists }) => platform === "darwin" && exists("/usr/bin/safaridriver"),
  },
  {
    id: "android",
    words: "the Android emulator",
    // Never by a shell variable: the dispatcher, a login service, doesn't see the user's shell.
    seen: ({ home, exists }) =>
      ["Library/Android/sdk", "Android/Sdk"].some((sdk) => exists(join(home, sdk, "emulator/emulator"))),
  },
  { id: "local-ai", words: "local AI models" },
];

const PREFIX = "needs-";
/** The flag a topic's row names the need ID by. */
export const needFlag = (id: string) => `${PREFIX}${id}`;

/** The needs a row's FLAGS name, by id, in NEEDS' order. */
export const needsIn = (flags: readonly string[]): string[] =>
  NEEDS.map((n) => n.id).filter((id) => flags.includes(needFlag(id)));

/** What the need ID is, for a person: its words and its id; an id of no need is itself. */
export const needWords = (id: string): string => {
  const need = NEEDS.find((n) => n.id === id);
  return need ? `${need.words} (${id})` : id;
};

const ON = "on-";
const ON_FLAG = /^on-[A-Za-z0-9._-]+$/;
/** Whether FLAG keeps its topic for one machine: `on-<machine>`. */
export const isOnFlag = (flag: string) => ON_FLAG.test(flag);
/** The flag that keeps a topic for MACHINE. */
export const onFlag = (machine: string) => `${ON}${machine}`;
/** The machine a row's FLAGS keep its topic for, or null. */
export const onlyOn = (flags: readonly string[]): string | null =>
  flags.find(isOnFlag)?.slice(ON.length) ?? null;

/**
 * What a machine offers: what PROBE finds (null: nothing is looked for), plus TAGS, the machine config's, less each
 * `-<tag>` among them, which is never an offer itself.
 */
export function offersOf(tags: readonly string[], probe: Probe | null): string[] {
  const found = probe ? NEEDS.filter((n) => n.seen?.(probe)).map((n) => n.id) : [];
  const off = new Set(tags.filter((t) => t.startsWith("-")).map((t) => t.slice(1)));
  const offered = [...tags.filter((t) => !t.startsWith("-")), ...found];
  return [...new Set(offered)].filter((t) => !off.has(t));
}

/** This machine's probe; null with RISA_MACHINE_PROBE=off (the tests', so none depends on the machine it runs on). */
export function probeHere(env: Record<string, string | undefined> = process.env): Probe | null {
  if ((env.RISA_MACHINE_PROBE ?? process.env.RISA_MACHINE_PROBE) === "off") return null;
  return {
    platform: process.platform,
    home: env.HOME || homedir(),
    exists: existsSync,
    link: (path) => {
      try {
        return readlinkSync(path);
      } catch {
        // fallback: no link there, which is an answer
        return null;
      }
    },
  };
}
