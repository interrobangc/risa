// `risa backlog ci-file [--push]` (RISA-3903): JSON on stdin, `{findings, landed}`: findings filed in the
// backlog, and the entries of the test files a landing changed judged again (RISA-6347), with the
// quarantine list in one change. What becomes of each finding is filing.mjs's; the backlog's door does
// the write (backlog/trunk-filing.ts). commands/backlog-front.ts loads this module only for ci-file.
import { readFileSync } from "node:fs";
import { BacklogError } from "../backlog/door.ts";
import { branchKinds } from "../loops/config/config.ts";
import { quarantineCheckHook } from "../loops/config/hooks.ts";
import { applyFindings, checkResult, heldBy } from "./filing.mjs";
import type { Item, TrunkEdit, TrunkFiling, WordRun } from "../backlog/door.ts";

type Checked = ReturnType<typeof checkResult>;

/** The findings applied through EDIT, and the quarantine list LIST as they leave it. */
function applied(
  { main, tryGit }: TrunkFiling,
  { list, findings, landed, check, topicOf }: Applying,
  edit: TrunkEdit,
) {
  // The running topic holding an item with the list among its hot files (RISA-2658, RISA-3735): its
  // flake gets a note, never an entry its sync would conflict on.
  let topics: ReturnType<TrunkEdit["topics"]> | null = null;
  const { quarantine, ...out } = applyFindings(
    { items: edit.items, archived: edit.archived },
    edit.text,
    findings,
    {
      add: edit.add,
      note: (item, text) => edit.note(item as Item, text),
      hasFix: (item, commit) =>
        tryGit(main, "merge-base", "--is-ancestor", `${item.commit}^{commit}`, `${commit}^{commit}`) !== null,
      check,
      landed,
      held: (item) => heldBy(item, (topics ??= edit.topics()), list, topicOf),
    },
  );
  return { ...out, text: quarantine };
}

interface Applying {
  /** The quarantine list's path in the repo. */
  list: string;
  findings: Parameters<typeof applyFindings>[2];
  /** The test files a landing changed. */
  landed: string[];
  check: (text: string) => Checked;
  topicOf: (branch: string) => string;
}

/** `ci-file`: the findings of INPUT (stdin) filed, the quarantine list tidied; its JSON summary on stdout. */
export async function ciFile(w: WordRun, input = () => readFileSync(0, "utf8")): Promise<void> {
  const { findings = [], landed = [] } = JSON.parse(input() || "{}");
  const list: string | undefined = w.config.paths.quarantine;
  if (!list) throw new BacklogError("ci-file: the project config names no quarantine list");
  const filing = await w.trunkFiling();
  // The project's own stale-entry check on a would-be list, on the trunk, once per list (RISA-2702):
  // a second pass asks again for the same text. Its output's tail is the cause the run prints.
  const checked = new Map<string, Checked>();
  const check = (text: string): Checked => {
    let r = checked.get(text);
    if (r === undefined) {
      const at = { repo: filing.main, ref: `refs/heads/${filing.trunk}`, rel: list };
      r = checkResult(quarantineCheckHook(text, at));
      checked.set(text, r);
    }
    return r;
  };
  const applying = { list, findings, landed, check, topicOf: branchKinds(w.config).topicOf };
  const { result: out, pushed } = filing.file(
    {
      tool: "ci-file",
      file: list,
      push: !!w.opts.push,
      says: (r: ReturnType<typeof applied>) => {
        const ids = r.filed.map((f) => f.id);
        return { ids, text: ids.length ? "filed from CI" : "tidy the quarantine" };
      },
    },
    (edit) => applied(filing, applying, edit),
  );
  const { text: _text, ...said } = out;
  console.log(JSON.stringify({ ...said, pushed }));
}
