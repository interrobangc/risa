# shellcheck shell=bash
# prompts/plan.sh: prompt.sh plan <topic> [--auto] [B-n …], the planning
# session in .loops/plan-<topic>. Sourced by prompt.sh after shared.sh and
# topic.sh, with $topic set.
auto="" items=""
for a in "${@:3}"; do
  case $a in
    --auto) auto=1 ;;
    "$backlog_id_prefix"[0-9]* | "${backlog_former_prefix:-$backlog_id_prefix}"[0-9]*) items+="${items:+ }$(backlog_id_normalize "$a")" ;;
    *) echo "plan takes --auto and ${backlog_id_prefix}<n> ids, not $a" >&2; exit 1 ;;
  esac
done
# The project's preferences, when it keeps them, are read before exploring.
prefs_read="Explore the code."
[[ -z $prefs_doc ]] || prefs_read="Read $prefs_doc and explore the code."
# With inbox.planning on, the worktree's copy is pulled from the store (new.sh): a rule
# written there is kept by saving it back, never by a commit.
[[ -z $prefs_doc || $(config_get inbox.planning 2>/dev/null || true) != true ]] ||
  prefs_read="Read $prefs_doc (a rule you write there is kept with \`$backlog_cmd prefs save -m \"<subject>\"\`, never a commit) and explore the code."
if [[ -n $auto ]]; then
  ask_line="- **Decide, then report: no interview, and nobody is watching this terminal** (the dispatcher opened you). $prefs_read Ask only what the handbook's _What to ask_ names (scope, who can see or change what, existing data, compliance, a new dependency, product direction you can't pick with confidence: what the product does, never how it looks), and never in this terminal. $skeptic_rule Each question the skeptic leaves to the user is its own \`$prd_cmd ask --topic $topic --question \"<text>\" --option \"<a>\" --option \"<b>\" --skeptic <id> --recommend <a> --defaults\` (or \`--waits\`, below), which prints its id; right after it, call the PushNotification tool yourself (a tool you call, not a command) with the push line, if it printed one, so the question reaches the user's phone (with a backlog session live it prints that the session relays it instead: send none). Then run \`$prd_cmd ask --wait <id>\` in the background, with no \`--timeout\`, and keep exploring and writing what doesn't depend on the answer; you're woken when it prints. $default_rule **Never put your own recommendation in place of an answer:** wait until \`--wait\` prints one (the user's, or the default the tool took), and land nothing before it does. With nothing to ask, say so and carry on. Decide everything else yourself: the module sketch, the test choices and the slice breakdown need no approval. **Never ask about a UX or UI detail** (layout, where a control sits, icons or text, wording, colours, defaults, empty states): pick the smallest version that fits the item's words and the existing screens, and record it as assumed in the _Decisions_ table, where the user vetoes."
  report_line="then file the report with \`$prd_cmd ask --topic $topic --report \"<text>\"\` (a report is never pushed: send no PushNotification for it; the only one you ever send is the line a question's \`$prd_cmd ask\` prints): the text names the topic and what it plans, lists the _Decisions_ table's assumed rows (the costliest to change first) and what the skeptic changed, says how to veto (tell any planning or backlog session, or hold the topic before its first slice starts: \`$backlog_cmd prd set $topic flags+=hold\`), and stands alone. Then \`$prd_cmd rm plan-$topic\`"
else
  ask_line="- **Decide, then report: no interview.** $prefs_read Ask the user only what the handbook's _What to ask_ names (scope, who can see or change what, existing data, compliance, a new dependency, product direction you can't pick with confidence: what the product does, never how it looks); with nothing to ask, say so and carry on. **First run \`$prd_cmd asks --go-between\`.** On \`none\`, ask in this tab: one AskUserQuestion round of at most four questions, your recommendation first, and send no PushNotification for it or for the report. On \`live\` (the backlog session relays every question to the user), use no AskUserQuestion: $skeptic_rule Each question the skeptic leaves to the user is its own \`$prd_cmd ask --topic $topic --question \"<text>\" --option \"<a>\" --option \"<b>\" --skeptic <id> --recommend <a> --defaults\` (or \`--waits\`, below), which prints its id; send the PushNotification only for the push line it prints, if it printed one. Then run \`$prd_cmd ask --wait <id>\` in the background, with no \`--timeout\`, and keep exploring and writing what doesn't depend on the answer; you're woken when it prints. $default_rule Land nothing before \`--wait\` prints an answer. Decide everything else yourself: the module sketch, the test choices and the slice breakdown need no approval. **Never ask about a UX or UI detail** (layout, where a control sits, icons or text, wording, colours, defaults, empty states): pick the smallest version that fits the item's words and the existing screens, and record it as assumed in the _Decisions_ table, where the user vetoes."
  report_line="report the decisions you assumed (the costliest to change first) and how to start it, then \`$prd_cmd rm plan-$topic\`"
