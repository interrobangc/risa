// The moves off the trunk to the private store (RISA-3903): `inbox to-repo` (inbox-move.ts) and
// the backlog's half of `to-store` (backlog-move.ts), whose word is its caller's, since the plans
// move with it. Loaded only for them. Every function takes the run (run.ts) first.
import { isAbsolute, relative } from "node:path";
import * as amend from "../storage/amend.ts";
import * as fmt from "../items.ts";
import * as reg from "../topics.ts";
import * as inboxMover from "./inbox-move.ts";
import * as backlogMove from "./backlog-move.ts";
import { pickup } from "../inbox/backlog-inbox.ts";
import { current } from "../storage/homes.ts";
import { withLock } from "../storage/trunk-home.ts";
import type { BacklogRun } from "../run.ts";
import type { Row } from "../topics.ts";

/** The config's path in the main checkout; refused when it isn't in it. */
function configRelOf(run: BacklogRun): string {
  const configRel = relative(run.mainCheckout, run.configFile);
  if (configRel.startsWith("..") || isAbsolute(configRel))
    throw new fmt.BacklogError(
      `the config ${run.configFile} isn't in ${run.mainCheckout}: move it from there`,
    );
  return configRel;
}

/** `inbox to-repo <git url>`: the trunk inbox into a private store (backlog/moves/inbox-move.ts). */
export function inboxToRepo(run: BacklogRun, args: string[]): void {
  const [url, ...more] = args;
  if (url === undefined || more.length) throw new fmt.BacklogError("usage: inbox to-repo <git url>");
  const configRel = configRelOf(run);
  const lines = inboxMover.moveToRepo(url, {
    form: run.form,
    env: run.env,
    main: run.mainCheckout,
    gitDir: run.gitDir,
    name: run.NAME,
    remote: run.REMOTE,
    trunk: run.TRUNK,
    configRel,
    inboxRel: run.INBOX_REL,
    hasInbox: run.STORE !== null,
    by: run.who(),
    backlogFiles: run.BACKLOG_FILES,
    withLock: <T>(fn: () => T): T => withLock(run, fn),
  });
  for (const line of lines) console.log(line);
  pickup(run, "the inbox move");
}

/**
 * The backlog's half of `to-store`, for the word that joins it to the plans' (its caller's): the
 * project as the move sees it, and the acts.
 */
export interface StoreMove {
  /** Where the backlog goes in the store, or is; null: the config has no inbox group. */
  to: { repo: string; folder: string } | null;
  /** The config says it is there already: only the plans are left. */
  done: boolean;
  gitDir: string;
  /** The config file, relative to the main checkout. */
  configRel: string;
  remote: string;
  trunk: string;
  /** Who writes. */
  by: string;
  /** The open topics. */
  topics(): Row[];
  /** A trunk commit's message in the backlog's form, marked as this command's. */
  message(text: string, lines: string[]): string;
  /** Moves the backlog and archive (backlog-move.ts): the lines to print. */
  move(): string[];
  /** The main checkout brought up to the pushed trunk (`dev-sync`), best effort. */
  pickup(why: string): void;
}

export function storeMove(run: BacklogRun): StoreMove {
  const { STORE, PLANNING } = run;
  const configRel = configRelOf(run);
  return {
    to: PLANNING ?? (STORE ? backlogMove.movedTo(STORE) : null),
    done: PLANNING !== null,
    gitDir: run.gitDir,
    configRel,
    remote: run.REMOTE,
    trunk: run.TRUNK,
    by: run.who(),
    topics: () => {
      const registry = reg.parseRegistry(run.form, current(run).backlog({ lenient: true }).preamble);
      return registry.format === "new" ? registry.rows : [];
    },
    message: (text, lines) => amend.writeMessage({ tool: "to-store", ids: [], text, lines }),
    move: () =>
      backlogMove.moveBacklog({
        env: run.env,
        main: run.mainCheckout,
        gitDir: run.gitDir,
        store: STORE,
        planning: false,
        name: run.NAME,
        remote: run.REMOTE,
        trunk: run.TRUNK,
        configRel,
        backlogRel: run.REL,
        archiveRel: run.ARCHIVE_REL,
        by: run.who(),
        backlogFiles: run.BACKLOG_FILES,
        withLock: <T>(fn: () => T): T => withLock(run, fn),
      }),
    pickup: (why) => pickup(run, why),
  };
}
