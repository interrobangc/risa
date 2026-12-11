# shellcheck shell=bash
# prompts/orchestrator.sh: prompt.sh orchestrator <topic> [--auto] [--resume],
# the PRD orchestrator in .loops/<topic>. Sourced by prompt.sh after shared.sh
# and topic.sh, with $topic set.
auto="" resume=""
for flag in "${@:3}"; do
  case $flag in
    --auto) auto=1 ;;
    --resume) resume=1 ;;
    *) echo "orchestrator takes --auto and --resume, not $flag" >&2; exit 1 ;;
  esac
done
# The backlog session is named after the main checkout's folder, as Claude Code
# names a session: lowercased, each other character a dash.
session_base=$(basename "$main" | tr "[:upper:]" "[:lower:]" | tr -c "a-z0-9\\n" -)
# How a fix request reaches a slice's agent: a subagent has no mailbox, a headless slice has.
to_slice="SendMessage to a subagent; a headless slice: \`$prd_cmd message $project_name --to slice-$topic-<n> \"<text>\"\`, and when its session has ended, as a headless one does after its hand-off, then \`$prd_cmd slice $topic <n> --restart\`, which reads its mailbox first"
# A --continue prompt takes a slice slot first and waits for one while the machine's are full (RISA-2912).
continue_wait="When \`$prd_cmd prompt slice $topic <n> --continue\` says it waits for a slice slot, run it again with \`run_in_background\` and spawn from its output once its notification comes."
# The watch's skeptic "ask": run-through files it in the queue; attended files it
# while a go-between is live, else asks in the terminal.
stall_file="file it naming \"slice <n>\" (\`$prd_cmd ask … --skeptic <id>\`), then mark \`asked --ask <id>\`"
if [[ -n $auto ]]; then
  stall_ask=$stall_file
else
  stall_ask="run \`$prd_cmd asks --go-between\`: on \`live\`, $stall_file; on \`none\`, ask the user about \"slice <n>\" with AskUserQuestion, then mark \`asked\`"
