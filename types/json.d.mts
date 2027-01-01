// The JSON Risa's commands print with `--json` (RISA-1912), for a project's code that parses
// it: `import type { ActivityRow } from "<the link>/json.mjs"`. Declarations only; they
// describe today's output. A row built by the running release (an activity row) has every
// field required; one another project's pinned release may have written (an ask) requires
// only its core.
//
// Style (loops/test-support/test-type-fields.mjs reads this file as text for the drift tests): exported
// interfaces and object type aliases only, one field per line, nested object types written
// inline, `}` alone on its line closing each.

/** A session's state in `risa activity`. */
export type ActivityState = "working" | "idle" | "waiting-on-user" | "unknown";

/** One live recorded session, as `risa activity --json` prints it (an array of these). */
export interface ActivityRow {
  name: string;
  pid: number;
  label: string | null;
  role: string;
  interactive: boolean;
  state: ActivityState;
  since: string | null;
  userAt: string | null;
  commands: {
    text: string;
    startedAt: string;
    background: boolean;
  }[];
  subagents: {
    label: string | null;
    type: string | null;
    model: string | null;
    startedAt: string;
    background: boolean;
  }[];
  jobs: {
    id: string;
    name: string | null;
    state: "waiting" | "running";
    startedAt: string | null;
  }[];
  context: {
    size: number | null;
    limit: number;
    hard: number | null;
    over: boolean | null;
    note: string | null;
  };
  /** The session's transcript file, from its own heartbeat record, or null. */
  transcript: string | null;
  /** The session record's tool (`codex` for a Codex session; null: Claude's). */
  cli: string | null;
  /** The session record's session id (Claude's, or the Codex thread's), or null. */
  sessionId: string | null;
  /** The session record's model, or null. */
  model: string | null;
  /**
   * The full id of the model it runs on now (`claude-opus-5-6`, a Codex model's own), a switch made in the session
   * followed from its next answer on; null when not known.
   */
  liveModel: string | null;
  /** The session record's Claude config folder, or null. */
  configDir: string | null;
}

/** How blocking a question is. */
export type AskBlocks = "now" | "soon" | "no";

/**
 * An open ask, as `risa asks --json` prints it (an array of these, oldest first): the stored
 * ask with its ranking (`urgency`, `reasons`). Beyond the core (`id`, `kind`, `topic`,
 * `text`) every field is optional: asks on a shared queue come from other projects' releases.
 */
export interface AskRow {
  id: string;
  kind: "question" | "report";
  topic: string;
  text: string;
  session?: string | null;
  options?: string[];
  recommended?: string | null;
  defaults?: boolean;
  defaultAt?: string | null;
  askedAt?: string;
  answer?: string | null;
  answeredAt?: string | null;
  defaulted?: boolean;
  doneAt?: string | null;
  blocks?: AskBlocks;
  relayedAt?: string | null;
  push?: "dispatcher" | "go-between" | "asker";
  pushedAt?: string;
  needsUser?: boolean;
  needsUserAt?: string;
  /** The backlog session's: it needs the user now, or can wait. None: not judged. */
  verdict?: "now" | "later";
  verdictAt?: string;
  /** When a question nobody judged is shown to the user anyway. */
  showAt?: string;
  /** Those of its options that need the user's own words with them. None: an older release's ask, which says nothing of it. */
  ownWords?: string[];
  for?: "tender" | "coordinator";
  handedAt?: string;
  notice?: boolean;
  skeptic?: {
    id?: string;
    verdict?: string;
    why?: string;
    kind?: string;
    trigger?: string;
  };
  machine?: string;
  queued?: boolean;
  queuedAt?: string;
  urgency?: AskBlocks | null;
  reasons?: string[];
}

/**
 * A project's digest, as `risa fleet --json <project>` prints it: what the project's home
 * dispatcher last wrote to the inbox store (loops/fleet/fleet-digest.ts). Each project's own
 * pinned release writes its digest, so beyond the core (`v`, `project`, `machine`, `at`)
 * every field is optional, and so is each nested field a later release added or the 64 KB
 * cut may drop (a cut ask keeps `id`, `kind`, `topic`, `askedAt` and an empty `text`).
 */
export interface FleetDigest {
  v: 1;
  project: string;
  machine: string;
  at: string;
  account?: string;
  release?: string | null;
  running?: string | null;
  dispatcher?: {
    paused: boolean;
    drain: string | null;
    cap: number | null;
  };
  usage?: {
    fiveHour: number | null;
    sevenDay: number | null;
    resetsAt: string | null;
  } | null;
  lanes?: {
    running: string[];
    cap: number | null;
  };
  next?: {
    action: string;
    topic: string | null;
    why: string | null;
  } | null;
  offer?: {
    topic: string;
    at: string;
    needs: string[];
  } | null;
  rows?: {
    topic: string;
    state: string;
    flags: string[];
    after: string[];
    waiting: number;
    held?: {
      date: string | null;
      why: string | null;
    };
  }[];
  asks?: {
    id: string;
    kind: "question" | "report";
    /** Whether it is a topic's card; absent from an older release's digest. */
    card?: boolean;
    topic: string | null;
    askedAt: string | null;
    text: string;
    textCut?: true;
    session?: string | null;
    options?: string[];
    recommended?: string | null;
    defaultAt?: string | null;
    answer?: {
      text: string | null;
      at: string;
      defaulted: boolean;
      /** A triager settled it (RISA-3095); absent from an older release's digest. */
      settled?: boolean;
    } | null;
  }[];
  items?: {
    prefix?: string | null;
    max?: number | null;
    counts: Record<string, number>;
    list: {
      id: string;
      type: string | null;
      status: string;
      topic: string | null;
      title?: string;
      waits?: string;
    }[];
  };
  charter?: {
    text: string;
    cut: boolean;
  } | null;
  cut?: ("items" | "asks")[];
}

/** Every project's digest by project, as `risa fleet --json` prints it with no project. */
export type Fleet = Record<string, FleetDigest>;

/**
 * One item, as `risa backlog list --json` prints it (an array of these): the item
 * (backlog/items.ts's `Item`) without its notes, `status` worked out from its PRD's
 * state. `waits` only on a blocked item, `notify` only when set; `archived` (always true)
 * only on an archived item, which `--all` lists too.
 */
export interface BacklogRow {
  id: string;
  type: string;
  title: string;
  status: string;
  prd: string;
  owner: string;
  commit: string;
  waits?: string;
  notify?: string;
  archived?: true;
}
