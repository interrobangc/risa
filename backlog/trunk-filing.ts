// One change of the backlog that also writes a file of its caller's on the trunk: CI's filing, with
// its list (ci/backlog-filing.ts, a word a caller adds). The caller judges; this is what it may do to
// the backlog, and the write. On the trunk's files both go in one commit; elsewhere the backlog's
// own write, then a trunk commit of the file alone.
import * as amend from "./storage/amend.ts";
import * as fmt from "./items.ts";
import * as reg from "./topics.ts";
import { liveHot } from "../loops/config/config.ts";
import { claimsArea } from "../loops/shared/area-claim.ts";
import { followRedirect, hotPaths } from "./topic-rows.ts";
import { refreshStatuses } from "./backlog-shared.ts";
import { write } from "./storage/write.ts";
import { areasOf, registryFacts, topicRefusal } from "./backlog-topics.ts";
import { by } from "./backlog-filing.ts";
import type { BacklogRun } from "./backlog-context.ts";
import type { Copy } from "./storage/homes.ts";

type Item = import("./items.ts").Item;
type Backlog = import("./items.ts").Backlog;

/** What the caller's change is given: the items as they are, what it may do, and its file. */
export interface TrunkEdit {
  items: Item[];
  /** The archived items' ids. */
  archived: string[];
  /** The caller's file at the trunk's HEAD; null: none. */
  text: string | null;
  /**
   * A new triaged bug in topic PRD, or in the topic the project files that one's work in. A target
   * that takes no work keeps it in the inbox, with a note saying why (RISA-4346, RISA-4535).
   */
  add: (bug: { title: string; prd: string; note: string }) => Item;
  note: (item: Item, text: string) => void;
  /** The topics with their worked-out states and hot files, as path prefixes. */
  topics: () => { topic: string; state: string; hot: string[] }[];
}

export interface TrunkFiling {
  /** The main checkout, its trunk, and git there. */
  main: string;
  trunk: string;
  tryGit: BacklogRun["tryGit"];
  /**
   * CHANGE, run on the current copy and again on a newer one, with FILE's new text (null: unchanged)
   * and what the commit says of its ids; PUSH the trunk's commit after it, never forced. Its result, and whether
   * it was pushed (null: not asked, or nothing to push).
   */
  file: <T extends { text: string | null }>(
    o: { tool: string; file: string; push: boolean; says: (r: T) => { ids: string[]; text: string } },
    change: (edit: TrunkEdit) => T,
  ) => { result: T; pushed: boolean | null };
}

/** The edit of B (parsed from COPY) beside the trunk's FILE. */
function editOf(run: BacklogRun, b: Backlog, copy: Copy, file: string): TrunkEdit {
  return {
    items: b.items,
    archived: b.archived ?? [],
    text: run.headText(file),
    add: ({ title, prd, note }) => {
      const item = fmt.add(run.form, b, { type: "bug", title, prd, status: "triaged", note, ...by(run) });
      const to = followRedirect(run.config, item);
      const why = to && topicRefusal(run, b.preamble, to, copy);
      if (why) {
        item.prd = "";
        item.status = "inbox";
        fmt.addNote(item, {
          text: `Filed without a topic: the project redirects ${prd} to ${to} (backlog.redirects), but ${why}`,
          ...by(run),
        });
      }
      return item;
    },
    note: (item, text) => fmt.addNote(item, { text, ...by(run) }),
    topics: () => {
      const registry = reg.parseRegistry(run.form, b.preamble);
      const facts = registryFacts(run, b.items, false);
      // A backlog with no topic table has no topic.
      return (registry.format === "new" ? registry.rows : []).map((r) => ({
        topic: r.topic,
        state: reg.stateOf(r, facts),
        hot: liveHot(hotPaths(r.hot, claimsArea(r.hot) ? areasOf(run) : null), run.form.never),
      }));
    },
  };
}

export function trunkFiling(run: BacklogRun): TrunkFiling {
  const { mainCheckout: main, TRUNK, REMOTE, tryGit } = run;
  return {
    main,
    trunk: TRUNK,
    tryGit,
    file: <T extends { text: string | null }>(
      {
        tool,
        file,
        push,
        says,
      }: { tool: string; file: string; push: boolean; says: (r: T) => { ids: string[]; text: string } },
      change: (edit: TrunkEdit) => T,
    ) => {
      let pushed: boolean | null = null;
      const result = write(
        run,
        tool,
        (r: T) => {
          const { ids, text } = says(r);
          return { ids, text: ids.length ? `${amend.idList(ids)}: ${text}` : text };
        },
        (b, c) => {
          refreshStatuses(run, b);
          const r = change(editOf(run, b, c.copy, file));
          c.trunkFile = { rel: file, text: r.text };
          return r;
        },
        {
          // On the hub: the file again inside the trunk lock, on its HEAD's copy, from the stored
          // backlog (a copy: what the first pass filed is found, not added).
          trunkFileAgain: (b, copy) => change(editOf(run, structuredClone(b), copy, file)).text,
          trunk: true,
          // Under the lock: never forced, so a diverged origin only leaves it for the next landing.
          afterCommit: (committed) => {
            if (!push || !committed) return;
            pushed =
              tryGit(main, "push", "--quiet", REMOTE, `refs/heads/${TRUNK}:refs/heads/${TRUNK}`) !== null;
          },
        },
      );
      return { result, pushed };
    },
  };
}
