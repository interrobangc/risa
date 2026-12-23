// `risa backlog ci-file [--push]` (RISA-3903): `ci`'s filing, JSON findings on stdin, one
// commit with the quarantine list (ci/filing.mjs applies them). backlog-cli.ts loads this
// module only for ci-file, and ci-file loads ci/filing.mjs: every other command works
// without ci/.
import { readFileSync } from "node:fs";
import * as amend from "./storage/amend.ts";
import * as fmt from "./items.ts";
import * as reg from "./topics.ts";
import { branchKinds, liveHot } from "../loops/config/config.ts";
import { quarantineCheckHook } from "../loops/config/hooks.ts";
import { claimsArea } from "../loops/shared/area-claim.ts";
import { followRedirect, hotPaths } from "./topic-rows.ts";
import { refreshStatuses } from "./backlog-shared.ts";
import { write } from "./storage/write.ts";
import { areasOf, registryFacts, topicRefusal } from "./backlog-topics.ts";
import { by } from "./backlog-filing.ts";
import type { BacklogRun } from "./backlog-context.ts";
import type { Opts } from "./arguments.ts";
import type { Copy } from "./storage/homes.ts";

type Item = import("./items.ts").Item;
type Backlog = import("./items.ts").Backlog;

/** `ci-file`: the findings filed, the quarantine list tidied, one commit; its JSON summary on stdout. */
export async function ciFile(run: BacklogRun, opts: Opts): Promise<void> {
  const filing = await import("../ci/filing.mjs");
  const { config, mainCheckout, TRUNK, REMOTE, headText, tryGit } = run;
  const QUARANTINE_REL = run.QUARANTINE_REL as string;
  const ctx = () => by(run);
  const { findings = [] } = JSON.parse(readFileSync(0, "utf8") || "{}");
  let pushed: boolean | null = null;
  // The project's own stale-entry check on a would-be list, on the trunk, once per list
  // (RISA-2702): the hub's second pass asks again for the same text. Its output's tail is
  // the cause the run prints (the result's refused, failed and stale).
  const checked = new Map<string, { status: number; detail: string } | null>();
  const check = (text: string) => {
    if (!checked.has(text)) {
      const r = quarantineCheckHook(text, {
        repo: mainCheckout,
        ref: `refs/heads/${TRUNK}`,
        rel: QUARANTINE_REL,
      });
      checked.set(text, filing.checkResult(r));
    }
    return checked.get(text) ?? null;
  };
  /**
   * The running topic holding an item with the quarantine list among its hot files
   * (RISA-2658): its flake gets a note, never an entry its sync would conflict on.
   */
  const holder = (b: Backlog) => {
    // A backlog with no PRD table has no running topic.
    const registry = reg.parseRegistry(run.form, b.preamble);
    const facts = registryFacts(run, b.items, false);
    // Only a running topic holds (RISA-3735): an idle row's leftover hot files hold nothing.
    const rows = (registry.format === "new" ? registry.rows : []).map((r) => ({
      topic: r.topic,
      state: reg.stateOf(r, facts),
      hot: liveHot(hotPaths(r.hot, claimsArea(r.hot) ? areasOf(run) : null), run.form.never),
    }));
    const kinds = branchKinds(config);
    return (it: Parameters<typeof filing.heldBy>[0]) =>
      filing.heldBy(it, rows, QUARANTINE_REL, kinds.topicOf);
  };
  /** The findings applied to B (parsed from COPY) and the trunk HEAD's quarantine list. */
  const applyCi = (b: Backlog, copy: Copy) =>
    filing.applyFindings(b, headText(QUARANTINE_REL), findings, {
      add: (f) => {
        const item = fmt.add(run.form, b, {
          type: "bug",
          title: f.title,
          prd: f.prd,
          status: "triaged",
          note: f.note,
          ...ctx(),
        });
        // A flake or failure into a topic the project redirects lands in its target (RISA-4346).
        const to = followRedirect(run.config, item);
        // A target that takes no work (finished, or no row): the find is kept in the inbox (RISA-4535).
        const why = to && topicRefusal(run, b.preamble, to, copy);
        if (why) {
          item.prd = "";
          item.status = "inbox";
          fmt.addNote(item, {
            text: `Filed without a topic: the project redirects ${f.prd} to ${to} (backlog.redirects), but ${why}`,
            ...ctx(),
          });
        }
        return item;
      },
      // ci/filing.mjs's items are the backlog's (items.ts), seen through the fields it reads.
      note: (it, text) => fmt.addNote(it as Item, { text, ...ctx() }),
      hasFix: (it, commit) =>
        tryGit(mainCheckout, "merge-base", "--is-ancestor", `${it.commit}^{commit}`, `${commit}^{commit}`) !==
        null,
      check,
      held: holder(b),
    });
  const out = write(
    run,
    "ci-file",
    (r: ReturnType<typeof applyCi>) => {
      const list = r.filed.map((f) => f.id);
      return {
        ids: list,
        text: list.length ? `${amend.idList(list)}: filed from CI` : "tidy the quarantine",
      };
    },
    (b, c) => {
      refreshStatuses(run, b);
      if (!run.QUARANTINE_REL)
        throw new fmt.BacklogError("ci-file: the project config names no quarantine list");
      const r = applyCi(b, c.copy);
      c.quarantine = r.quarantine;
      return r;
    },
    {
      // On the hub: the list again inside the trunk lock, on its HEAD's copy, from the
      // stored backlog (a copy: the items the first pass filed are found, not added).
      requarantine: (b, copy) => applyCi(structuredClone(b), copy).quarantine,
      // Under the lock: never forced, so a diverged origin only leaves it for the next landing.
      trunk: true,
      afterCommit: (committed) => {
        if (!opts.push || !committed) return;
        pushed =
          tryGit(mainCheckout, "push", "--quiet", REMOTE, `refs/heads/${TRUNK}:refs/heads/${TRUNK}`) !== null;
      },
    },
  );
  console.log(
    JSON.stringify({
      filed: out.filed,
      removed: out.removed,
      pushed,
      missed: out.missed,
      refused: out.refused,
      failed: out.failed,
      stale: out.stale,
      unchecked: out.unchecked,
      held: out.held,
    }),
  );
}