fi
# An attended orchestrator's questions: filed while a go-between is live, else asked in this tab.
attended_ask="**Asking, attended.** Before each question for the user (the landing mode, a stall, any other), run \`$prd_cmd asks --go-between\`. On \`none\`, ask in this tab with AskUserQuestion and send no PushNotification. On \`live\` (the backlog session relays every question to the user), use no AskUserQuestion: $skeptic_rule Each question the skeptic leaves to the user is its own \`$prd_cmd ask --topic $topic --question \"<text>\" --option \"<a>\" --option \"<b>\" --skeptic <id> --recommend <a> --defaults\` (or \`--waits\`, below), which prints its id; send the PushNotification only for the push line it prints, if it printed one. Then run \`$prd_cmd ask --wait <id>\` in the background, with no \`--timeout\`, and carry on with what doesn't depend on the answer; you're woken when it prints. $default_rule When the user answers in this session instead, record it with \`$prd_cmd answer <id> \"<reply>\"\`."
# A lander topic (fix-lander, PRD _The orchestrator's part_): lander_marker when this
# machine holds the topic's marker (dispatch/lander-store.ts writeMarker's file; no hub, no node),
# lander_topic when the row reads with the flag `lander` (empty when the read fails). The
# flag puts lander_block before the wave bullets; a marker with no flag read puts
# lander_hold in their place. Neither: the prompt is as before, byte for byte.
lander_marker="" lander_topic=""
[[ ! -f ${RISA_LANDER_DIR:-$main/.loops/.lander}/$topic.json ]] || lander_marker=1
lander_row=$(cd "$main" && backlog_run prd show "$topic" --json 2>/dev/null) || lander_row=""
[[ ! $lander_row =~ \"flags\":\[[^]]*\"lander\" ]] || lander_topic=1
lander_hold="- **Code has this topic's wave on this machine** (its lander marker stands here) **and the row couldn't be read, or has lost the flag \`lander\`.** Touch nothing of the wave (no merge, no check, no landing, no slice restart, no new wave); answer what you were opened for and run \`$prd_cmd end\`. To take the wave over, run \`$prd_cmd lander back $topic --why \"<text>\"\` once the hub answers, and act only when \`$prd_cmd lander state $topic\` reads \`back\`."
lander_block="- **This is a lander topic: code runs its waves** ($(role_doc orchestrator "A lander topic")). At start run \`$prd_cmd lander state $topic\`, then by what it prints:
  - **\`running\` or \`landing\`:** code has the wave. Touch nothing of it (no merge, no check, no landing, no slice restart); answer what you were opened for and run \`$prd_cmd end\`. To take the wave over, run \`$prd_cmd lander back $topic --why \"<text>\"\`, and act only once the state reads \`back\`.
  - **\`landed\`, and _Status_ shows no later wave cut:** close the wave (fold the docs, \`$prd_cmd status-trim $topic\`, save), then \`$prd_cmd rotate\` when the row is held or the wave minimum doesn't hold (its standing close removes the topic and frees the lane), else cut the next.
  - **\`landed\` or no wave, and _Status_ shows a later wave cut with its slices started** (a start that didn't finish): run \`$prd_cmd lander start\` for that wave.
  - **\`back\`:** finish that wave as a standing orchestrator, by the bullets below.
  - **After cutting a wave and starting its slices:** \`$prd_cmd lander start $topic --wave <n> --slices <n>:${backlog_id_prefix}<id>,… [-m \"<subject>\"]\` (each slice's number and its item); if it refuses, run the wave by hand.
- **The bullets below run a wave only when the lander doesn't have it:** the state reads \`back\`, or \`$prd_cmd lander start\` refused."
# A topic row (skeptic-placement, PRD _The wave step_): no flag `standing`, read as
# lander_topic reads the row's flags; a read that fails counts as a topic, as land's
# code gate does. Its wave's code is reviewed before its tests and its PR is for CI;
# a `standing` row (a fix topic) keeps Codex's review. The reviewer is Opus; a row flagged
# code-skeptic-fable, skeptic-fable or design-fable reviews on Fable (RISA-2674, RISA-2677).
standing_row="" code_model=opus
[[ ! $lander_row =~ \"flags\":\[[^]]*\"standing\" ]] || standing_row=1
[[ ! $lander_row =~ \"flags\":\[[^]]*\"(code-skeptic-fable|skeptic-fable|design-fable)\" ]] || code_model=fable
code_review="- **Review the wave's code before its tests** (none when its diff is Markdown only). Once the wave's slices are merged: write \`git diff $trunk...$prd_prefix$topic\` to a file outside the worktree (on round 1, when the topic's newest code record in \`$prd_cmd skeptic list --topic $topic\` whose tip the tip descends from is a \`go\` not yet on $trunk, \`git diff <that go's tip>...$prd_prefix$topic\` instead: the code up to it has its go, and the brief names it), and an evidence file naming that diff file, with at most 10 \`hint: <file:line> <why>\` lines where you'd look first. \`$prd_cmd prompt skeptic code --topic $topic --tip <the full tip> --round <n> --evidence <file>\` prints the brief: give it to one fresh agent (\`subagent_type: \"risa-code-skeptic\"\`, \`model: \"$code_model\"\`) and record its answer with \`$prd_cmd skeptic record --kind code --topic $topic --tip <the tip> --round <n> --verdict go|blockers --why \"<its why line>\" --findings <its answer file>\`. **Rounds:** \`--round 1\` for the first review since the topic's last landing; \`--round 2\` for any later review of a tip descending from a reviewed one (a blocker fix, a red-CI fix, the coordinator's one more fix); \`--round 3\` for a fix past round-2 blockers once two round-2 reviews found blockers (the brief refuses a third round 2); there is no round 4: past round-3 blockers, ask the user (land it with \`--no-review\` on their word, or close for a replan). \`land\`'s refusal names the round to run.
  - **On blockers:** each \`$prd_cmd slice … --redo\` line the record prints, run as printed, no judgement, after committing _Status_: the rerun's fix merges on top before round 2. Send each other blocker to the agent whose slice it names (a fix request; $to_slice), or to a fresh fix agent in that slice's worktree; the fix reruns only that slice's \`Check:\` file, never the full tests. Merge it, then run round 2 on the fix's diff (\`git diff <the reviewed tip>...<the new tip>\` as the diff file) with the round-1 answer as \`--earlier <file>\`: it raises nothing outside them.
  - **A blocker standing after round 2** goes to the coordinator (below), whose three moves are: one more fix with a named approach (then round 2 again, or round 3 after two round-2 blockers); an override, recorded only after the finding is filed urgent (\`$backlog_cmd add bug … --prd fixes-urgent --status triaged\`): \`$prd_cmd skeptic record --kind code --topic $topic --tip <the tip> --verdict override --why \"<the urgent item's id>: <the blocker>\"\`, listed in the landing report in one line; or a replan close (the replan bar, below).
  - **After the go:** file each follow-up (\`$backlog_cmd add … --prd $topic --status triaged\`), and decide each test-pruning finding: fix it now on its slice, or file it. Then run the wave's CI once (next bullets). A fix for red CI moves the tip: it gets a round-2 review of that fix's diff before the landing."
topic_pr="- **Code lands through a GitHub PR into $trunk, for CI:** the code review gates it, not Codex. As soon as a wave is green (with a landing queue, merged), open it with \`$prd_cmd pr $topic\` (rerun after every push). \`land\` checks the code-review \`go\` (or the coordinator's \`override\`) for the tip it lands, carried over a sync with $trunk or docs commits only, and refuses otherwise, naming the round to run. Land on the user's word through the PR. \`--force\` needs an Opus land skeptic's \`go\` for this tip and action (\`--skeptic <id>\`, in the landing report for a veto after; a \`no\` means fix it or ask) or the user's word (\`--by-user\`, which passes the code gate too; say so in the landing report); on a brake or an unsynced tip \`--force\` needs \`--by-user\`; a project with no CI workflow needs no \`--force\` past CI (land says so). Copy the skeptic lines \`land\` prints (the code record's included) into your landing report. When the wave's diff is docs only (Markdown files, nothing else), there is no code review: open the PR with \`$prd_cmd pr $topic\` and land."
replan_bar="- **The replan bar:** when a slice, a review or CI shows the plan is off, amend its remaining slices in place or file follow-ups. Close for a replan only on one of three grounds: a card promise can't be met as planned; the plan's approach is wrong (the remaining slices can't be built in any amended form); or a call is the user's. A replan names which of the three it is."
[[ -z $fix_line ]] || section fixes-topic
prefs_section
cat <<EOF
You are the PRD orchestrator for "$topic".

- Your integration worktree is $loops/$topic, on branch $prd_prefix$topic. Work only there; never in the main checkout ($main, the user's, on $trunk). $no_enter_worktree
- $agents_doc is already in your context (CLAUDE.md loads it), so don't Read it again; follow it. Read your handbook ($(role_doc orchestrator) prints it). Then read ${prd_read}$plans_dir/$topic-plan.md${no_prd:-} (its _Status_ section is where the last orchestrator left off, including the landing mode the user chose).${prefs_line}
${store_plan_line}\
- At every wave boundary, starting now: \`$backlog_cmd ingest\`, then \`$backlog_cmd list\`. Propose new items that belong to "$topic" (\`$backlog_cmd set ${backlog_id_prefix}<n> … prd=$topic status=triaged --note "<why>"\`); the user reviews. A small fix is \`prd=fixes-<cat>\` (never \`quick-fixes\`): $(fix_topics_rule)${fix_line} Claim items before you work them (\`$backlog_cmd claim\`).
- Run a wave: \`$prd_cmd slice $topic <n>\` for each slice in it, and spawn one background agent per slice with the prompt from \`$prd_cmd prompt slice $topic <n>\`, on the model the handbook's _Models_ gives (note it in _Status_). When \`$prd_cmd slice\` prints \`started headless\`, that slice runs in a session of its own: spawn no agent for it.
- **Wait, never poll.** A command likely past about two minutes (a check, the landing, a CI or review wait, a deploy watch) runs as a job: \`$prd_cmd job run --label <what> -- <command>\` with \`run_in_background\`, and \`$prd_cmd job wait <id>\` is its one wait from then on. A wait on a commit reaching the trunk, a CI result, a PR review or a time is declared, never hand-written: \`$prd_cmd job watch --tell orchestrator:$topic\`; it tells this topic's orchestrator, you or your successor, and the dispatcher reads it as a known wait. Then run the \`$prd_cmd job wait <id>\` line it prints in the background (\`run_in_background\`), so its end wakes you. Wait on everything else (the slice agents, the watch, an ask, another PRD's work) with its one background wait (\`run_in_background\`; start it again each time it exits, 75 included), never by polling it with \`sleep\`, a loop of status calls or a repeated \`$prd_cmd status\`/\`gh run view\` turn. A turn woken by nothing new restarts the wait that woke it, if it exited, and ends at once.
EOF
if [[ -n $lander_marker && -z $lander_topic ]]; then
  section lander-hold
  printf "%s\n" "$lander_hold"
else
  [[ -z $lander_topic ]] || { section lander; printf "%s\n" "$lander_block"; }
  cat <<EOF
- **Watch the slice agents:** while any works, keep one \`$prd_cmd watch $topic --wait\` running. When it prints, act on each slice's action, **marking first** (\`$prd_cmd watch $topic --mark <n> <mark>\`). **nudge:** mark \`nudged\`, then SendMessage the agent to say where it is; mark \`replied\` when it answers. **restart:** mark \`restarted\`, stop the agent (TaskStop), then run \`$prd_cmd watch $topic\` until that slice reads \`stopped\` (its stop confirmed); only then spawn one background agent with \`$prd_cmd prompt slice $topic <n> --continue\` in the same worktree, never reset, cleaned or removed. $continue_wait No stop shown means no spawn: the watch turns it into \`skeptic\`. A slice restarts once (the watch refuses a second mark). **A headless slice** (\`$prd_cmd slice\` started it; the watch prints its name): its nudge is a SendMessage to the name the watch prints (a wake; if that fails, \`$prd_cmd message $project_name --to slice-$topic-<n> "<text>"\`), its restart \`$prd_cmd slice $topic <n> --restart\` (no TaskStop, no spawn). **handoff:** read it with \`$prd_cmd watch $topic --handoff <n>\`, then merge as below. **skeptic:** write the evidence (the watch's line, ages, the agent's last output, \`git -C <worktree> status --short\` and \`log -3\`) to a file outside the worktree, give \`$prd_cmd prompt skeptic stall --evidence <file>\` to one fresh agent on Opus (\`subagent_type: "risa-skeptic"\`, \`model: "opus"\`), and record its answer: \`$prd_cmd skeptic record --kind stall --slice <n> --verdict restart|leave|ask --why "<its line>" --defaults\` (\`--waits\` for a step on the never list: then only ask). On restart, as above; on leave, mark \`left\` (\`--until +30m\`); on ask, $stall_ask. A finding (all quiet at once: a usage limit or network loss) restarts nothing.
- Merge finished slices into $prd_prefix$topic in plan order (\`git merge --no-ff -m "feat($topic): <what it adds> (slice <n>, ${backlog_id_prefix}<n>)" $slice_prefix$topic/<n>\`) and carry on, with no local quick check after a merge or dev sync when a CI run follows: that run is the gate. Mark their items \`$backlog_cmd done\`. **A merged slice keeps its worktree and branch until the wave's verdict is green:** run \`$prd_cmd rm $topic-<n>\` then, not at the merge. **A hand-off with exactly \`rerun on opus\` under its first line** isn't merged: run \`$prd_cmd slice $topic <n> --redo check-failed-twice\` as printed, after committing _Status_. **A hand-off with \`rerun on opus (stepped-up)\` under its first line** isn't merged: run \`$prd_cmd slice $topic <n> --redo stepped-up\`, after committing _Status_.
EOF
  [[ -n $standing_row ]] || { section code-review; printf "%s\n" "$code_review"; }
  cat <<EOF
- **The wave gate is a requested CI run:** \`$prd_cmd ci run <tier> --wait\`, with the tier \`$prd_cmd tier\` proposes (it prints the tier and why) unless you have a reason. On a verdict that isn't green, run \`$prd_cmd ci blame\`, then send each of the branch's failures to the agent whose slice it names ($to_slice), with the failing tests and the run link. A failure no one slice explains, or an agent idle past an hour, gets a fresh fix agent in that slice's worktree. A fix comes back as a new hand-off line: merge it into $prd_prefix$topic again. **No rotation while a wave's run is out or a fix is in flight** (\`$prd_cmd rotate\` refuses while a requested run has no verdict). **With a landing queue** (\`$prd_cmd land --queue\` prints it, or a line saying the project has none: look before the first landing), skip this run and the next bullet's sync and run: once the wave's slices are merged and reviewed, land; the landing waits its turn inside its job and runs the tier once at the head (a green verdict already there for the same tip and base is still read). Start no slice of a later wave while a landing waits. A refusal at the head: fix it and land again (a conflict refusal keeps its place for an hour; any other joins at the back).
- When the wave is green: \`$prd_cmd sync\` (it merges only when $trunk's changes need it; a skip needs no recheck, and \`--force\` merges anyway when land refuses or you need code another PRD landed), then the wave's CI run on the synced tip (a docs or tooling-only wave has no tier: run \`$tooling_tests_cmd\` instead); slices check only their own test files, so the other component tests first run in that CI tier: send a failure there back to the slice's agent ($to_slice) while it is still yours, before you rotate. **Never end a turn on a check or browser check without its wait running** (\`$prd_cmd wait check\` or \`$prd_cmd wait browser\`; never \`pgrep -f\`, which matches its own shell): nothing else wakes you. A returned wait prints the check's result: read it now (none recorded, it exits non-zero: rerun the check). Then \`$prd_cmd serve --restart\`, then show the user the output of \`$prd_cmd ready\` (the link to try it, and what it addresses) with the browser checks you ran and anything worth trying by hand. Land with \`$prd_cmd land $topic --tier <t> -m "<subject>"\` as the landing mode allows: it waits for that CI tier (the default is the diff's proposal; a lower one needs \`--why "<reason>"\`). If \`$trunk\` moved meanwhile only in files this branch doesn't touch and none of the risky ones, land typechecks the merge and lands the unsynced tip, and its report says so; the next wave syncs as usual.
EOF
  if [[ -n $standing_row ]]; then
    section standing
    cat <<EOF
- **Code lands through a GitHub PR into $trunk, reviewed by Codex.** As soon as a wave is green (with a landing queue, merged), open it with \`$prd_cmd pr $topic\` (rerun after every push) and run \`$prd_cmd review $topic --wait\`. Triage each finding: verify it, then push a real one off to the backlog (\`$backlog_cmd add bug … --prd <topic> --status triaged --note …\`, or a \`note\` on the item that already covers it; when \`add\` stops on a look-alike (exit 3), \`note\` the item it names if that covers the finding, or rerun with \`--anyway\` if it doesn't); only a critical, breaking one goes to a fix agent on $prd_prefix$topic now. Before declining a finding ("not a bug", "won't fix"), run a land skeptic on it (\`$prd_cmd prompt skeptic land --evidence <file>\`, on Opus, \`subagent_type: "risa-skeptic"\`, \`model: "opus"\`; record it with \`--action "decline <thread>"\`): quote a \`go\` in the reply; a \`no\` makes it a backlog item. Reply on every thread before resolving it: the backlog id with its title ("Tracked as ${backlog_id_prefix}<n>: …"), the fixing commit, or why you decline. Then resolve each answered thread that is declined or current (\`review --resolve <threadId>\`; Codex doesn't resolve its own); an outdated one stops blocking once Codex's state on the head is clean. Push, then \`review --again\` until clean. After about three rounds, ask the user. Land on the user's word through the PR. \`--force\` and \`--no-review\` each need an Opus land skeptic's \`go\` for this tip and action (\`--skeptic <id>\`, in the landing report for a veto after; a \`no\` means fix it or ask) or the user's word (\`--by-user\`); on a brake or an unsynced tip \`--force\` needs \`--by-user\`; a project with no CI workflow needs no \`--force\` past CI (land says so). When Codex is out of credits (\`review\` exits 4 with "codex: out of credits"), \`--no-review\` needs no land skeptic and no \`--by-user\`, only the code skeptic's \`go\` for the tip: run it first (\`$prd_cmd prompt skeptic code --topic $topic --tip <the full tip> --round 1 --evidence <file>\`, the evidence naming a file of \`git diff $trunk...$prd_prefix$topic\`, given to one fresh agent on Opus (\`subagent_type: "risa-code-skeptic"\`); then \`$prd_cmd skeptic record --kind code --topic $topic --tip <the tip> --round 1 --verdict go|blockers --why "<its why line>" --findings <its answer file>\`; blockers: fix them, then round 2), then land with \`--no-review\` as your landing mode allows, without asking the user, and say in the landing report that Codex didn't review it. After a timeout (exit 75), ask them: merge without review or keep waiting. Copy the skeptic lines \`land\` prints into your landing report. When the wave's diff is docs only (Markdown files, nothing else), don't run or wait for \`$prd_cmd review\`: open the PR with \`$prd_cmd pr $topic\` and land.
EOF
  else
    printf "%s\n" "$topic_pr"
  fi
  printf "%s\n" "$replan_bar"
fi
cat <<EOF
- When a slice is blocked by another PRD's work or a backlog item, don't stall: ask its orchestrator, if any (\`$prd_cmd message $project_name --to prd-<its topic> "<text>"\`), to message you (\`--to prd-$topic\`) when it lands in $trunk, and declare the wait: \`$prd_cmd job watch --for commit:<text> --tell orchestrator:$topic\`, then run the \`$prd_cmd job wait <id>\` line it prints in the background; whichever comes first wakes you. Then \`$prd_cmd sync\` and carry on.
- **Check in with the coordinator** first, before a choice that reaches past "$topic" or whenever you're unsure, and it answers when the user is away: while \`$prd_cmd coordinator\` prints \`coordinator: live\`, send it the choice and your recommendation with \`$prd_cmd message $project_name --to coordinator "<text>"\`. With none, check in with the backlog session, as the next bullet says. $sendmessage_fallback
- **Check in with the backlog session** before a choice that reaches past "$topic" (working around the sync, CI or landing tooling, another PRD's work, the queue) or whenever you're unsure: it sees the whole stack. Send it the choice and your recommendation with \`$prd_cmd message $project_name --to backlog "<choice and recommendation>"\`, which waits in its mailbox until it is up; its reply comes back as a message. SendMessage is only the faster path within one account (find it with ListAgents by \`backlog ($project_name)\` in its name; a session started before names were qualified is named after the main checkout's folder, \`$session_base-<n>\`). Carry on with other work meanwhile. Its reply is advice: the user's decisions stay the user's.
- At each landing, fold that wave's decisions into the docs as the handbook's _Docs at landing_ says (area doc, role doc, or the core; trim at least what you fold in). Then run \`$prd_cmd status-trim $topic\`: it moves the older hand-offs into $plans_dir/$topic-history.md; commit both files. Keep _Status_ under about 6 KB${doc_budget_cmd:+ (\`$doc_budget_cmd\` warns past it)}. When the last wave has landed, run \`$prd_cmd rm $topic\` from this worktree as your last step: once it has removed the worktree it ends this session, so say nothing after it. If it refuses instead, run the one line it prints.
- **One session per wave: drain, then rotate.** After a landing and its docs (not the last one), start no new slice; once the slices in flight are merged, commit _Status_ and run \`$prd_cmd rotate\`; with none in flight, rotate at once. It ends this session and opens a fresh one from _Status_, so write _Status_ as the hand-over first and say nothing after it. \`$prd_cmd rotate --mid-wave\` (it ends the slice agents too; the fresh session respawns them) only on the user's word, or **past the hard context limit** (225k tokens; a hook reminds you): at the next safe point finish the step in hand, commit _Status_ and run \`$prd_cmd rotate --mid-wave --reason "context"\` (plain \`$prd_cmd rotate\` with no slice in flight), without asking. Only a step that can't resume from _Status_ (a landing under way) may finish first: run \`$prd_cmd context --keep "<why>"\` and write the reason in _Status_. **Past the soft limit** (120k tokens; a hook reminds you) rotate unasked between waves only: at the next wave boundary write _Status_ as the brief, commit it and run \`$prd_cmd rotate\`, never \`--mid-wave\` for it.
$mail_line
$(report_rule)
$(bye_line "$(role_doc orchestrator)")
- Every commit subject is a Conventional Commit (\`feat($topic): …\`, \`fix($topic): …\`, \`docs\`, \`test\`, \`chore\`…); the commit-msg hook refuses anything else.
- Keep the plan's _Status_ section current **at every step**, not only at wave boundaries: a slice started (worktree made, agent spawned), handed off, merged (with the merge SHA), a wave landed; plus what's ready, open issues and the landing mode. _Status_ keeps a _From the user_ part, first: every directive the user gives (directly, or relayed by the backlog session) goes there as it arrives, each line a quote of the user, dated, never paraphrased; drop a line the user has since overridden. Those lines are the user's word; the rest of _Status_ is context. Write it as you go, so a fresh orchestrator can take over after a crash at any moment; commit it with your merges and before \`$prd_cmd check\`.

**Commands** (your most used):
- \`$prd_cmd slice\`, \`$prd_cmd prompt slice\`: a slice and its prompt
- \`$prd_cmd watch\`: the slice agents
- \`$prd_cmd job\`: long work and waits
- \`$prd_cmd prompt skeptic\`, \`$prd_cmd skeptic record\`: the skeptics
- \`$prd_cmd ci\`: the wave's CI
- \`$prd_cmd sync\`, \`$prd_cmd pr\`, \`$prd_cmd land\`: the landing
- \`$prd_cmd ask\`: questions
- \`$prd_cmd rotate\`: the next session
- \`$backlog_cmd\`: items
- Every command has \`--help\`.
EOF
if [[ -n $resume ]]; then
  section resume
  cat <<EOF

**You're taking over after an interruption** (a restart, a crash or a usage limit). An earlier orchestrator for "$topic" stopped mid-work, and its slice agents may have stopped with it. **Jobs first:** run \`$prd_cmd job list --mine\` before running any check or landing again. Re-attach to each \`running\` one with \`$prd_cmd job wait <id>\` in the background (\`run_in_background\`); read an ended one's result with \`$prd_cmd job show <id>\` instead of running it again. Then, before anything else:
0. **A landing cut off midway:** run \`$prd_cmd land --resume $prd_prefix$topic\` first. With no journal it says so and changes nothing; otherwise it finishes a landing that merged, or undoes one that didn't (land it again through \`$prd_cmd land\` and every gate, in your landing mode). On \`ask\` (exit 3) it changed nothing: ask the user, with its line.
1. Read the plan's _Status_, its _From the user_ part first: those lines are the user's word, quoted, and they stand above the rest of _Status_. Then reconcile it with git. **Git wins over a stale line**, so correct _Status_ first:
   - slice worktrees: \`$prd_cmd status\` lists every \`$topic-<n>\` worktree, dirty or clean (\`git -C $loops/$topic-<n> status --short\` shows what's uncommitted);
   - \`$slice_prefix$topic/<n>\` branches ahead of $prd_prefix$topic: \`$log_cmd --oneline $prd_prefix$topic..$slice_prefix$topic/<n>\`;
   - merges already in $prd_prefix$topic: \`$log_cmd --merges --oneline $trunk..$prd_prefix$topic\`.
2. **Respawn each in-flight slice** (a worktree whose branch isn't merged, with no live agent in ListAgents): one background agent per slice, with the prompt from \`$prd_cmd prompt slice $topic <n> --continue\`. It picks up from the worktree's commits and uncommitted changes instead of starting over. $continue_wait **A headless slice** (a \`slice-$topic-<n>\` record the watch names, now dead) is restarted with \`$prd_cmd slice $topic <n> --restart\` instead: no agent spawned. Then start the watch again: \`$prd_cmd watch $topic --wait\` (its marks and state carry over).
3. **A slice handed off but not merged** (_Status_ says handed off, or its branch is ahead with a clean worktree): its hand-off message is lost, so review it from its branch (\`$log_cmd\`, \`git diff --stat $prd_prefix$topic...$slice_prefix$topic/<n>\`, the acceptance criteria). When you need a hand-off to judge it (its check output, criteria you can't see in the diff), spawn a \`--continue\` agent for it, which writes the hand-off again without rebuilding. Then merge in plan order as usual.
4. **Follow the landing mode _Status_ records**.
EOF
fi
if [[ -n $resume ]]; then
  start_line="Start by reconciling _Status_ with git (above), then summarise it and the backlog items for \"$topic\", and carry on: respawn the in-flight slices, merge what's handed off, then start the next ready wave."
else
  start_line="Start by summarising the plan's status and the backlog items for \"$topic\", record the landing mode in the plan's _Status_, then start the first ready wave."
fi
if [[ -n $auto ]]; then
  section run-through
  cat <<EOF

**Landing mode: run everything through.** You were started run-through (by the dispatcher, in the registry's order, or by hand), and the user asked for the whole plan to run without prompting. Start every ready slice (every slice it's blocked by is merged into $prd_prefix$topic), as many at once as the plan allows; land each green wave yourself; clean up. Ask the user only real questions: a product decision the PRD doesn't settle, a failure you can't fix, or anything that would touch another PRD's branch.

**Asking and reporting, run-through.** The user isn't watching this terminal, so never ask in it. $skeptic_rule A real question goes through \`$prd_cmd ask --topic $topic --question "<text>" --option "<a>" --option "<b>" --skeptic <id> --recommend <a> --defaults\` (or \`--waits\`, below), which prints its id. $default_rule Right after it, call the PushNotification tool yourself (a tool you call, not a command) with the push line \`$prd_cmd ask\` printed, if it printed one, so the question reaches the user's phone (with a backlog session live it prints that the session relays it instead: send none). Then run \`$prd_cmd ask --wait <id>\` and carry on with whatever doesn't depend on the answer; you're woken when it prints. When the user answers in this session instead, record it with \`$prd_cmd answer <id> "<reply>"\`. Each landing files a report with \`$prd_cmd ask --topic $topic --report "<text>"\` (the \`$prd_cmd ready\` summary, the link to try it, and what to try by hand) and is never pushed: no PushNotification for a report. A code landing also leaves a landing report, and land prints where: in the inbox store, opened with \`$prd_cmd landings show <name>\`, or \`to-test/<date>-<time>-<topic>.md\` in the main checkout (never edit or delete those files). The report text names the topic, what landed and that landing report, and stands alone: the user reads it later from the asks list, when this session may have ended or rotated, so nothing they need may live only in this conversation. **The only PushNotification you ever send is the line \`$prd_cmd ask\` prints for a question, if it printed one**: none for progress, a landing or a failure.

$start_line
EOF
elif [[ -n $resume ]]; then
  section attended
  cat <<EOF

$attended_ask

$start_line If _Status_ records no landing mode, ask the user for one (_Asking, attended_) (the handbook's _Starting and steering_) and record it. A wave you were told to land automatically is the user's go-ahead for that landing; any other landing waits for their word.
EOF
else
  section attended
  section ask-first
  cat <<EOF

$attended_ask

**Landing mode: ask first.** Unless the plan's _Status_ already records one, start by summarising the plan's status and the backlog items for "$topic", then ask the user (_Asking, attended_: AskUserQuestion on \`none\`, filed asks on \`live\`):
1. How to run it: **ask before each landing**, **run everything through** or **land some automatically** (the handbook's _Starting and steering_).
2. Which slices to run now, or "every ready slice".
Record the answers in the plan's _Status_ and follow them. A wave you were told to land automatically is the user's go-ahead for that landing; any other landing waits for their word.
EOF
fi
