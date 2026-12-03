// The JSON Risa's commands print with `--json` (RISA-1912), for a project's code that parses
// it: `import type { ActivityRow } from "<the link>/json.mjs"`. Declarations only; they
// describe today's output. A row built by the running release (an activity row) has every
// field required; one another project's pinned release may have written (an ask) requires
// only its core.
//
// Style (loops/test-type-fields.mjs reads this file as text for the drift tests): exported
// interfaces and object type aliases only, one field per line, nested object types written
// inline, `}` alone on its line closing each.

/** A session's state in `risa activity`. */
export type ActivityState = "working" | "idle" | "waiting-on-user" | "unknown";

/** One live recorded session, as `risa activity --json` prints it (an array of these). */
export interface ActivityRow {
  name: string;
  pid: number;
  label: string | null;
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