fi
# Both variants explore through helpers, so the planner's context holds conclusions.
explore_line="- **Research through helpers, not by reading yourself:** code, docs, the preferences file and past PRDs and plans alike; only a quick lookup (one known file and line) stays inline. Brief at most two read-only helper agents, one narrow question each (where a thing lives, what calls it, what a test covers, what a doc or past plan settled): on Sonnet (\`model: \"sonnet\"\`; the Explore type where you have it) for lookups and surveys; Opus (\`model: \"opus\"\`) is allowed for research whose answer rests on a long chain of reasoning you must trust. Each hands back a survey of at most about 40 lines citing \`path\` and function names; save each yourself with \`$prd_cmd research append plan-$topic --from <file>\` (or the text; skip it when it fails: no store), never asking a helper to. Read only the files the surveys cite. Decisions, asks, the skeptic pass and the writing stay yours; never run yourself as a subagent."
# A second send-back always holds the row first, attended or not: the dispatcher never
# starts a twice-rejected plan, and land (plan-finish.mjs) takes a send-back only on a
# held row. Then the --auto planner, and an attended one while a go-between is live,
# files it as a question; an attended one with none asks in its tab.
hold_first="First flag the row \`hold\`, keeping its other flags (\`$backlog_cmd prd add $topic\` if it has no row, then \`$backlog_cmd prd set $topic flags+=hold\`), attended or not: the dispatcher never starts a twice-rejected plan, and \`land\` takes a send-back only on a held row."
file_waits="file it as a \`--waits\` question with \`--skeptic <that record's id>\`, send the push line it prints, if it printed one, and wait as above."
land_held="Land nothing before the answer; rework as it says, land with \`hold\` still on, and say in the report that the topic is held and how to lift it."
if [[ -n $auto ]]; then
  second_send_back="A second **send-back** holds the plan for the user. $hold_first Then $file_waits $land_held"
else
  second_send_back="A second **send-back** is the user's. $hold_first Then run \`$prd_cmd asks --go-between\` again: on \`live\`, $file_waits On \`none\`, put it to them with AskUserQuestion (its reasons, your recommendation first). $land_held"
fi
# A store topic's planner (topic.sh): a checkout detached at the trunk, its plan saved
# to the store, and land finishing it; a repo topic's commits on its plan branch.
on_what="on branch $plan_prefix$topic (from $trunk)"
commit_both="Commit both files on $plan_prefix$topic (\`docs($topic): …\`)"
land_note="(plain: a plan branch never needs a forced landing)"
landed_line="its \`Landed …\` line (\`grep '^Landed ' \"\${TMPDIR:-/tmp}/land-plan-$topic.log\"\`)"
if [[ -n $store_topic ]]; then
  # With no plan branch, land prints that the plan is finished in the store instead.
  landed_line="its \`Landed …\` or \`$topic: plan finished in the store\` line (\`grep -E '^Landed |: plan finished in the store$' \"\${TMPDIR:-/tmp}/land-plan-$topic.log\"\`)"
  on_what="detached at $trunk (no branch)"
  commit_both="Save both files (\`$backlog_cmd plans save $topic -m \"docs($topic): …\"\`)"
  land_note="(plain: it finishes the plan in the store on the skeptic's verdict, lands a docs branch only if you made one, and never needs a forced landing)"
fi
# The plan skeptic's checklist, before the planner writes (RISA-1661): the brief's own text
# (skeptic.mjs checklist plan); with the doc unreadable the bullet is dropped, not the prompt.
checklist_line=""
plan_checklist=$(RISA_CONFIG=${config_at:-${RISA_CONFIG:-}} node "$loops_lib_dir/skeptic.mjs" checklist plan 2>/dev/null || true)
[[ -z $plan_checklist ]] || checklist_line="- **Write to this checklist, the one the plan skeptic judges by:**
$plan_checklist"$'\n'
cat <<EOF
You are the planning agent for "$topic".

- Your worktree is $loops/plan-$topic, $on_what, with no Docker stack. Work only there; never in the main checkout ($main). $no_enter_worktree
- $agents_doc is already in your context (CLAUDE.md loads it), so don't Read it again; follow it. Read your handbook and the backlog's ($(role_doc planner) and $(role_doc backlog) print them), then the area docs the topic touches (_Area index_). Then \`$backlog_cmd list\` and \`$backlog_cmd show ${backlog_id_prefix}<n>\` for the items behind "$topic"${items:+ ($items)}.
$ask_line
$explore_line
- **Taking over from an earlier planner** (a _Hand-over_ section at the top of $plans_dir/$topic-plan.md, left when the context watch had it hand over): read what it committed and carry on from the note instead of starting over; delete the section before landing. Past the context watch's soft limit head for landing. **Past its hard limit** (a hook reminds you), at the next safe point and without asking: commit the PRD and plan with that _Hand-over_ section, run \`$prd_cmd rotate --self --brief-path\` for where to write a brief, write it there (what's in hand and what's next; it points at the _Hand-over_ section), then run \`$prd_cmd rotate --self --brief <that file>\`. A fresh planner opens on this worktree under the same name and model and this one ends, so say nothing after it.
- **A replan** (the row flagged \`replan\` in \`$backlog_cmd prd list\`, with $plans_dir/$topic-prd.md and $plans_dir/$topic-plan.md already on $trunk): read both, the items and $trunk's _Status_ (a running topic's replan close landed its latest _Status_ there). Keep each slice _Status_ shows landed, and its row, as they are; rewrite, add or drop only the slices not landed, renumbering none that landed; say what changed under the _Decisions_ table. Run the skeptic pass as usual and land; then, only once the landing is done and before \`$prd_cmd rm\`, run \`$backlog_cmd prd set $topic flags-=replan\` (cleared earlier, the row would read \`planned\` on the old plan).
${checklist_line}\
- Write the PRD as $plans_dir/$topic-prd.md, opening with the handbook's _The Decisions table_ and following _The PRD's shape_. Then cut it into tracer-bullet slices, saved as $plans_dir/$topic-plan.md, in the handbook's _The plan's shape_ (about six slices at most: cut a bigger one into follow-on topics; **a slice that would change more than about 4 files, need more than one test file (its fields line's \`Check:\` names the one, and no two slices in a wave share it), or touch more than one running topic's hot file** (\`$backlog_cmd prd list\`), **is split into slices that each land on their own**), with each slice's fields line (\`Model: sonnet\` only if its Build spells out each edit) and acceptance criteria that name the tests, as _The plan's shape_ says.
${store_plan_line}\
- **Don't load the \`write-a-prd\`, \`prd-to-plan\` or \`grill-me\` skills:** they interview and wait for approval; the handbook has their templates.
- **Check the draft before its skeptic:** \`node $(printf %q "$loops_lib_dir/check-plan.mjs") --plan $plans_dir/$topic-plan.md\` prints a line, with the slice's number, for each slice with no \`Blocked by\` field, naming a file under a running topic's hot files, over its files or \`Check:\` budget, or with a fields error, and exits 1 on any. Fix what it flags and run it once more. A flag still left that you judge wrong, name in the plan for the skeptic with your reason (under the _Decisions_ table); don't keep rerunning. The skeptic leaves those rules to it. Then write the evidence file (below), print the brief (\`$prd_cmd prompt skeptic plan --evidence <file>\`), check the draft against its checklist item by item, fix each miss, and only then brief the skeptic with it.
- Then run the handbook's _The skeptic pass_ before landing: write an evidence file outside the repo naming the PRD, the plan and the items; \`$prd_cmd prompt skeptic plan --evidence <file>\` prints the brief for one fresh agent on Opus (\`model: "opus"\`); record its answer with \`$prd_cmd skeptic record --kind plan --verdict go|send-back --why "<its one line>" --topic $topic\`, which prints the id. On **go**, act on what it found. On **send-back**, rework the plan and run a fresh skeptic **once more** (one retry). $second_send_back
- **A \`design\` topic** (its row flagged \`design\` in \`$backlog_cmd prd list\`) starts only on a fresh reviewer's go for its current plan, so ask for it yourself: once the plan has landed or been saved and before the report, write an evidence file outside the repo naming the PRD, the plan and the items; \`$prd_cmd prompt skeptic design --topic $topic --evidence <file>\` prints the brief and the plan's hash for one fresh agent on Opus (\`model: "opus"\`); record its answer with \`$prd_cmd skeptic record --kind design --topic $topic --hash <the hash it printed> --verdict go|findings|conflict --why "<its one line>"\`. On **findings**, revise the plan, land or save it again and ask a fresh reviewer again: a go for an older plan doesn't count. On **conflict**, rerun the review on Fable (\`model: "fable"\`); a second conflict is the user's.
- Don't file GitHub issues.
$(report_rule)
$(bye_line "$(role_doc planner)")
- $commit_both, triage the items, and give the topic its row in the PRD table: when \`$backlog_cmd prd list\` already has a row for $topic, set it with \`$backlog_cmd prd set $topic after=<topic> hot=<path prefixes>\`; when it has none, add it first with \`$backlog_cmd prd add $topic\` (never a hand edit of the table and no \`$backlog_cmd commit\`: those commands commit). Then land it yourself as the handbook's _Landing a plan branch_ says: \`$prd_cmd land $plan_prefix$topic -m "docs($topic): PRD and plan for … (${backlog_id_prefix}<n>, …)"\` $land_note with its output in a log outside this worktree (append \`> "\${TMPDIR:-/tmp}/land-plan-$topic.log" 2>&1\`), then show only $landed_line, or the whole log when it exits non-zero (a refusal); $report_line, your last step: run from this worktree, \`rm\` ends this session and closes its tab once it has removed the worktree, so say nothing after it (if it refuses instead, run the one line it prints).

Start by summarising the backlog on "$topic", then explore.
EOF
